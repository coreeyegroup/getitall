/**
 * Conversations module: customer and partner support on WhatsApp and Telegram, from webhook to bot reply to the
 *   console inbox.
 *
 * Why it exists: customers ask "where is my order", "where is my refund" on the messengers they already use; the
 *   answer must come from the same orders, returns and refunds as the website, with the same permission rules, and a
 *   person must always be reachable (docs/rebuild/SUPPORT.md, DEC-41).
 * Purpose: `ingest()` verifies a webhook, stores each item once per provider event id and queues a job in the same
 *   transaction; the job (`support.inbound`) finds or creates the contact, links it to a customer (a phone number the
 *   messenger vouches for gives `linked`: masked order facts; a one-time link code made while logged in gives
 *   `verified`: full facts), records consent, opens or continues the conversation, stores the message, and answers:
 *   keywords (STOP, START, MENU, LINK), guided flows (orders, one order, returns and refunds), the optional AI agent,
 *   and handoff to the customer-experience, partner-support or grievance queue with first-response and grievance clocks.
 *   Delivery statuses update the sent messages. The inbox (list, read, reply, note, take, assign, hand back, resolve)
 *   checks `support:conversations:*` in the conversation's place; WhatsApp replies after the 24-hour window are refused
 *   unless an approved follow-up template is set. A sweep clears message text after the retention period.
 * Must never: answer when the channel is switched off or the contact said STOP; show order facts to an unlinked contact
 *   or addresses, amounts or tracking to a contact below `verified`; read an order that is not the contact's own; let
 *   the AI agent move money or pick whose data it reads; log message text or full phone numbers; or process one
 *   provider event twice.
 * Dependencies: core (db, access, errors, jobs, validate), audit, settings, ./channels, ./responder, ./ai, @getitall/db,
 *   @getitall/env, @getitall/permissions. Consumers: conversations.controller, tests.
 */
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { createHash, createHmac, randomInt } from 'node:crypto';
import { uuidv7 } from '@getitall/db';
import type { RuntimeEnv } from '@getitall/env';
import { scopesFor } from '@getitall/permissions';
import type { PoolClient } from 'pg';
import { RUNTIME_ENV } from '../tokens';
import type { Actor, RequestMeta, SystemActor } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService, type Db } from '../core/db.service';
import { badRequest, conflict, forbidden, notFound, tooMany } from '../core/errors';
import { JobsService } from '../core/jobs.service';
import { maskPhone } from '../core/validate';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { type Channel, type ChannelAdapter, type InboundItem, type Outbound } from './channels';
import { ChannelConfigService } from './channel-config.service';
import {
  deskOpen, handoffNote, linkHelp, menu, nextOpening, NOT_UNDERSTOOD, orderDetail, orderList, readMessage, returnsList, rupees, statusWords, STOPPED,
  type Intent, type OrderFact, type ReturnFact, type Trust,
} from './responder';
import { AnthropicSupportAgent, testSupportAgent, type AgentTools, type SupportAgent } from './ai';

const BOT: SystemActor = { system: 'support-bot' };
const NO_META: RequestMeta = {};
type Queue = 'customer_experience' | 'partner_support' | 'grievance';

interface Contact { id: string; channel: Channel; externalId: string; phone: string | null; displayName: string | null; personId: string | null; trust: Trust; linkFailures: number }
interface Conversation { id: string; number: string; contactId: string; channel: Channel; personId: string | null; audience: string; queue: string; status: string; assigneeId: string | null; nodeId: string | null; failedIntents: number; windowExpiresAt: Date | null }

const CONTACT = `c.id, c.channel, c.external_id as "externalId", c.phone, c.display_name as "displayName", c.person_id as "personId", c.trust`;
const CONVERSATION = `v.id, v.number, v.contact_id as "contactId", v.channel, v.person_id as "personId", v.audience, v.queue, v.status, v.assignee_id as "assigneeId",
  v.node_id as "nodeId", v.failed_intents as "failedIntents", v.window_expires_at as "windowExpiresAt"`;
const LIST = `v.id, v.number, v.channel, v.audience, v.queue, v.status, v.assignee_id as "assigneeId", ap.name as "assigneeName", v.node_id as "nodeId",
  v.person_id as "personId", p.name as "personName", c.display_name as "contactName", c.trust, v.last_inbound_at as "lastInboundAt",
  v.window_expires_at as "windowExpiresAt", v.handoff_at as "handoffAt", v.first_response_due_at as "firstResponseDueAt",
  v.first_response_at as "firstResponseAt", v.grievance_ack_due_at as "grievanceAckDueAt", v.resolved_at as "resolvedAt", v.version,
  v.created_at as "createdAt", v.updated_at as "updatedAt"`;

@Injectable()
export class ConversationsService implements OnModuleInit {
  private readonly logger = new Logger('conversations');
  private readonly agent: SupportAgent | null;

  constructor(
    private readonly db: DbService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly jobs: JobsService,
    @Inject(RUNTIME_ENV) private readonly env: RuntimeEnv,
    private readonly channels: ChannelConfigService,
  ) {
    this.agent = env.ai ? new AnthropicSupportAgent(env.ai.apiKey) : null;
  }

  onModuleInit(): void {
    this.jobs.register('support.inbound', (payload) => this.handle(String(payload.eventId)));
    this.jobs.everyMs('support.retention', 60 * 60_000, () => this.applyRetention().then(() => undefined));
  }

  async adapter(channel: string): Promise<ChannelAdapter> {
    if (channel !== 'whatsapp' && channel !== 'telegram') throw notFound('Channel');
    const adapter = (await this.channels.current())[channel].adapter;
    if (!adapter.configured) throw notFound('Channel');
    return adapter;
  }

  async whatsappChallenge(mode?: string, token?: string, challenge?: string): Promise<string> {
    const answer = (await this.channels.current()).whatsapp.adapter.challenge(mode, token, challenge);
    if (answer === null) throw forbidden('The verify token does not match.');
    return answer;
  }

  /** Which messengers this server has keys for, and whether they are switched on (console and health). */
  async status() {
    const live = await this.channels.current();
    return {
      whatsapp: { connected: live.whatsapp.adapter.configured, enabled: live.whatsapp.enabled },
      telegram: { connected: live.telegram.adapter.configured, enabled: live.telegram.enabled, botUsername: live.telegram.adapter.botUsername },
      ai: { connected: !!this.agent || !!testSupportAgent(), enabled: await this.settings.value<boolean>('support.ai_enabled') },
    };
  }

  // ── webhooks ────────────────────────────────────────────────────────────────────────────────────────────────────
  async ingest(channel: string, rawBody: string, headers: Record<string, string | undefined>, meta: RequestMeta) {
    const adapter = await this.adapter(channel);
    if (!adapter.verify(rawBody, headers)) {
      this.logger.warn(`rejected a ${channel} webhook with a bad signature (request ${meta.requestId ?? '?'})`);
      throw forbidden('The webhook signature does not match.', 'bad_signature');
    }
    const items = adapter.parse(rawBody);
    let queued = 0;
    await this.db.tx(async (client) => {
      for (const item of items) {
        const id = uuidv7();
        const inserted = await client.query(
          `insert into conversations.inbound_events (id, channel, event_id, kind, payload) values ($1, $2, $3, $4, $5) on conflict (channel, event_id) do nothing returning id`,
          [id, channel, item.eventId, item.kind, item],
        );
        if (inserted.rowCount && item.kind !== 'other') { await this.jobs.enqueue(client, 'support.inbound', { eventId: id }); queued += 1; }
      }
    });
    if (queued) this.jobs.kick();
    return { received: items.length, queued };
  }

  /** The job: one stored webhook item. */
  private async handle(eventId: string): Promise<void> {
    const event = (await this.db.pool.query(`select id, channel, kind, payload, processed_at as "processedAt" from conversations.inbound_events where id = $1`, [eventId])).rows[0];
    if (!event || event.processedAt) return;
    const item = event.payload as InboundItem;
    let outcome = 'ignored';
    if (event.kind === 'status' && item.statusOf && item.status) outcome = await this.applyStatus(item);
    else if (event.kind === 'message') outcome = await this.receive(event.channel as Channel, item);
    await this.db.pool.query(`update conversations.inbound_events set processed_at = now(), outcome = $2 where id = $1`, [eventId, outcome.slice(0, 200)]);
  }

  private async applyStatus(item: InboundItem): Promise<string> {
    const rank = { sending: 0, sent: 1, delivered: 2, read: 3, failed: 9 } as Record<string, number>;
    const { rowCount } = await this.db.pool.query(
      `update conversations.messages set status = $2, error = coalesce($3, error), updated_at = now()
        where provider_message_id = $1 and direction = 'out' and status <> 'failed'
          and (case status when 'sending' then 0 when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 else 9 end) < $4`,
      [item.statusOf, item.status, item.status === 'failed' ? item.error ?? 'failed' : null, rank[item.status!]],
    );
    return rowCount ? `status ${item.status}` : 'status for an unknown or later message';
  }

  // ── receiving a message ─────────────────────────────────────────────────────────────────────────────────────────
  private async receive(channel: Channel, item: InboundItem): Promise<string> {
    if (!item.externalId) return 'no sender';
    const { contact, conversation, intent, firstMessage } = await this.db.tx(async (client) => {
      const found = await this.contactFor(client, channel, item);
      const intent = readMessage(item.text, item.choiceId);
      const conv = await this.openConversation(client, found.contact);
      await client.query(
        `insert into conversations.messages (id, conversation_id, direction, author, kind, body, provider_message_id, status) values ($1, $2, 'in', 'customer', $3, $4, $5, 'received')`,
        [uuidv7(), conv.id, item.type === 'choice' ? 'choice' : item.type === 'contact' ? 'contact' : item.type === 'media' ? 'media' : 'text', item.text ?? null, item.messageId ?? null],
      );
      const window = channel === 'whatsapp' ? `now() + interval '24 hours'` : 'null';
      await client.query(
        `update conversations.conversations set last_inbound_at = now(), window_expires_at = ${window},
                status = case when status = 'waiting_customer' then (case when assignee_id is null then 'waiting_agent' else 'assigned' end) else status end,
                version = version + 1, updated_at = now() where id = $1`, [conv.id]);
      return { contact: found.contact, conversation: conv, intent, firstMessage: found.created };
    });
    if (item.callbackId && channel === 'telegram') void this.channels.current().then((live) => live.telegram.adapter.acknowledge(item.callbackId!));
    const replies = await this.decide(channel, contact, conversation, intent, item, firstMessage);
    await this.deliver(conversation.id, contact, replies, 'bot', null);
    return `${intent.kind}: ${replies.length} repl${replies.length === 1 ? 'y' : 'ies'}`;
  }

  private async contactFor(client: PoolClient, channel: Channel, item: InboundItem): Promise<{ contact: Contact; created: boolean }> {
    const phone = item.phone ?? null;
    const upsert = await client.query(
      `insert into conversations.contacts (id, channel, external_id, phone, display_name) values ($1, $2, $3, $4, $5)
       on conflict (channel, external_id) do update set phone = coalesce(excluded.phone, conversations.contacts.phone),
         display_name = coalesce(excluded.display_name, conversations.contacts.display_name), updated_at = now()
       returning id, (xmax = 0) as created`,
      [uuidv7(), channel, item.externalId, phone, item.name ?? null],
    );
    const { id, created } = upsert.rows[0];
    if (created) await client.query(`insert into conversations.consents (id, contact_id, purpose, granted, source) values ($1, $2, 'service', true, 'first_message')`, [uuidv7(), id]);
    let contact = await this.loadContact(client, id, true);
    // A number the messenger vouches for, matching exactly one active GETITALL person, links the chat (masked facts).
    if (contact.trust === 'unlinked' && contact.phone) {
      const person = (await client.query(`select id from identity.persons where phone = $1 and status = 'active'`, [contact.phone])).rows[0];
      if (person) {
        await client.query(`update conversations.contacts set person_id = $2, trust = 'linked', linked_at = now(), version = version + 1, updated_at = now() where id = $1`, [id, person.id]);
        await client.query(`update conversations.conversations set person_id = $2, updated_at = now() where contact_id = $1 and status <> 'resolved'`, [id, person.id]);
        await this.audit.write(client, BOT, NO_META, { action: 'support.contact.linked', subjectType: 'conversations.contact', subjectId: id, detail: { channel, by: 'phone', phone: maskPhone(contact.phone) } });
        contact = await this.loadContact(client, id);
      }
    }
    return { contact, created };
  }

  private async loadContact(db: Db, id: string, lock = false): Promise<Contact> {
    return (await db.query(`select ${CONTACT}, c.link_failures as "linkFailures" from conversations.contacts c where c.id = $1 ${lock ? 'for update' : ''}`, [id])).rows[0];
  }

  private async openConversation(client: PoolClient, contact: Contact): Promise<Conversation> {
    const open = (await client.query(`select ${CONVERSATION} from conversations.conversations v where v.contact_id = $1 and v.status <> 'resolved' for update`, [contact.id])).rows[0];
    if (open) return open;
    const facts = contact.personId ? await this.personFacts(client, contact.personId) : { partner: false, nodeId: null };
    const number = (await client.query(`select 'CV-' || nextval('conversations.conversation_numbers') as n`)).rows[0].n;
    const id = uuidv7();
    await client.query(
      `insert into conversations.conversations (id, number, contact_id, channel, person_id, audience, node_id) values ($1, $2, $3, $4, $5, $6, $7)`,
      [id, number, contact.id, contact.channel, contact.personId, facts.partner ? 'partner' : 'customer', facts.nodeId],
    );
    return (await client.query(`select ${CONVERSATION} from conversations.conversations v where v.id = $1`, [id])).rows[0];
  }

  /** Is the person a partner's staff (and not Core Eye staff), and where is their latest order. */
  private async personFacts(db: Db, personId: string): Promise<{ partner: boolean; nodeId: string | null }> {
    const { rows } = await db.query(
      `select exists (select 1 from partners.staff s where s.person_id = $1 and s.status = 'active') as partner,
              exists (select 1 from identity.role_assignments a where a.person_id = $1 and a.status = 'active' and a.organisation_id is null) as staff,
              (select o.node_id from orders.orders o where o.person_id = $1 order by o.created_at desc limit 1) as "nodeId"`, [personId]);
    return { partner: rows[0].partner && !rows[0].staff, nodeId: rows[0].nodeId };
  }

  private async consented(db: Db, contactId: string): Promise<boolean> {
    const row = (await db.query(`select granted from conversations.consents where contact_id = $1 and purpose = 'service' order by at desc, id desc limit 1`, [contactId])).rows[0];
    return row ? row.granted : true;
  }

  private async channelOn(channel: Channel): Promise<boolean> {
    return (await this.channels.current())[channel].enabled;
  }

  // ── what the bot says ───────────────────────────────────────────────────────────────────────────────────────────
  private async decide(channel: Channel, contact: Contact, conv: Conversation, intent: Intent, item: InboundItem, first: boolean): Promise<Outbound[]> {
    if (!(await this.channelOn(channel))) return [];
    const name = contact.displayName;
    if (intent.kind === 'stop') {
      if (!(await this.consented(this.db.pool, contact.id))) return [];
      await this.consent(contact.id, false, 'keyword');
      return [STOPPED];
    }
    if (!(await this.consented(this.db.pool, contact.id))) {
      if (intent.kind !== 'start') return [];
      await this.consent(contact.id, true, 'keyword');
      return [menu(name, 'Welcome back. You will get replies from GETITALL here again.')];
    }
    if (intent.kind === 'start') return [menu(name)];
    if (item.type === 'contact' && channel === 'telegram') {
      if (contact.trust !== 'unlinked') return [menu(name, 'Thank you, this chat is connected to your GETITALL account.')];
      if (contact.phone) return [{ text: 'There is no GETITALL account with this phone number. If your account uses another number, type LINK to connect with a code.' }];
      return [{ text: "Please share your own phone number with the button, not someone else's contact card.", askPhone: true }];
    }
    // A person owns the conversation: the bot stays quiet unless asked for the menu.
    if (['waiting_agent', 'assigned', 'waiting_customer'].includes(conv.status)) {
      if (intent.kind !== 'menu') return [];
      await this.backToBot(conv.id, BOT);
      return [menu(name)];
    }
    if (intent.kind === 'ignore') return [];
    if (!(await this.withinBudget(contact.id))) return [];
    const trust = contact.trust;
    switch (intent.kind) {
      case 'menu': return [menu(name)];
      case 'person': return [await this.handoff(conv, contact, 'asked for a person')];
      case 'grievance': return [await this.handoff(conv, contact, 'grievance words', 'grievance')];
      case 'link': return [await this.link(contact, intent.code)];
      case 'track':
        if (trust === 'unlinked') return [linkHelp(channel, trust)];
        return [orderList(await this.orderFacts(contact.personId!, null), trust)];
      case 'order': {
        if (trust === 'unlinked') return [linkHelp(channel, trust)];
        const [order] = await this.orderFacts(contact.personId!, intent.number);
        if (!order) return [{ text: `I could not find ${intent.number} on your GETITALL account. Check the number, or choose "Track my order".`, choices: [{ id: 'menu.track', title: 'Track my order' }, { id: 'menu.person', title: 'Talk to a person' }] }];
        await this.db.pool.query(`update conversations.conversations set order_id = (select id from orders.orders where number = $2), updated_at = now() where id = $1`, [conv.id, intent.number]);
        return [orderDetail(order, trust)];
      }
      case 'returns':
        if (trust === 'unlinked') return [linkHelp(channel, trust)];
        return [returnsList(await this.returnFacts(contact.personId!), trust, await this.settings.value<string>('support.help_text'))];
      case 'free': {
        if (first) return [menu(name)];
        const ai = await this.askAgent(conv, contact, intent.text);
        if (ai) return ai;
        const failed = conv.failedIntents + 1;
        await this.db.pool.query(`update conversations.conversations set failed_intents = $2, updated_at = now() where id = $1`, [conv.id, failed]);
        if (failed >= (await this.settings.value<number>('support.handoff_after_failed'))) return [await this.handoff(conv, contact, 'the bot did not understand')];
        return [NOT_UNDERSTOOD(name)];
      }
    }
    return [];
  }

  private async withinBudget(contactId: string): Promise<boolean> {
    const limit = await this.settings.value<number>('support.bot_replies_per_hour');
    const { rows } = await this.db.pool.query(
      `select count(*)::int as n from conversations.messages m join conversations.conversations v on v.id = m.conversation_id
        where v.contact_id = $1 and m.author = 'bot' and m.created_at > now() - interval '1 hour'`, [contactId]);
    return rows[0].n < limit;
  }

  private async consent(contactId: string, granted: boolean, source: 'keyword' | 'console') {
    await this.db.tx(async (client) => {
      for (const purpose of granted ? ['service'] : ['service', 'marketing']) {
        await client.query(`insert into conversations.consents (id, contact_id, purpose, granted, source) values ($1, $2, $3, $4, $5)`, [uuidv7(), contactId, purpose, granted, source]);
      }
      await this.audit.write(client, BOT, NO_META, { action: granted ? 'support.consent.granted' : 'support.consent.withdrawn', subjectType: 'conversations.contact', subjectId: contactId, detail: { source } });
    });
  }

  private async askAgent(conv: Conversation, contact: Contact, text: string): Promise<Outbound[] | null> {
    const agent = testSupportAgent() ?? this.agent;
    if (!agent || !(await this.settings.value<boolean>('support.ai_enabled'))) return null;
    const { rows: [{ n }] } = await this.db.pool.query(`select count(*)::int as n from conversations.messages where conversation_id = $1 and author = 'bot' and template = 'ai'`, [conv.id]);
    if (n >= (await this.settings.value<number>('support.ai_max_turns'))) return [await this.handoff(conv, contact, 'the AI agent reached its turn limit')];
    const history = (await this.db.pool.query(
      `select author, body from conversations.messages where conversation_id = $1 and direction <> 'note' and body is not null order by created_at desc limit 9`, [conv.id],
    )).rows.reverse().slice(0, -1).map((m) => ({ from: m.author === 'customer' ? 'customer' as const : 'support' as const, text: m.body as string }));
    const personId = contact.personId;
    const trust = contact.trust;
    const tools: AgentTools = {
      myOrders: async () => (personId ? this.describeOrders(await this.orderFacts(personId, null), trust) : 'Not linked to an account.'),
      orderStatus: async (number) => {
        const clean = /^OD-?\d{6,12}$/i.test(number.trim()) ? `OD-${number.trim().replace(/^OD-?/i, '')}` : '';
        if (!personId || !clean) return 'No such order on this account.';
        const [order] = await this.orderFacts(personId, clean);
        return order ? orderDetail(order, trust).text : 'No such order on this account.';
      },
      returnsAndRefunds: async () => (personId ? returnsList(await this.returnFacts(personId), trust, '').text : 'Not linked to an account.'),
    };
    try {
      const result = await agent.answer({
        model: await this.settings.value<string>('support.ai_model'), helpText: await this.settings.value<string>('support.help_text'),
        firstName: contact.displayName?.split(' ')[0] ?? null, linked: !!personId, history, message: text, tools,
      });
      if (result.handoff || !result.reply) return [await this.handoff(conv, contact, result.reason ?? 'the AI agent handed over')];
      return [{ text: result.reply, choices: [{ id: 'menu.person', title: 'Talk to a person' }, { id: 'menu.main', title: 'Main menu' }] }].map((m) => Object.assign(m, { ai: true }));
    } catch (error) {
      this.logger.warn(`AI agent failed for ${conv.number}: ${(error as Error).message.slice(0, 200)}`);
      return [await this.handoff(conv, contact, 'the AI agent was unavailable')];
    }
  }

  private describeOrders(orders: OrderFact[], trust: Trust): string {
    if (!orders.length) return 'No orders on this account.';
    return orders.map((o) => `${o.number}, placed ${o.placedAt.toISOString().slice(0, 10)}, ${o.items} items, ${statusWords(o.status)}${trust === 'verified' ? `, total ${rupees(o.totalPaise)}` : ''}`).join('\n');
  }

  async orderFacts(personId: string, number: string | null): Promise<OrderFact[]> {
    const { rows } = await this.db.pool.query(
      `select o.number, o.status, o.created_at as "placedAt", (select coalesce(sum(l.quantity), 0)::int from orders.lines l where l.order_id = o.id) as items,
              o.total_gross_paise::int as "totalPaise", coalesce(p.trade_name, p.legal_name, 'GETITALL') as "sellerName",
              s.courier_name as "courierName", s.awb, s.tracking_url as "trackingUrl", s.status as "shipmentStatus"
         from orders.orders o left join partners.partners p on p.id = o.seller_id left join fulfilment.shipments s on s.order_id = o.id
        where o.person_id = $1 and ($2::text is null or o.number = $2) and o.status <> 'awaiting_payment'
        order by o.created_at desc limit 5`, [personId, number]);
    return rows;
  }

  async returnFacts(personId: string): Promise<ReturnFact[]> {
    const { rows } = await this.db.pool.query(
      `select r.number, o.number as "orderNumber", r.status, f.status as "refundStatus", f.amount_paise::int as "refundPaise"
         from fulfilment.returns r join orders.orders o on o.id = r.order_id left join payments.refunds f on f.return_id = r.id
        where o.person_id = $1
        union all
       select f.number, o.number, 'refund', f.status, f.amount_paise::int from payments.refunds f join orders.orders o on o.id = f.order_id
        where o.person_id = $1 and f.return_id is null
        order by 1 desc limit 8`, [personId]);
    return rows.map((r) => (r.status === 'refund' ? { ...r, status: r.refundStatus, refundStatus: null, refundPaise: r.refundPaise } : r));
  }

  private async handoff(conv: Conversation, contact: Contact, reason: string, wanted?: Queue): Promise<Outbound> {
    const queue: Queue = wanted ?? (conv.audience === 'partner' ? 'partner_support' : 'customer_experience');
    const open = await this.settings.value<string>('support.hours_open');
    const close = await this.settings.value<string>('support.hours_close');
    const now = new Date();
    const due = new Date(nextOpening(now, open, close).getTime() + (await this.settings.value<number>('support.first_response_minutes')) * 60_000);
    await this.db.tx(async (client) => {
      await client.query(
        `update conversations.conversations set queue = $2, status = 'waiting_agent', handoff_at = now(), first_response_due_at = $3, first_response_at = null,
                grievance_ack_due_at = case when $2 = 'grievance' then now() + interval '48 hours' else grievance_ack_due_at end,
                failed_intents = 0, version = version + 1, updated_at = now() where id = $1`, [conv.id, queue, due]);
      await this.audit.write(client, BOT, NO_META, { action: 'support.handoff', subjectType: 'conversations.conversation', subjectId: conv.id, scopeNodeId: conv.nodeId, detail: { number: conv.number, queue, reason } });
    });
    conv.status = 'waiting_agent';
    void contact;
    return handoffNote(queue, deskOpen(now, open, close), open);
  }

  private async backToBot(conversationId: string, actor: Actor | SystemActor, meta: RequestMeta = NO_META) {
    await this.db.tx(async (client) => {
      const conv = (await client.query(`update conversations.conversations set status = 'bot', queue = 'bot', assignee_id = null, failed_intents = 0, version = version + 1, updated_at = now()
        where id = $1 returning number, node_id as "nodeId"`, [conversationId])).rows[0];
      await this.audit.write(client, actor, meta, { action: 'support.back_to_bot', subjectType: 'conversations.conversation', subjectId: conversationId, scopeNodeId: conv?.nodeId, detail: { number: conv?.number } });
    });
  }

  // ── linking a chat to an account with a one-time code ──────────────────────────────────────────────────────────
  private codeHash(code: string): string {
    return this.env.secretKey ? createHmac('sha256', this.env.secretKey).update(`link:${code}`).digest('hex') : createHash('sha256').update(`link:${code}`).digest('hex');
  }

  async createLinkCode(actor: Actor, meta: RequestMeta) {
    const recent = (await this.db.pool.query(`select count(*)::int as n from conversations.link_codes where person_id = $1 and created_at > now() - interval '1 hour'`, [actor.personId])).rows[0].n;
    if (recent >= 5) throw tooMany('You asked for 5 codes in the last hour. Use the latest code or try again later.');
    let code = '';
    await this.db.tx(async (client) => {
      for (let tries = 0; tries < 5; tries += 1) {
        code = String(randomInt(0, 1_000_000)).padStart(6, '0');
        const clash = await client.query(`select 1 from conversations.link_codes where code_hash = $1 and used_at is null and expires_at > now()`, [this.codeHash(code)]);
        if (!clash.rowCount) break;
      }
      await client.query(`insert into conversations.link_codes (id, person_id, code_hash, expires_at) values ($1, $2, $3, now() + interval '10 minutes')`, [uuidv7(), actor.personId, this.codeHash(code)]);
      await this.audit.write(client, actor, meta, { action: 'support.link_code.created', subjectType: 'identity.person', subjectId: actor.personId });
    });
    const username = (await this.channels.current()).telegram.adapter.botUsername;
    return { code, expiresInMinutes: 10, telegramLink: username ? `https://t.me/${username}?start=link-${code}` : null, whatsappText: `LINK ${code}` };
  }

  private async link(contact: Contact, code: string | null): Promise<Outbound> {
    if (!code) return linkHelp(contact.channel, contact.trust);
    return this.db.tx(async (client) => {
      const locked = (await client.query(`select link_failures as n, link_locked_until > now() as locked from conversations.contacts where id = $1 for update`, [contact.id])).rows[0];
      if (locked.locked) return { text: 'Too many wrong codes. Wait an hour, then ask for a new code on the website.' };
      const found = (await client.query(
        `select id, person_id as "personId" from conversations.link_codes where code_hash = $1 and used_at is null and expires_at > now() for update`, [this.codeHash(code)])).rows[0];
      if (!found) {
        const failures = locked.n + 1;
        await client.query(`update conversations.contacts set link_failures = $2, link_locked_until = case when $3 then now() + interval '1 hour' else null end, updated_at = now() where id = $1`,
          [contact.id, failures >= 5 ? 0 : failures, failures >= 5]);
        return { text: 'That code is wrong or has expired. Ask for a new code in your GETITALL account and send it within 10 minutes.' };
      }
      await client.query(`update conversations.link_codes set used_at = now(), used_by_contact = $2 where id = $1`, [found.id, contact.id]);
      await client.query(`update conversations.contacts set person_id = $2, trust = 'verified', linked_at = coalesce(linked_at, now()), verified_at = now(), link_failures = 0, link_locked_until = null, version = version + 1, updated_at = now() where id = $1`, [contact.id, found.personId]);
      const facts = await this.personFacts(client, found.personId);
      await client.query(`update conversations.conversations set person_id = $2, audience = $3, node_id = coalesce(node_id, $4), updated_at = now() where contact_id = $1 and status <> 'resolved'`,
        [contact.id, found.personId, facts.partner ? 'partner' : 'customer', facts.nodeId]);
      await client.query(`insert into conversations.consents (id, contact_id, purpose, granted, source) values ($1, $2, 'service', true, 'link')`, [uuidv7(), contact.id]);
      await this.audit.write(client, BOT, NO_META, { action: 'support.contact.verified', subjectType: 'conversations.contact', subjectId: contact.id, detail: { channel: contact.channel, personId: found.personId } });
      return menu(null, 'Done. This chat is now connected to your GETITALL account, and you can see full order details here.');
    });
  }

  async myContacts(actor: Actor) {
    const { rows } = await this.db.pool.query(`select c.id, c.channel, c.display_name as "displayName", c.trust, c.linked_at as "linkedAt", c.verified_at as "verifiedAt"
      from conversations.contacts c where c.person_id = $1 order by c.updated_at desc`, [actor.personId]);
    return { data: rows };
  }

  async unlink(actor: Actor, meta: RequestMeta, contactId: string) {
    await this.db.tx(async (client) => {
      const row = (await client.query(`update conversations.contacts set person_id = null, trust = 'unlinked', linked_at = null, verified_at = null, version = version + 1, updated_at = now()
        where id = $1 and person_id = $2 returning id`, [contactId, actor.personId])).rows[0];
      if (!row) throw notFound('Connected chat');
      await client.query(`update conversations.conversations set person_id = null, updated_at = now() where contact_id = $1 and status <> 'resolved'`, [contactId]);
      await this.audit.write(client, actor, meta, { action: 'support.contact.unlinked', subjectType: 'conversations.contact', subjectId: contactId });
    });
    return { unlinked: true };
  }

  // ── sending ─────────────────────────────────────────────────────────────────────────────────────────────────────
  private async deliver(conversationId: string, contact: Contact, messages: Array<Outbound & { ai?: boolean }>, author: 'bot' | 'agent', authorId: string | null) {
    const results: Array<{ id: string; status: string; error: string | null }> = [];
    for (const message of messages) {
      const id = uuidv7();
      const body = message.template ? `[template ${message.template.name}]` : message.text;
      await this.db.pool.query(
        `insert into conversations.messages (id, conversation_id, direction, author, author_id, kind, body, template, status) values ($1, $2, 'out', $3, $4, $5, $6, $7, 'sending')`,
        [id, conversationId, author, authorId, message.template ? 'template' : message.choices?.length ? 'choice' : 'text', body.slice(0, 4096), message.template?.name ?? (message.ai ? 'ai' : null)],
      );
      try {
        const sent = await (await this.channels.current())[contact.channel as Channel].adapter.send({ externalId: contact.externalId, phone: contact.phone }, message);
        await this.db.pool.query(`update conversations.messages set status = 'sent', provider_message_id = $2, updated_at = now() where id = $1`, [id, sent.providerMessageId]);
        results.push({ id, status: 'sent', error: null });
      } catch (error) {
        const reason = (error as Error).message.slice(0, 300);
        await this.db.pool.query(`update conversations.messages set status = 'failed', error = $2, updated_at = now() where id = $1`, [id, reason]);
        this.logger.warn(`could not send to ${contact.channel} contact ${contact.id}: ${reason}`);
        results.push({ id, status: 'failed', error: reason });
      }
    }
    return results;
  }

  // ── the console inbox ───────────────────────────────────────────────────────────────────────────────────────────
  private scopeFilter(actor: Actor, permission: string, params: unknown[]): string {
    const scopes = scopesFor(actor.assignments, permission);
    if (!scopes.length) throw forbidden();
    if (scopes.includes(null)) return 'true';
    params.push(scopes);
    return `v.node_id in (select id from geography.nodes where path && $${params.length}::uuid[])`;
  }

  private async loadFor(db: Db, actor: Actor, id: string, permission: string, lock = false) {
    const row = (await db.query(`select ${CONVERSATION}, v.version, n.path from conversations.conversations v left join geography.nodes n on n.id = v.node_id where v.id = $1 ${lock ? 'for update of v' : ''}`, [id])).rows[0];
    if (!row) throw notFound('Conversation');
    const target = row.path ? { path: row.path } : { path: [] };
    if (!this.access.can(actor, 'support:conversations:read', target)) throw notFound('Conversation');
    if (permission !== 'support:conversations:read' && !this.access.can(actor, permission, target)) throw forbidden();
    return row as Conversation & { version: number };
  }

  async list(actor: Actor, filter: { queue?: string; status?: string; mine?: boolean; limit: number }) {
    const params: unknown[] = [];
    const where = [this.scopeFilter(actor, 'support:conversations:read', params)];
    if (filter.queue) { params.push(filter.queue); where.push(`v.queue = $${params.length}`); }
    if (filter.status === 'open') where.push(`v.status <> 'resolved'`);
    else if (filter.status) { params.push(filter.status); where.push(`v.status = $${params.length}`); }
    if (filter.mine) { params.push(actor.personId); where.push(`v.assignee_id = $${params.length}`); }
    const scopeParams: unknown[] = [];
    const scopeWhere = this.scopeFilter(actor, 'support:conversations:read', scopeParams);
    params.push(filter.limit);
    const { rows } = await this.db.pool.query(
      `select ${LIST} from conversations.conversations v join conversations.contacts c on c.id = v.contact_id
         left join identity.persons p on p.id = v.person_id left join identity.persons ap on ap.id = v.assignee_id
        where ${where.join(' and ')}
        order by (v.status = 'waiting_agent') desc, v.first_response_due_at nulls last, v.updated_at desc limit $${params.length}`, params);
    const counts = (await this.db.pool.query(
      `select v.queue, count(*)::int as n from conversations.conversations v where ${scopeWhere} and v.status = 'waiting_agent' group by v.queue`, scopeParams)).rows;
    return { data: rows, waiting: Object.fromEntries(counts.map((c) => [c.queue, c.n])) };
  }

  async get(actor: Actor, id: string) {
    await this.loadFor(this.db.pool, actor, id, 'support:conversations:read');
    const conv = (await this.db.pool.query(`select ${LIST}, c.phone, o.number as "orderNumber" from conversations.conversations v join conversations.contacts c on c.id = v.contact_id
      left join identity.persons p on p.id = v.person_id left join identity.persons ap on ap.id = v.assignee_id left join orders.orders o on o.id = v.order_id where v.id = $1`, [id])).rows[0];
    const messages = (await this.db.pool.query(`select m.id, m.direction, m.author, m.author_id as "authorId", ap.name as "authorName", m.kind, m.body, m.redacted_at as "redactedAt", m.template,
        m.status, m.error, m.created_at as "createdAt" from conversations.messages m left join identity.persons ap on ap.id = m.author_id where m.conversation_id = $1 order by m.created_at, m.id`, [id])).rows;
    const orders = conv.personId ? (await this.orderFacts(conv.personId, null)).map((o) => ({ number: o.number, status: o.status, placedAt: o.placedAt })) : [];
    const { phone, ...rest } = conv;
    return { ...rest, phoneMasked: phone ? maskPhone(phone) : null, windowOpen: conv.channel !== 'whatsapp' || (conv.windowExpiresAt && new Date(conv.windowExpiresAt) > new Date()), messages, orders };
  }

  async reply(actor: Actor, meta: RequestMeta, id: string, input: { text: string; useTemplate?: boolean }) {
    const prepared = await this.db.tx(async (client) => {
      const conv = await this.loadFor(client, actor, id, 'support:conversations:reply', true);
      if (conv.status === 'resolved') throw conflict('This conversation is resolved. The customer starts a new one by writing again.', 'resolved');
      const contact = await this.loadContact(client, conv.contactId);
      if (!(await this.consented(client, contact.id))) throw conflict('This contact sent STOP; no messages may be sent until they send START.', 'opted_out');
      if (!(await this.channelOn(conv.channel))) throw conflict(`${conv.channel === 'whatsapp' ? 'WhatsApp' : 'Telegram'} support is switched off or not connected on this server.`, 'channel_off');
      let outbound: Outbound = { text: input.text };
      if (conv.channel === 'whatsapp' && (!conv.windowExpiresAt || new Date(conv.windowExpiresAt) <= new Date())) {
        const template = await this.settings.value<string>('support.whatsapp_followup_template');
        if (!input.useTemplate || !template) throw conflict('The 24-hour WhatsApp window has closed, so only an approved template can be sent.' + (template ? ' Send the follow-up template instead.' : ' Set support.whatsapp_followup_template first.'), 'window_closed');
        outbound = { text: input.text, template: { name: template, language: await this.settings.value<string>('support.whatsapp_template_language') } };
      }
      await client.query(
        `update conversations.conversations set status = 'waiting_customer', assignee_id = coalesce(assignee_id, $2), first_response_at = coalesce(first_response_at, now()),
                queue = case when queue = 'bot' then 'customer_experience' else queue end, version = version + 1, updated_at = now() where id = $1`, [id, actor.personId]);
      await this.audit.write(client, actor, meta, { action: 'support.reply', subjectType: 'conversations.conversation', subjectId: id, scopeNodeId: conv.nodeId, detail: { number: conv.number, template: outbound.template?.name ?? null } });
      return { contact, outbound };
    });
    const [result] = await this.deliver(id, prepared.contact, [prepared.outbound], 'agent', actor.personId);
    if (result.status === 'failed') throw conflict(`The message could not be sent: ${result.error}`, 'send_failed');
    return { messageId: result.id, status: result.status };
  }

  async note(actor: Actor, meta: RequestMeta, id: string, text: string) {
    return this.db.tx(async (client) => {
      const conv = await this.loadFor(client, actor, id, 'support:conversations:reply');
      const messageId = uuidv7();
      await client.query(`insert into conversations.messages (id, conversation_id, direction, author, author_id, kind, body, status) values ($1, $2, 'note', 'agent', $3, 'note', $4, 'received')`, [messageId, id, actor.personId, text]);
      await this.audit.write(client, actor, meta, { action: 'support.note', subjectType: 'conversations.conversation', subjectId: id, scopeNodeId: conv.nodeId, detail: { number: conv.number } });
      return { messageId };
    });
  }

  async assign(actor: Actor, meta: RequestMeta, id: string, assigneeId: string | null, version: number) {
    return this.db.tx(async (client) => {
      const self = assigneeId === actor.personId;
      const conv = await this.loadFor(client, actor, id, self ? 'support:conversations:reply' : 'support:conversations:manage', true);
      if (conv.version !== version) throw conflict('Someone changed this conversation since you loaded it. Reload and try again.', 'stale_version');
      if (conv.status === 'resolved') throw conflict('This conversation is resolved.', 'resolved');
      if (assigneeId && !self) {
        const target = await this.access.assignmentsOf(assigneeId, client);
        const path = conv.nodeId ? (await this.access.target(conv.nodeId, client)).path : [];
        if (!target.some((a) => a.permissions.has('support:conversations:reply') && !a.organisationId && (a.scopeNodeId === null || path.includes(a.scopeNodeId)))) {
          throw badRequest('That person cannot reply to conversations in this place.');
        }
      }
      await client.query(`update conversations.conversations set assignee_id = $2, status = case when $2::uuid is null then 'waiting_agent' when status = 'waiting_agent' or status = 'bot' then 'assigned' else status end,
        queue = case when queue = 'bot' then 'customer_experience' else queue end, version = version + 1, updated_at = now() where id = $1`, [id, assigneeId]);
      await this.audit.write(client, actor, meta, { action: 'support.assign', subjectType: 'conversations.conversation', subjectId: id, scopeNodeId: conv.nodeId, detail: { number: conv.number, assigneeId } });
      return { assigned: assigneeId };
    });
  }

  async handBack(actor: Actor, meta: RequestMeta, id: string) {
    await this.loadFor(this.db.pool, actor, id, 'support:conversations:manage');
    await this.backToBot(id, actor, meta);
    return { status: 'bot' };
  }

  async resolve(actor: Actor, meta: RequestMeta, id: string, note: string | undefined) {
    return this.db.tx(async (client) => {
      const conv = await this.loadFor(client, actor, id, 'support:conversations:reply', true);
      if (conv.assigneeId && conv.assigneeId !== actor.personId && !this.access.can(actor, 'support:conversations:manage', { path: conv.nodeId ? (await this.access.target(conv.nodeId, client)).path : [] })) {
        throw forbidden('Only the assigned person or a team lead can resolve this conversation.');
      }
      if (conv.status === 'resolved') return { status: 'resolved' };
      await client.query(`update conversations.conversations set status = 'resolved', resolved_at = now(), resolved_by = $2, version = version + 1, updated_at = now() where id = $1`, [id, actor.personId]);
      if (note) await client.query(`insert into conversations.messages (id, conversation_id, direction, author, author_id, kind, body, status) values ($1, $2, 'note', 'agent', $3, 'note', $4, 'received')`, [uuidv7(), id, actor.personId, note]);
      await this.audit.write(client, actor, meta, { action: 'support.resolve', subjectType: 'conversations.conversation', subjectId: id, scopeNodeId: conv.nodeId, detail: { number: conv.number } });
      return { status: 'resolved' };
    });
  }

  /** Clears message text older than the retention setting; the record that a message existed stays. */
  async applyRetention(): Promise<number> {
    const days = await this.settings.value<number>('support.transcript_retention_days');
    const { rowCount } = await this.db.pool.query(
      `update conversations.messages set body = null, redacted_at = now(), updated_at = now() where body is not null and created_at < now() - make_interval(days => $1)`, [days]);
    return rowCount ?? 0;
  }
}
