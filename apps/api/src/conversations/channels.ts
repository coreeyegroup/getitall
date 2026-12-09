/**
 * Channel adapters for customer support: WhatsApp Cloud API (Meta direct) and the Telegram Bot API behind one contract.
 *
 * Why it exists: business code must never call a provider directly (AGENTS.md); messengers change, a BSP (Gupshup,
 *   Interakt), Instagram or web chat may be added later, so each one plugs in behind `ChannelAdapter` and the rest of
 *   the conversations module only sees neutral inbound items and outbound messages.
 * Purpose: verify a webhook against its raw body (WhatsApp `X-Hub-Signature-256`, HMAC-SHA256 with the app secret;
 *   Telegram `X-Telegram-Bot-Api-Secret-Token`), turn a webhook into neutral items each with a stable provider event
 *   id, and send text, choices (buttons or a list), a phone-number request (Telegram) or an approved template. With
 *   MESSAGING_PROVIDER=memory (tests) nothing leaves the process: messages land in `channelOutbox`.
 * Must never: accept a webhook whose signature or secret does not match (compared in constant time), log message
 *   text, tokens or full phone numbers, or treat a contact card someone forwarded as the sender's own number.
 * Dependencies: node:crypto, @getitall/env. Consumers: conversations.service, conversations.controller, tests.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { RuntimeEnv } from '@getitall/env';

export type Channel = 'whatsapp' | 'telegram';
export const CHANNELS: readonly Channel[] = ['whatsapp', 'telegram'];

/** One thing a messenger told us, in a neutral shape. */
export interface InboundItem {
  readonly eventId: string;
  readonly kind: 'message' | 'status' | 'other';
  readonly externalId?: string;
  /** E.164, only when the messenger itself vouches for it (WhatsApp sender, Telegram contact shared by its owner). */
  readonly phone?: string | null;
  readonly name?: string | null;
  readonly messageId?: string;
  readonly type?: 'text' | 'choice' | 'contact' | 'media' | 'other';
  readonly text?: string;
  readonly choiceId?: string;
  readonly callbackId?: string;
  readonly statusOf?: string;
  readonly status?: 'sent' | 'delivered' | 'read' | 'failed';
  readonly error?: string;
}

export interface Choice { readonly id: string; readonly title: string }
export interface Outbound {
  readonly text: string;
  readonly choices?: readonly Choice[];
  /** Telegram: show a "share my phone number" button. */
  readonly askPhone?: boolean;
  /** WhatsApp: an approved template (needed after the 24-hour window). */
  readonly template?: { readonly name: string; readonly language: string };
}
export interface Recipient { readonly externalId: string; readonly phone: string | null }

export interface ChannelAdapter {
  readonly channel: Channel;
  readonly configured: boolean;
  verify(rawBody: string, headers: Record<string, string | undefined>): boolean;
  parse(rawBody: string): InboundItem[];
  send(to: Recipient, message: Outbound): Promise<{ providerMessageId: string | null }>;
  /** Telegram: stop the button's spinner. */
  acknowledge?(callbackId: string): Promise<void>;
}

/** What the memory transport captured (tests only). */
export const channelOutbox: Array<{ channel: Channel; to: Recipient; message: Outbound }> = [];

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function whatsappSignatureValid(rawBody: string, header: string | undefined, appSecret: string): boolean {
  if (!header || !/^sha256=[0-9a-f]{64}$/.test(header)) return false;
  return same(header, `sha256=${createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex')}`);
}

const json = (raw: string): any => { try { return JSON.parse(raw); } catch { return null; } };
const clip = (text: unknown, max = 4096) => (typeof text === 'string' ? text.slice(0, max) : undefined);
const e164 = (digits: unknown) => (typeof digits === 'string' && /^\+?[1-9]\d{7,14}$/.test(digits) ? `+${digits.replace(/^\+/, '')}` : null);

async function call(url: string, init: RequestInit, what: string): Promise<any> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  const body: any = await response.json().catch(() => ({}));
  if (!response.ok) {
    const reason = body?.error?.message ?? body?.description ?? `HTTP ${response.status}`;
    throw new Error(`${what} refused the message: ${String(reason).slice(0, 200)}`);
  }
  return body;
}

// ── WhatsApp Cloud API ───────────────────────────────────────────────────────────────────────────────────────────
export class WhatsAppAdapter implements ChannelAdapter {
  readonly channel = 'whatsapp' as const;
  constructor(private readonly config: RuntimeEnv['whatsapp'], private readonly memory: boolean) {}
  get configured() { return !!this.config; }

  verify(rawBody: string, headers: Record<string, string | undefined>): boolean {
    return !!this.config && whatsappSignatureValid(rawBody, headers['x-hub-signature-256'], this.config.appSecret);
  }

  /** The GET handshake Meta makes when the webhook is saved. */
  challenge(mode: string | undefined, token: string | undefined, challenge: string | undefined): string | null {
    if (!this.config || mode !== 'subscribe' || !token || !challenge || !same(token, this.config.verifyToken)) return null;
    return /^[\w-]{1,200}$/.test(challenge) ? challenge : null;
  }

  parse(rawBody: string): InboundItem[] {
    const body = json(rawBody);
    const items: InboundItem[] = [];
    for (const entry of Array.isArray(body?.entry) ? body.entry : []) {
      for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
        const value = change?.value ?? {};
        const contacts: any[] = Array.isArray(value.contacts) ? value.contacts : [];
        for (const m of Array.isArray(value.messages) ? value.messages : []) {
          if (typeof m?.id !== 'string' || m.group_id) continue;
          const matched = contacts.find((c) => (m.from_user_id && c.user_id === m.from_user_id) || (m.from && c.wa_id === m.from));
          // Never borrow another sender's contact entry: a lone entry is used only when the message names no sender.
          const contact = matched ?? (!m.from_user_id && !m.from && contacts.length === 1 ? contacts[0] : {});
          const externalId = m.from_user_id ?? contact.user_id ?? m.from;
          if (typeof externalId !== 'string') continue;
          const base = { eventId: m.id, kind: 'message' as const, externalId, phone: e164(m.from ?? contact.wa_id), name: clip(contact.profile?.name, 120) ?? null, messageId: m.id };
          if (m.type === 'text') items.push({ ...base, type: 'text', text: clip(m.text?.body) });
          else if (m.type === 'interactive') {
            const reply = m.interactive?.button_reply ?? m.interactive?.list_reply;
            items.push({ ...base, type: 'choice', choiceId: clip(reply?.id, 200), text: clip(reply?.title, 200) });
          } else if (m.type === 'button') items.push({ ...base, type: 'choice', choiceId: clip(m.button?.payload, 200), text: clip(m.button?.text, 200) });
          else if (m.type === 'contacts') items.push({ ...base, type: 'contact', text: '[contact card]' });
          else if (['image', 'video', 'audio', 'document', 'sticker', 'location'].includes(m.type)) items.push({ ...base, type: 'media', text: `[${m.type}]` });
          else items.push({ ...base, type: 'other', text: `[${String(m.type ?? 'message').slice(0, 20)}]` });
        }
        for (const s of Array.isArray(value.statuses) ? value.statuses : []) {
          if (typeof s?.id !== 'string' || !['sent', 'delivered', 'read', 'failed'].includes(s.status)) continue;
          items.push({ eventId: `${s.id}:${s.status}`, kind: 'status', statusOf: s.id, status: s.status, error: clip(s.errors?.[0]?.title ?? s.errors?.[0]?.message, 300) });
        }
      }
    }
    return items;
  }

  payload(to: Recipient, message: Outbound): Record<string, unknown> {
    const address = to.phone ? { to: to.phone.replace(/^\+/, '') } : { recipient: to.externalId };
    const base = { messaging_product: 'whatsapp', recipient_type: 'individual', ...address };
    if (message.template) return { ...base, type: 'template', template: { name: message.template.name, language: { code: message.template.language } } };
    const choices = message.choices ?? [];
    if (!choices.length) return { ...base, type: 'text', text: { body: message.text.slice(0, 4096), preview_url: false } };
    if (choices.length <= 3) {
      return { ...base, type: 'interactive', interactive: { type: 'button', body: { text: message.text.slice(0, 1024) },
        action: { buttons: choices.map((c) => ({ type: 'reply', reply: { id: c.id.slice(0, 256), title: c.title.slice(0, 20) } })) } } };
    }
    return { ...base, type: 'interactive', interactive: { type: 'list', body: { text: message.text.slice(0, 1024) },
      action: { button: 'Choose', sections: [{ title: 'Options', rows: choices.slice(0, 10).map((c) => ({ id: c.id.slice(0, 200), title: c.title.slice(0, 24) })) }] } } };
  }

  async send(to: Recipient, message: Outbound) {
    if (this.memory) { channelOutbox.push({ channel: 'whatsapp', to, message }); return { providerMessageId: `wamid.memory.${channelOutbox.length}` }; }
    if (!this.config) throw new Error('WhatsApp is not connected on this server');
    const body = await call(`https://graph.facebook.com/${this.config.graphVersion}/${this.config.phoneNumberId}/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${this.config.accessToken}` }, body: JSON.stringify(this.payload(to, message)),
    }, 'WhatsApp');
    return { providerMessageId: typeof body?.messages?.[0]?.id === 'string' ? body.messages[0].id : null };
  }
}

// ── Telegram Bot API ─────────────────────────────────────────────────────────────────────────────────────────────
export class TelegramAdapter implements ChannelAdapter {
  readonly channel = 'telegram' as const;
  constructor(private readonly config: RuntimeEnv['telegram'], private readonly memory: boolean) {}
  get configured() { return !!this.config; }
  get botUsername() { return this.config?.botUsername ?? null; }

  verify(_rawBody: string, headers: Record<string, string | undefined>): boolean {
    const given = headers['x-telegram-bot-api-secret-token'];
    return !!this.config && !!given && same(given, this.config.webhookSecret);
  }

  parse(rawBody: string): InboundItem[] {
    const update = json(rawBody);
    if (!Number.isSafeInteger(update?.update_id)) return [];
    const eventId = String(update.update_id);
    const callback = update.callback_query;
    if (callback?.from?.id && callback.message?.chat?.type === 'private') {
      return [{ eventId, kind: 'message', externalId: String(callback.from.id), name: clip(callback.from.first_name, 120) ?? null, messageId: `cb-${callback.id}`,
        type: 'choice', choiceId: clip(callback.data, 64), text: clip(callback.data, 64), callbackId: String(callback.id) }];
    }
    const m = update.message;
    if (!m?.from?.id || m.chat?.type !== 'private' || m.from.is_bot) return [{ eventId, kind: 'other' }];
    const base = { eventId, kind: 'message' as const, externalId: String(m.from.id), name: clip(m.from.first_name, 120) ?? null, messageId: `${m.chat.id}:${m.message_id}` };
    if (typeof m.text === 'string') return [{ ...base, type: 'text', text: clip(m.text) }];
    if (m.contact) {
      // Only the sender's own card counts: Telegram sets contact.user_id to the card owner's id.
      const own = m.contact.user_id !== undefined && String(m.contact.user_id) === String(m.from.id);
      return [{ ...base, type: 'contact', text: own ? '[shared own phone number]' : '[contact card]', phone: own ? e164(m.contact.phone_number) : null }];
    }
    if (m.photo || m.document || m.video || m.voice || m.audio || m.sticker || m.location) return [{ ...base, type: 'media', text: '[attachment]' }];
    return [{ ...base, type: 'other', text: '[message]' }];
  }

  payload(to: Recipient, message: Outbound): Record<string, unknown> {
    const choices = message.choices ?? [];
    const markup = message.askPhone
      ? { keyboard: [[{ text: 'Share my phone number', request_contact: true }]], one_time_keyboard: true, resize_keyboard: true }
      : choices.length ? { inline_keyboard: choices.map((c) => [{ text: c.title.slice(0, 60), callback_data: c.id.slice(0, 64) }]) } : { remove_keyboard: true };
    return { chat_id: to.externalId, text: message.text.slice(0, 4096), reply_markup: markup, link_preview_options: { is_disabled: true } };
  }

  async send(to: Recipient, message: Outbound) {
    if (this.memory) { channelOutbox.push({ channel: 'telegram', to, message }); return { providerMessageId: `tg.memory.${channelOutbox.length}` }; }
    if (!this.config) throw new Error('Telegram is not connected on this server');
    const body = await call(`https://api.telegram.org/bot${this.config.botToken}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(this.payload(to, message)),
    }, 'Telegram');
    return { providerMessageId: body?.result?.message_id !== undefined ? `${to.externalId}:${body.result.message_id}` : null };
  }

  async acknowledge(callbackId: string): Promise<void> {
    if (this.memory || !this.config) return;
    await call(`https://api.telegram.org/bot${this.config.botToken}/answerCallbackQuery`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ callback_query_id: callbackId }),
    }, 'Telegram').catch(() => undefined);
  }
}

export function channelsFrom(env: RuntimeEnv): { whatsapp: WhatsAppAdapter; telegram: TelegramAdapter } {
  const memory = env.messagingProvider === 'memory';
  return { whatsapp: new WhatsAppAdapter(env.whatsapp, memory), telegram: new TelegramAdapter(env.telegram, memory) };
}
