/**
 * Support channel connections managed in the console: add, change, switch on or off, test, connect the webhook, delete.
 *
 * Why it exists: the owner must not have to edit platform.env and run curl commands to connect WhatsApp or Telegram
 *   (owner feedback, 9 Dec 2026). Keys typed in the console are kept encrypted in `conversations.channel_settings`;
 *   platform.env stays an optional fallback for a messenger that has no row here.
 * Purpose: resolve the live adapter and on/off state for each messenger (console row first, then platform.env with the
 *   0.29.0 setting); show each connection with its secrets masked; save (validating the keys with the provider), test,
 *   connect the webhook (Telegram setWebhook; WhatsApp app subscription and business-account subscription), delete.
 *   With MESSAGING_PROVIDER=memory nothing leaves the process: provider calls land in `providerCalls`.
 * Must never: return or log a token or secret (only the last four characters), store one unencrypted, keep a cached
 *   connection after it changed, or connect a webhook to a non-HTTPS address.
 * Dependencies: core (db, access, errors), audit, settings, identity/totp (encrypt), ./channels. Consumers:
 *   conversations.service, conversations.controller, the console Support channels page, tests.
 */
import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { RuntimeEnv } from '@getitall/env';
import type { Actor, RequestMeta } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService } from '../core/db.service';
import { badRequest, conflict, forbidden, notFound, unavailable } from '../core/errors';
import { RUNTIME_ENV } from '../tokens';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { decrypt, encrypt } from '../identity/totp';
import { TelegramAdapter, WhatsAppAdapter, type Channel } from './channels';

export const MANAGE = 'support:channels:manage';
const WEBHOOK_PATH = '/api/v1/conversations/webhooks';

/** Provider calls captured with MESSAGING_PROVIDER=memory (tests only). */
export const providerCalls: Array<{ channel: Channel; method: string; url: string; body: Record<string, unknown> | null }> = [];

type WhatsAppConfig = NonNullable<RuntimeEnv['whatsapp']>;
type TelegramConfig = NonNullable<RuntimeEnv['telegram']>;
interface Row {
  channel: Channel; enabled: boolean; settings: Record<string, string>; secrets: string | null; secretHints: Record<string, string>;
  webhookUrl: string | null; webhookConnectedAt: string | null; checkedAt: string | null; checkOk: boolean | null; checkMessage: string | null;
  updatedByName: string | null; updatedAt: string; version: number;
}
export interface Resolved {
  whatsapp: { adapter: WhatsAppAdapter; enabled: boolean; source: 'console' | 'server' | 'none' };
  telegram: { adapter: TelegramAdapter; enabled: boolean; source: 'console' | 'server' | 'none' };
}

const hint = (secret: string) => (secret.length > 8 ? `…${secret.slice(-4)}` : '…');
const GRAPH_VERSION = /^v\d{1,2}\.\d$/;

@Injectable()
export class ChannelConfigService {
  private cache: {
    at: number;
    whatsapp: { adapter: WhatsAppAdapter; rowEnabled: boolean | null; source: 'console' | 'server' | 'none' };
    telegram: { adapter: TelegramAdapter; rowEnabled: boolean | null; source: 'console' | 'server' | 'none' };
  } | null = null;

  constructor(
    private readonly db: DbService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    @Inject(RUNTIME_ENV) private readonly env: RuntimeEnv,
  ) {}

  private get memory() { return this.env.messagingProvider === 'memory'; }

  // ── resolving the live connections ──────────────────────────────────────────────────────────────────────────────
  async current(): Promise<Resolved> {
    // Connections are cached briefly (and dropped on every change here); the 0.29.0 on/off setting that a messenger
    // configured only in platform.env still follows is read each time, so a setting change applies at once.
    if (!this.cache || Date.now() - this.cache.at > 10_000) {
      const rows = await this.rows();
      const wa = rows.get('whatsapp');
      const tg = rows.get('telegram');
      const waConfig = wa?.secrets ? this.whatsappFrom(wa) : this.env.whatsapp;
      const tgConfig = tg?.secrets ? this.telegramFrom(tg) : this.env.telegram;
      this.cache = {
        at: Date.now(),
        whatsapp: { adapter: new WhatsAppAdapter(waConfig, this.memory), rowEnabled: wa ? wa.enabled : null, source: wa?.secrets ? 'console' : this.env.whatsapp ? 'server' : 'none' },
        telegram: { adapter: new TelegramAdapter(tgConfig, this.memory), rowEnabled: tg ? tg.enabled : null, source: tg?.secrets ? 'console' : this.env.telegram ? 'server' : 'none' },
      };
    }
    const c = this.cache;
    const on = async (channel: Channel) => {
      const entry = c[channel];
      if (!entry.adapter.configured) return false;
      return entry.rowEnabled ?? (await this.settings.value<boolean>(`support.${channel}_enabled`));
    };
    return {
      whatsapp: { adapter: c.whatsapp.adapter, enabled: await on('whatsapp'), source: c.whatsapp.source },
      telegram: { adapter: c.telegram.adapter, enabled: await on('telegram'), source: c.telegram.source },
    };
  }

  private forget() { this.cache = null; }

  private async rows(): Promise<Map<Channel, Row>> {
    const { rows } = await this.db.pool.query<Row>(
      `select s.channel, s.enabled, s.settings, s.secrets, s.secret_hints as "secretHints", s.webhook_url as "webhookUrl",
              s.webhook_connected_at as "webhookConnectedAt", s.checked_at as "checkedAt", s.check_ok as "checkOk", s.check_message as "checkMessage",
              p.name as "updatedByName", s.updated_at as "updatedAt", s.version
         from conversations.channel_settings s left join identity.persons p on p.id = s.updated_by`);
    return new Map(rows.map((r) => [r.channel, r]));
  }

  private key(): Buffer {
    if (!this.env.secretKey) throw unavailable('GETITALL_SECRET_KEY is not configured on this server, so channel keys cannot be stored safely.');
    return this.env.secretKey;
  }

  private open(row: Row): Record<string, string> {
    return row.secrets ? JSON.parse(decrypt(this.key(), row.secrets)) : {};
  }

  private whatsappFrom(row: Row): WhatsAppConfig {
    const s = this.open(row);
    return { accessToken: s.accessToken, appSecret: s.appSecret, verifyToken: s.verifyToken, phoneNumberId: row.settings.phoneNumberId, graphVersion: row.settings.graphVersion || 'v26.0' };
  }

  private telegramFrom(row: Row): TelegramConfig {
    const s = this.open(row);
    return { botToken: s.botToken, webhookSecret: s.webhookSecret, botUsername: row.settings.botUsername || undefined };
  }

  // ── the console page ────────────────────────────────────────────────────────────────────────────────────────────
  private allow(actor: Actor) {
    if (!this.access.holdsAnywhere(actor, MANAGE)) throw forbidden();
  }

  async view(actor: Actor) {
    this.allow(actor);
    const rows = await this.rows();
    const live = await this.current();
    const one = (channel: Channel) => {
      const row = rows.get(channel);
      const verifyToken = channel === 'whatsapp'
        ? (row?.secrets ? this.open(row).verifyToken : this.env.whatsapp?.verifyToken) ?? null
        : null;
      return {
        channel,
        source: live[channel].source,
        enabled: live[channel].enabled,
        settings: row?.settings ?? (channel === 'whatsapp' && this.env.whatsapp ? { phoneNumberId: this.env.whatsapp.phoneNumberId, graphVersion: this.env.whatsapp.graphVersion }
          : channel === 'telegram' && this.env.telegram ? { botUsername: this.env.telegram.botUsername ?? '' } : {}),
        secretHints: row?.secretHints ?? {},
        // Meta asks for this when the webhook is set by hand; it proves nothing to anyone else, so it is shown in full.
        verifyToken,
        webhookPath: `${WEBHOOK_PATH}/${channel}`,
        webhookUrl: row?.webhookUrl ?? null,
        webhookConnectedAt: row?.webhookConnectedAt ?? null,
        checkedAt: row?.checkedAt ?? null, checkOk: row?.checkOk ?? null, checkMessage: row?.checkMessage ?? null,
        updatedByName: row?.updatedByName ?? null, updatedAt: row?.updatedAt ?? null,
        version: row?.version ?? 0,
        serverFileHasKeys: channel === 'whatsapp' ? !!this.env.whatsapp : !!this.env.telegram,
      };
    };
    return { whatsapp: one('whatsapp'), telegram: one('telegram'), secretKeyReady: !!this.env.secretKey };
  }

  /** Adds or changes a connection. A secret left out keeps the stored one. The keys are checked with the provider first. */
  async save(actor: Actor, meta: RequestMeta, channel: Channel, input: Record<string, string | undefined>, version: number) {
    this.allow(actor);
    const key = this.key();
    const rows = await this.rows();
    const row = rows.get(channel);
    if ((row?.version ?? 0) !== version) throw conflict('Someone changed this connection meanwhile. Reload and try again.', 'version_conflict');
    const old = row?.secrets ? this.open(row) : {};
    let settings: Record<string, string>;
    let secrets: Record<string, string>;
    let check: { ok: boolean; message: string };
    const wasOn = (await this.current())[channel].enabled;
    if (channel === 'telegram') {
      const botToken = input.botToken?.trim() || old.botToken;
      if (!botToken) throw badRequest('Paste the bot token from BotFather.', [{ field: 'botToken', message: 'is required' }]);
      if (!/^\d{5,15}:[A-Za-z0-9_-]{30,}$/.test(botToken)) throw badRequest('That does not look like a BotFather token (digits, a colon, then letters).', [{ field: 'botToken', message: 'is not a bot token' }]);
      secrets = { botToken, webhookSecret: old.webhookSecret || randomBytes(32).toString('hex') };
      const me = await this.telegramCall(botToken, 'getMe', {});
      if (!me.ok) throw badRequest(`Telegram did not accept this token: ${me.message}`, [{ field: 'botToken', message: 'was refused by Telegram' }]);
      settings = { botUsername: String(me.result?.username ?? input.botUsername ?? '') };
      check = { ok: true, message: `Connected to @${settings.botUsername}` };
    } else {
      const accessToken = input.accessToken?.trim() || old.accessToken;
      const appSecret = input.appSecret?.trim() || old.appSecret;
      const phoneNumberId = input.phoneNumberId?.trim() || row?.settings.phoneNumberId;
      const graphVersion = input.graphVersion?.trim() || row?.settings.graphVersion || 'v26.0';
      const problems = [
        !accessToken && { field: 'accessToken', message: 'is required' },
        !appSecret && { field: 'appSecret', message: 'is required' },
        !(phoneNumberId && /^\d{5,20}$/.test(phoneNumberId)) && { field: 'phoneNumberId', message: 'must be the numeric Phone number ID' },
        !GRAPH_VERSION.test(graphVersion) && { field: 'graphVersion', message: 'must look like v26.0' },
        input.wabaId && !/^\d{5,20}$/.test(input.wabaId.trim()) && { field: 'wabaId', message: 'must be numeric' },
        input.appId && !/^\d{5,20}$/.test(input.appId.trim()) && { field: 'appId', message: 'must be numeric' },
      ].filter(Boolean) as Array<{ field: string; message: string }>;
      if (problems.length) throw badRequest('Some WhatsApp details are missing or wrong.', problems);
      secrets = { accessToken: accessToken!, appSecret: appSecret!, verifyToken: old.verifyToken || randomBytes(24).toString('hex') };
      settings = {
        phoneNumberId: phoneNumberId!, graphVersion,
        wabaId: input.wabaId !== undefined ? input.wabaId.trim() : row?.settings.wabaId ?? '',
        appId: input.appId !== undefined ? input.appId.trim() : row?.settings.appId ?? '',
      };
      check = await this.whatsappCheck({ accessToken: accessToken!, phoneNumberId: phoneNumberId!, graphVersion });
      if (!check.ok) throw badRequest(`WhatsApp did not accept these details: ${check.message}`, [{ field: 'accessToken', message: 'or the Phone number ID was refused by Meta' }]);
    }
    const hints = Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, hint(v)]));
    const changed = Object.keys(secrets).filter((k) => secrets[k] !== old[k]);
    await this.db.tx(async (client) => {
      await client.query(
        `insert into conversations.channel_settings (channel, enabled, settings, secrets, secret_hints, checked_at, check_ok, check_message, updated_by)
         values ($1, $8, $2, $3, $4, now(), $5, $6, $7)
         on conflict (channel) do update set settings = $2, secrets = $3, secret_hints = $4, checked_at = now(), check_ok = $5, check_message = $6,
           updated_by = $7, version = conversations.channel_settings.version + 1, updated_at = now()`,
        [channel, settings, encrypt(key, JSON.stringify(secrets)), hints, check.ok, check.message, actor.personId, wasOn],
      );
      await this.audit.write(client, actor, meta, {
        action: row ? 'support.channel.changed' : 'support.channel.added', subjectType: 'conversations.channel', subjectId: channel,
        detail: { channel, settings, secretsChanged: changed },
      });
    });
    this.forget();
    return this.view(actor);
  }

  async setEnabled(actor: Actor, meta: RequestMeta, channel: Channel, enabled: boolean, version: number) {
    this.allow(actor);
    const live = await this.current();
    if (enabled && live[channel].source === 'none') throw conflict('Add the connection details first.', 'not_set_up');
    await this.db.tx(async (client) => {
      const current = (await client.query(`select version from conversations.channel_settings where channel = $1 for update`, [channel])).rows[0];
      if ((current?.version ?? 0) !== version) throw conflict('Someone changed this connection meanwhile. Reload and try again.', 'version_conflict');
      // A messenger set up only in platform.env gets a row without secrets, which now holds its on/off state.
      await client.query(
        `insert into conversations.channel_settings (channel, enabled, updated_by) values ($1, $2, $3)
         on conflict (channel) do update set enabled = $2, updated_by = $3, version = conversations.channel_settings.version + 1, updated_at = now()`,
        [channel, enabled, actor.personId],
      );
      await this.audit.write(client, actor, meta, { action: enabled ? 'support.channel.switched_on' : 'support.channel.switched_off', subjectType: 'conversations.channel', subjectId: channel, detail: { channel } });
    });
    this.forget();
    return this.view(actor);
  }

  async remove(actor: Actor, meta: RequestMeta, channel: Channel) {
    this.allow(actor);
    await this.db.tx(async (client) => {
      const gone = await client.query(`delete from conversations.channel_settings where channel = $1`, [channel]);
      if (!gone.rowCount) throw notFound('Connection');
      await this.audit.write(client, actor, meta, { action: 'support.channel.deleted', subjectType: 'conversations.channel', subjectId: channel, detail: { channel } });
    });
    this.forget();
    return this.view(actor);
  }

  /** Asks the provider whether the stored keys still work and where its webhook points. */
  async test(actor: Actor, channel: Channel) {
    this.allow(actor);
    const live = await this.current();
    if (live[channel].source === 'none') throw conflict('Add the connection details first.', 'not_set_up');
    let result: { ok: boolean; message: string };
    if (channel === 'telegram') {
      const config = await this.telegramConfig();
      const me = await this.telegramCall(config.botToken, 'getMe', {});
      const info = me.ok ? await this.telegramCall(config.botToken, 'getWebhookInfo', {}) : null;
      result = !me.ok ? { ok: false, message: `Telegram refused the token: ${me.message}` }
        : !info?.result?.url ? { ok: false, message: `Token works (@${me.result?.username}), but no webhook is set. Press Connect webhook.` }
        : info.result.last_error_message ? { ok: false, message: `Webhook ${info.result.url} reports: ${String(info.result.last_error_message).slice(0, 200)}` }
        : { ok: true, message: `Working: @${me.result?.username}, webhook ${info.result.url}${info.result.pending_update_count ? `, ${info.result.pending_update_count} waiting` : ''}` };
    } else {
      result = await this.whatsappCheck(await this.whatsappConfig());
    }
    await this.db.pool.query(
      `insert into conversations.channel_settings (channel, enabled, checked_at, check_ok, check_message) values ($1, $4, now(), $2, $3)
       on conflict (channel) do update set checked_at = now(), check_ok = $2, check_message = $3`,
      [channel, result.ok, result.message, live[channel].enabled],
    );
    this.forget();
    return result;
  }

  /** Points the messenger at this server: Telegram setWebhook; WhatsApp app subscription and business-account subscription. */
  async connectWebhook(actor: Actor, meta: RequestMeta, channel: Channel, baseUrl: string) {
    this.allow(actor);
    if (!/^https:\/\/[a-z0-9.-]+(:\d{2,5})?$/i.test(baseUrl)) throw badRequest('Open the console on its https:// address to connect the webhook: WhatsApp and Telegram only call HTTPS addresses.', [{ field: 'baseUrl', message: 'must be https://host' }]);
    const url = `${baseUrl.toLowerCase()}${WEBHOOK_PATH}/${channel}`;
    const live = await this.current();
    if (live[channel].source === 'none') throw conflict('Add the connection details first.', 'not_set_up');
    const steps: string[] = [];
    if (channel === 'telegram') {
      const config = await this.telegramConfig();
      const done = await this.telegramCall(config.botToken, 'setWebhook', { url, secret_token: config.webhookSecret, allowed_updates: ['message', 'callback_query'], max_connections: 20 });
      if (!done.ok) throw badRequest(`Telegram refused the webhook: ${done.message}`);
      steps.push(`Telegram now sends messages to ${url}.`);
    } else {
      const config = await this.whatsappConfig();
      const row = (await this.rows()).get('whatsapp');
      const appId = row?.settings.appId;
      const wabaId = row?.settings.wabaId;
      if (!appId && !wabaId) throw badRequest('Add the App ID and the WhatsApp Business Account ID so the console can connect the webhook, or paste the callback URL and verify token shown here into Meta yourself.');
      if (appId) {
        const done = await this.graph(config.graphVersion, `${appId}/subscriptions`, 'POST', `${appId}|${config.appSecret}`,
          { object: 'whatsapp_business_account', callback_url: url, verify_token: config.verifyToken, fields: 'messages' });
        if (!done.ok) throw badRequest(`Meta refused the webhook: ${done.message}`);
        steps.push(`Meta app ${appId} now sends WhatsApp messages to ${url}.`);
      }
      if (wabaId) {
        const done = await this.graph(config.graphVersion, `${wabaId}/subscribed_apps`, 'POST', config.accessToken, {});
        if (!done.ok) throw badRequest(`Meta refused to subscribe the app to the business account: ${done.message}`);
        steps.push(`Business account ${wabaId} is subscribed to the app.`);
      }
    }
    await this.db.tx(async (client) => {
      await client.query(
        `insert into conversations.channel_settings (channel, enabled, webhook_url, webhook_connected_at, updated_by) values ($1, $4, $2, now(), $3)
         on conflict (channel) do update set webhook_url = $2, webhook_connected_at = now(), updated_by = $3, updated_at = now()`,
        [channel, url, actor.personId, live[channel].enabled],
      );
      await this.audit.write(client, actor, meta, { action: 'support.channel.webhook_connected', subjectType: 'conversations.channel', subjectId: channel, detail: { channel, url } });
    });
    this.forget();
    return { connected: true, url, steps };
  }

  // ── provider calls ──────────────────────────────────────────────────────────────────────────────────────────────
  private async telegramConfig(): Promise<TelegramConfig> {
    const row = (await this.rows()).get('telegram');
    const config = row?.secrets ? this.telegramFrom(row) : this.env.telegram;
    if (!config) throw conflict('Add the connection details first.', 'not_set_up');
    return config;
  }

  private async whatsappConfig(): Promise<WhatsAppConfig> {
    const row = (await this.rows()).get('whatsapp');
    const config = row?.secrets ? this.whatsappFrom(row) : this.env.whatsapp;
    if (!config) throw conflict('Add the connection details first.', 'not_set_up');
    return config;
  }

  private async whatsappCheck(config: { accessToken: string; phoneNumberId: string; graphVersion: string }) {
    const done = await this.graph(config.graphVersion, `${config.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`, 'GET', config.accessToken, null);
    if (!done.ok) return { ok: false, message: done.message };
    const r = done.result ?? {};
    return { ok: true, message: `Working: ${r.verified_name ?? 'number'} ${r.display_phone_number ?? ''}${r.quality_rating ? ` (quality ${r.quality_rating})` : ''}`.trim() };
  }

  private async telegramCall(token: string, method: string, body: Record<string, unknown>): Promise<{ ok: boolean; message: string; result?: any }> {
    if (this.memory) {
      providerCalls.push({ channel: 'telegram', method, url: `https://api.telegram.org/bot<token>/${method}`, body });
      if (token.startsWith('000000:')) return { ok: false, message: 'Unauthorized' };
      if (method === 'getMe') return { ok: true, message: 'ok', result: { username: 'getitall_console_bot' } };
      if (method === 'getWebhookInfo') return { ok: true, message: 'ok', result: { url: '' } };
      return { ok: true, message: 'ok', result: true };
    }
    try {
      const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
      });
      const answer: any = await response.json().catch(() => ({}));
      return answer?.ok ? { ok: true, message: 'ok', result: answer.result } : { ok: false, message: String(answer?.description ?? `HTTP ${response.status}`).slice(0, 200) };
    } catch (error) {
      return { ok: false, message: `could not reach Telegram (${(error as Error).message.slice(0, 120)})` };
    }
  }

  private async graph(version: string, path: string, method: 'GET' | 'POST', token: string, body: Record<string, unknown> | null): Promise<{ ok: boolean; message: string; result?: any }> {
    if (this.memory) {
      providerCalls.push({ channel: 'whatsapp', method, url: `https://graph.facebook.com/${version}/${path}`, body });
      if (token.startsWith('bad')) return { ok: false, message: 'Invalid OAuth access token.' };
      return { ok: true, message: 'ok', result: method === 'GET' ? { display_phone_number: '+91 80000 00000', verified_name: 'GETITALL Test', quality_rating: 'GREEN' } : { success: true } };
    }
    try {
      const response = await fetch(`https://graph.facebook.com/${version}/${path}`, {
        method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000),
      });
      const answer: any = await response.json().catch(() => ({}));
      return response.ok ? { ok: true, message: 'ok', result: answer } : { ok: false, message: String(answer?.error?.message ?? `HTTP ${response.status}`).slice(0, 200) };
    } catch (error) {
      return { ok: false, message: `could not reach Meta (${(error as Error).message.slice(0, 120)})` };
    }
  }
}
