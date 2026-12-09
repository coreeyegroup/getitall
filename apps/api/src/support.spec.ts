/**
 * WhatsApp and Telegram support end to end (0.29.0) through the real HTTP API and job queue, with the messengers
 * replaced by the memory transport: signed webhooks stored once, channels off until switched on, keywords and consent
 * (STOP/START), linking by a vouched phone number (masked facts) and by a link code (full facts), a forwarded contact
 * card refused, no access to another customer's order, BSUID-only WhatsApp senders, delivery statuses out of order,
 * handoff and the inbox (scope, reply, note, resolve), the 24-hour WhatsApp window and its template, partner and
 * grievance routing, the AI agent through its tools only, retention, and job retries.
 * Runs against GETITALL_TEST_DATABASE_URL (skipped without it).
 * Must never: reach a real messenger or AI provider, or run against a database whose name lacks "test".
 */
import { strict as assert } from 'node:assert';
import { createHmac } from 'node:crypto';
import { after, before, test } from 'node:test';
import { startCommerce, type Commerce, type Json } from './orders/commerce-fixture';
import { JobsService } from './core/jobs.service';
import { channelOutbox } from './conversations/channels';
import { setTestSupportAgent } from './conversations/ai';
import { ConversationsService } from './conversations/conversations.service';

const databaseUrl = process.env.GETITALL_TEST_DATABASE_URL;
const skip = !databaseUrl && 'GETITALL_TEST_DATABASE_URL not set';
const WA_SECRET = 'wa-app-secret-for-tests';
const TG_SECRET = 't'.repeat(40);
const SEED = 35;
const phone = (n: number) => `9${SEED}${String(n).padStart(7, '0')}`;
let c: Commerce;

before(async () => {
  if (!databaseUrl) return;
  c = await startCommerce(databaseUrl, SEED, {
    WHATSAPP_ACCESS_TOKEN: 'test-access-token', WHATSAPP_PHONE_NUMBER_ID: '1234567890', WHATSAPP_APP_SECRET: WA_SECRET, WHATSAPP_VERIFY_TOKEN: 'verify-token-0123456789',
    TELEGRAM_BOT_TOKEN: `12345:${'a'.repeat(35)}`, TELEGRAM_WEBHOOK_SECRET: TG_SECRET, TELEGRAM_BOT_USERNAME: 'getitall_test_bot',
  });
});
after(async () => { setTestSupportAgent(null); await c?.close(); });

test('WhatsApp and Telegram support end to end', { skip, timeout: 300_000 }, async () => {
  const { call, ok, owner, asha, pool } = c;
  const drain = () => c.app.get(JobsService).drain();
  let seq = 1000;
  const tgUpdate = (from: number, message: Json) => ({ update_id: ++seq, message: { message_id: seq, from: { id: from, first_name: 'Asha' }, chat: { id: from, type: 'private' }, ...message } });
  const tgPost = (update: Json, secret = TG_SECRET) => call(null, 'POST', '/conversations/webhooks/telegram', JSON.stringify(update), { 'x-telegram-bot-api-secret-token': secret });
  const sent = () => channelOutbox.length;
  /** Sends a Telegram text, runs the queue, returns the replies it caused. */
  const tg = async (from: number, text: string) => { const before = sent(); await ok(tgPost(tgUpdate(from, { text }))); await drain(); return channelOutbox.slice(before); };
  const waPost = (payload: Json, secret = WA_SECRET) => {
    const body = JSON.stringify(payload);
    return call(null, 'POST', '/conversations/webhooks/whatsapp', body, { 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` });
  };
  const wa = async (from: string | null, userId: string, text: string) => {
    const before = sent();
    await ok(waPost({ entry: [{ changes: [{ value: { contacts: [{ profile: { name: 'Sender' }, ...(from ? { wa_id: from } : {}), user_id: userId }],
      messages: [{ ...(from ? { from } : {}), from_user_id: userId, id: `wamid.in.${++seq}`, type: 'text', text: { body: text } }] } }] }] }));
    await drain();
    return channelOutbox.slice(before);
  };
  const contact = async (channel: string, externalId: string) => (await pool.query(`select * from conversations.contacts where channel = $1 and external_id = $2`, [channel, externalId])).rows[0];
  const openConversation = async (contactId: string) => (await pool.query(`select * from conversations.conversations where contact_id = $1 and status <> 'resolved'`, [contactId])).rows[0];
  const buy = async (person: { token: string }, key: string) => {
    await ok(call(person.token, 'PUT', '/cart/lines', { variantId: c.citrus.id, quantity: 1 }));
    await ok(call(person.token, 'PUT', '/cart/place', { pincode: '560102' }));
    const checkout = await ok(call(person.token, 'POST', '/checkout', { address: '12 Main Road, HSR Layout, Bengaluru', contactPhone: phone(101), paymentMethod: 'online', idempotencyKey: key }), 201);
    await ok(call(person.token, 'POST', `/checkout/${checkout.id}/sandbox-pay`, { outcome: 'success' }));
    return (await ok(call(person.token, 'GET', `/checkout/${checkout.id}`))).orders[0].number as string;
  };

  // ── webhooks: signature first, WhatsApp handshake ──
  assert.equal((await tgPost(tgUpdate(501, { text: 'hi' }), 'x'.repeat(40))).status, 403);
  assert.equal((await waPost({ entry: [] }, 'wrong-secret')).status, 403);
  assert.equal((await pool.query(`select count(*)::int as n from conversations.inbound_events`)).rows[0].n, 0, 'nothing stored from a bad signature');
  const handshake = await fetch(`${c.base}/api/v1/conversations/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-token-0123456789&hub.challenge=987654`);
  assert.deepEqual([handshake.status, await handshake.text()], [200, '987654']);
  assert.equal((await fetch(`${c.base}/api/v1/conversations/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=nope-nope-nope-nope&hub.challenge=1`)).status, 403);

  // ── switched off: stored, no reply ──
  assert.equal((await tg(501, 'hi')).length, 0, 'no reply while Telegram support is off');
  assert.equal((await pool.query(`select count(*)::int as n from conversations.messages where direction = 'in'`)).rows[0].n, 1);
  await c.setting('support.telegram_enabled', null, true);
  await c.setting('support.whatsapp_enabled', null, true);
  const status = await ok(call(owner, 'GET', '/conversations/status'));
  assert.deepEqual([status.whatsapp.connected, status.whatsapp.enabled, status.telegram.enabled], [true, true, true]);

  // ── the menu, once per provider event ──
  const hello = tgUpdate(501, { text: 'hi' });
  const before = sent();
  await ok(tgPost(hello));
  assert.deepEqual(await ok(tgPost(hello)), { received: 1, queued: 0 }, 'a repeated update is stored once');
  await drain();
  const menuReplies = channelOutbox.slice(before);
  assert.equal(menuReplies.length, 1);
  assert.match(menuReplies[0].message.text, /GETITALL support/);
  assert.deepEqual(menuReplies[0].message.choices?.map((x) => x.id), ['menu.track', 'menu.returns', 'menu.person']);
  assert.equal((await tg(501, 'thanks')).length, 0, 'acknowledgements get no (paid) reply');

  // ── unlinked: no order facts; a forwarded contact card does not link ──
  let replies = await tg(501, 'track my order');
  assert.equal(replies[0].message.askPhone, true);
  await ok(tgPost(tgUpdate(501, { contact: { phone_number: `91${phone(101)}`, user_id: 999 } })));
  await drain();
  assert.equal((await contact('telegram', '501')).trust, 'unlinked', 'someone else\'s contact card never links');
  await ok(tgPost(tgUpdate(501, { contact: { phone_number: `91${phone(101)}`, user_id: 501 } })));
  await drain();
  assert.deepEqual([(await contact('telegram', '501')).trust, (await contact('telegram', '501')).person_id], ['linked', asha.id]);

  // ── linked: masked order facts, own orders only ──
  const order = await buy(asha, 'support-asha-1');
  const bina = await c.newPerson('Bina Customer', phone(102), 'bina.customer');
  const binaOrder = await buy(bina, 'support-bina-1');
  replies = await tg(501, 'where is my order');
  assert.match(replies[0].message.text, new RegExp(order));
  assert.doesNotMatch(replies[0].message.text, new RegExp(binaOrder));
  replies = await tg(501, order);
  assert.match(replies[0].message.text, new RegExp(`${order}: placed`));
  assert.doesNotMatch(replies[0].message.text, /₹/, 'amounts only after verification');
  replies = await tg(501, binaOrder);
  assert.match(replies[0].message.text, /could not find/, 'another customer\'s order is never shown');

  // ── a link code proves the account: full facts ──
  const link = await ok(call(asha.token, 'POST', '/conversations/link-code'), 201);
  assert.match(link.code, /^\d{6}$/);
  assert.equal(link.telegramLink, `https://t.me/getitall_test_bot?start=link-${link.code}`);
  replies = await tg(501, `LINK ${link.code}`);
  assert.match(replies[0].message.text, /connected to your GETITALL account/);
  assert.equal((await contact('telegram', '501')).trust, 'verified');
  replies = await tg(501, order);
  assert.match(replies[0].message.text, /₹900/);
  assert.match((await tg(502, `LINK ${link.code}`))[0].message.text, /wrong or has expired/, 'a used code works once');
  for (let i = 0; i < 4; i += 1) await tg(502, `LINK 00000${i}`);
  assert.match((await tg(502, `LINK ${link.code}`))[0].message.text, /Too many wrong codes/);
  assert.deepEqual((await ok(call(asha.token, 'GET', '/conversations/my-chats'))).data.map((x: Json) => [x.channel, x.trust]), [['telegram', 'verified']]);

  // ── WhatsApp: a BSUID-only sender is asked to link; statuses out of order end at "read" ──
  replies = await wa(null, 'IN.anon', 'where is my order');
  assert.match(replies[0].message.text, /LINK 123456/);
  assert.deepEqual(replies[0].to, { externalId: 'IN.anon', phone: null });
  const anon = await contact('whatsapp', 'IN.anon');
  const out = (await pool.query(`select m.provider_message_id as id from conversations.messages m join conversations.conversations v on v.id = m.conversation_id where v.contact_id = $1 and m.direction = 'out'`, [anon.id])).rows[0].id;
  await ok(waPost({ entry: [{ changes: [{ value: { statuses: [{ id: out, status: 'read' }] } }] }] }));
  await ok(waPost({ entry: [{ changes: [{ value: { statuses: [{ id: out, status: 'delivered' }, { id: out, status: 'read' }] } }] }] }));
  await drain();
  assert.equal((await pool.query(`select status from conversations.messages where provider_message_id = $1`, [out])).rows[0].status, 'read');

  // ── a partner's own number: partner audience and queue ──
  await wa(`91${phone(201)}`, 'IN.ravi', 'hello');
  const ravi = await contact('whatsapp', 'IN.ravi');
  assert.deepEqual([ravi.trust, (await openConversation(ravi.id)).audience], ['linked', 'partner']);
  replies = await wa(`91${phone(201)}`, 'IN.ravi', 'I want to talk to a person');
  assert.match(replies[0].message.text, /partner support team/);
  const raviConv = await openConversation(ravi.id);
  assert.deepEqual([raviConv.queue, raviConv.status], ['partner_support', 'waiting_agent']);

  // ── STOP and START ──
  assert.match((await tg(501, 'STOP'))[0].message.text, /not get messages/);
  assert.equal((await tg(501, 'track')).length, 0, 'nothing after STOP');
  assert.match((await tg(501, 'START'))[0].message.text, /Welcome back/);
  await assert.rejects(pool.query(`update conversations.consents set granted = true`), /append-only/);

  // ── handoff and the inbox ──
  replies = await tg(501, 'can I talk to a person');
  assert.match(replies[0].message.text, /support team will reply/);
  assert.equal((await tg(501, 'my parcel is damaged')).length, 0, 'the bot is quiet while a person owns it');
  const ashaContact = await contact('telegram', '501');
  const conv = await openConversation(ashaContact.id);
  assert.deepEqual([conv.queue, conv.status, conv.node_id], ['customer_experience', 'waiting_agent', c.places.hsr.id]);
  const inbox = await ok(call(owner, 'GET', '/conversations?status=open'));
  assert.ok(inbox.data.some((x: Json) => x.id === conv.id));
  assert.equal(inbox.waiting.customer_experience, 1);
  const detail = await ok(call(owner, 'GET', `/conversations/${conv.id}`));
  assert.equal(detail.phoneMasked, `+91******${phone(101).slice(-3)}`);
  assert.ok(detail.messages.some((m: Json) => m.body === 'my parcel is damaged'));
  assert.deepEqual(detail.orders.map((o: Json) => o.number), [order]);

  // Agents see only conversations in their places; a plain agent may reply but not hand back.
  const meena = await c.newPerson('Meena Agent', phone(301), 'meena.agent');
  c.admin(['grant', phone(301), 'support_agent', c.places.mys.id]);
  const kiran = await c.newPerson('Kiran Agent', phone(302), 'kiran.agent');
  c.admin(['grant', phone(302), 'support_agent', c.places.blr.id]);
  assert.equal((await call(meena.token, 'GET', `/conversations/${conv.id}`)).status, 404);
  assert.equal((await ok(call(meena.token, 'GET', '/conversations?status=open'))).data.length, 0);
  assert.equal((await call(kiran.token, 'POST', `/conversations/${conv.id}/hand-back`)).status, 403);
  assert.equal((await call(asha.token, 'GET', `/conversations/${conv.id}`)).status, 404, 'customers do not read the inbox');
  await ok(call(kiran.token, 'POST', `/conversations/${conv.id}/take`, { version: detail.version }));
  const beforeReply = sent();
  await ok(call(kiran.token, 'POST', `/conversations/${conv.id}/reply`, { text: 'Sorry about that. We are arranging a replacement.' }), 201);
  assert.equal(channelOutbox[beforeReply].message.text, 'Sorry about that. We are arranging a replacement.');
  await ok(call(kiran.token, 'POST', `/conversations/${conv.id}/notes`, { text: 'Seller informed' }), 201);
  const afterReply = await ok(call(kiran.token, 'GET', `/conversations/${conv.id}`));
  assert.deepEqual([afterReply.status, afterReply.assigneeName, !!afterReply.firstResponseAt], ['waiting_customer', 'Kiran Agent', true]);
  await ok(call(kiran.token, 'POST', `/conversations/${conv.id}/resolve`, { note: 'Replacement booked' }));
  replies = await tg(501, 'hi');
  assert.match(replies[0].message.text, /GETITALL support/, 'a new conversation starts with the bot');
  assert.notEqual((await openConversation(ashaContact.id)).id, conv.id);

  // ── the 24-hour WhatsApp window ──
  await ok(call(owner, 'POST', `/conversations/${raviConv.id}/reply`, { text: 'Hello Ravi, how can we help?' }), 201);
  await pool.query(`update conversations.conversations set window_expires_at = now() - interval '1 minute' where id = $1`, [raviConv.id]);
  const closed = await call(owner, 'POST', `/conversations/${raviConv.id}/reply`, { text: 'Any update?' });
  assert.deepEqual([closed.status, closed.body.code], [409, 'window_closed']);
  await c.setting('support.whatsapp_followup_template', null, 'update_on_your_request');
  await ok(call(owner, 'POST', `/conversations/${raviConv.id}/reply`, { text: 'Any update?', useTemplate: true }), 201);
  assert.deepEqual(channelOutbox.at(-1)!.message.template, { name: 'update_on_your_request', language: 'en' });

  // ── grievances get their own queue and the 48-hour clock ──
  await tg(503, 'hi');
  replies = await tg(503, 'this is fraud, I will go to consumer court');
  assert.match(replies[0].message.text, /grievance officer/);
  const grievance = await openConversation((await contact('telegram', '503')).id);
  assert.equal(grievance.queue, 'grievance');
  assert.ok(Math.abs(new Date(grievance.grievance_ack_due_at).getTime() - Date.now() - 48 * 3600_000) < 120_000);

  // ── the AI agent answers free text only through the contact's own tools ──
  const asked: string[] = [];
  setTestSupportAgent({ answer: async (input) => {
    asked.push(await input.tools.orderStatus(binaOrder));
    return { reply: `Auto: ${await input.tools.orderStatus(order)}`, handoff: false };
  } });
  assert.equal((await tg(501, 'the colour of the bottle is odd')).at(0)?.message.text.startsWith('Sorry, I did not understand'), true, 'AI off: the menu');
  await c.setting('support.ai_enabled', null, true);
  replies = await tg(501, 'my parcel is late, what is happening');
  assert.match(replies[0].message.text, new RegExp(`^Auto: ${order}`));
  assert.deepEqual(asked, ['No such order on this account.'], 'the AI cannot read another customer\'s order');
  setTestSupportAgent({ answer: async () => ({ reply: null, handoff: true, reason: 'damage reported' }) });
  replies = await tg(501, 'the bottle arrived broken and leaking everywhere');
  assert.match(replies[0].message.text, /support team will reply/);
  assert.equal((await openConversation(ashaContact.id)).status, 'waiting_agent');
  setTestSupportAgent(null);

  // ── unlinking, retention, job retries ──
  const chats = (await ok(call(asha.token, 'GET', '/conversations/my-chats'))).data;
  await ok(call(asha.token, 'POST', `/conversations/my-chats/${chats[0].id}/unlink`));
  assert.equal((await contact('telegram', '501')).trust, 'unlinked');
  await pool.query(`update conversations.messages set created_at = now() - interval '400 days' where conversation_id = $1`, [conv.id]);
  assert.ok((await c.app.get(ConversationsService).applyRetention()) > 0);
  assert.equal((await pool.query(`select count(*)::int as n from conversations.messages where conversation_id = $1 and body is not null`, [conv.id])).rows[0].n, 0);
  await pool.query(`insert into jobs.queue (id, kind, payload) values ('0190f000-0000-7000-8000-00000000f001', 'nobody.handles_this', '{}')`);
  await drain();
  const job = (await pool.query(`select status, attempts, last_error as "lastError", run_after > now() as later from jobs.queue where id = '0190f000-0000-7000-8000-00000000f001'`)).rows[0];
  assert.deepEqual(job, { status: 'queued', attempts: 1, lastError: 'no handler for job kind nobody.handles_this', later: true });
  assert.equal((await pool.query(`select count(*)::int as n from jobs.queue where status <> 'done' and kind = 'support.inbound'`)).rows[0].n, 0, 'every webhook job finished');
});
