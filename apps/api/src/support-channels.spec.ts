/**
 * Support channels managed in the console and the sole-administrator approval rule (0.30.0), through the real HTTP
 * API with the messengers replaced by the memory transport: add, change, switch on and off, test, connect the webhook
 * and delete WhatsApp and Telegram connections with their keys kept encrypted and shown masked; a messenger connected
 * here receives and answers messages; a maker may decide their own request (or verify a partner part they entered)
 * only while nobody else can, with a reason, audited as decided alone, and the second-person rule returns as soon as another administrator exists.
 * Runs against GETITALL_TEST_DATABASE_URL (skipped without it).
 * Must never: reach a real messenger, or run against a database whose name lacks "test".
 */
import { strict as assert } from 'node:assert';
import { after, before, test } from 'node:test';
import { startCommerce, type Commerce, type Json } from './orders/commerce-fixture';
import { JobsService } from './core/jobs.service';
import { channelOutbox } from './conversations/channels';
import { providerCalls } from './conversations/channel-config.service';
import { withGstinCheckDigit } from './pricing/rules';

const databaseUrl = process.env.GETITALL_TEST_DATABASE_URL;
const skip = !databaseUrl && 'GETITALL_TEST_DATABASE_URL not set';
const BOT_TOKEN = `7654321:${'B'.repeat(35)}`;
let c: Commerce;

before(async () => { if (databaseUrl) c = await startCommerce(databaseUrl, 36); });
after(async () => { await c?.close(); });

test('support channels are added, tested, connected, switched and deleted in the console', { skip, timeout: 300_000 }, async () => {
  const { call, ok, owner, asha, pool } = c;
  let view = await ok(call(owner, 'GET', '/support-channels'));
  assert.equal(view.telegram.source, 'none');
  assert.equal(view.whatsapp.source, 'none');
  assert.equal((await call(asha.token, 'GET', '/support-channels')).status, 403, 'customers cannot see connections');
  assert.equal((await call(owner, 'POST', '/support-channels/telegram/switch', { enabled: true, version: 0 })).body.code, 'not_set_up');

  // ── Telegram: token checked with Telegram, kept encrypted, shown masked ──
  assert.equal((await call(owner, 'PUT', '/support-channels/telegram', { version: 0, botToken: 'not-a-token' })).status, 400);
  assert.equal((await call(owner, 'PUT', '/support-channels/telegram', { version: 0, botToken: `000000:${'x'.repeat(35)}` })).status, 400, 'a token Telegram refuses is not saved');
  view = await ok(call(owner, 'PUT', '/support-channels/telegram', { version: 0, botToken: BOT_TOKEN }));
  assert.equal(view.telegram.source, 'console');
  assert.equal(view.telegram.settings.botUsername, 'getitall_console_bot');
  assert.equal(view.telegram.secretHints.botToken, '…BBBB');
  assert.equal(view.telegram.enabled, false, 'a new connection starts switched off');
  assert.doesNotMatch(JSON.stringify(view), new RegExp(BOT_TOKEN), 'the token never comes back');
  const stored = (await pool.query(`select secrets from conversations.channel_settings where channel = 'telegram'`)).rows[0].secrets as string;
  assert.ok(stored.startsWith('v1.') && !stored.includes(BOT_TOKEN), 'stored encrypted');
  assert.equal((await call(owner, 'PUT', '/support-channels/telegram', { version: 0, botToken: BOT_TOKEN })).body.code, 'version_conflict');

  // Connect the webhook: only to https, with the stored secret.
  assert.equal((await call(owner, 'POST', '/support-channels/telegram/connect-webhook', { baseUrl: 'http://console.example.in' })).status, 400);
  const connected = await ok(call(owner, 'POST', '/support-channels/telegram/connect-webhook', { baseUrl: 'https://console.example.in' }));
  assert.equal(connected.url, 'https://console.example.in/api/v1/conversations/webhooks/telegram');
  const setWebhook = providerCalls.findLast((p) => p.method === 'setWebhook')!;
  assert.equal(setWebhook.body!.url, connected.url);
  const secret = String(setWebhook.body!.secret_token);
  assert.match(secret, /^[0-9a-f]{64}$/);
  assert.ok((await ok(call(owner, 'POST', '/support-channels/telegram/test'))).message.length > 0);

  // Switched off: messages are stored but not answered. Switched on: the bot answers.
  const update = (id: number, text: string) => call(null, 'POST', '/conversations/webhooks/telegram', JSON.stringify({ update_id: id, message: { message_id: id, from: { id: 9001, first_name: 'Tara' }, chat: { id: 9001, type: 'private' }, text } }), { 'x-telegram-bot-api-secret-token': secret });
  assert.equal((await call(null, 'POST', '/conversations/webhooks/telegram', '{"update_id":1}', { 'x-telegram-bot-api-secret-token': 'w'.repeat(64) })).status, 403);
  view = await ok(call(owner, 'GET', '/support-channels'));
  view = await ok(call(owner, 'POST', '/support-channels/telegram/switch', { enabled: true, version: view.telegram.version }));
  assert.equal(view.telegram.enabled, true);
  const before = channelOutbox.length;
  await ok(update(501, 'hi'));
  await c.app.get(JobsService).drain();
  assert.match(channelOutbox.slice(before)[0].message.text, /GETITALL/);
  assert.equal((await ok(call(owner, 'GET', '/conversations/status'))).telegram.enabled, true);

  // Change without retyping the token keeps it.
  view = await ok(call(owner, 'PUT', '/support-channels/telegram', { version: view.telegram.version, botToken: '' }));
  assert.equal(view.telegram.secretHints.botToken, '…BBBB');
  assert.equal(view.telegram.enabled, true, 'saving does not switch it off');

  // ── WhatsApp: details checked with Meta; verify token made here; webhook connected through the app ──
  const missing = await call(owner, 'PUT', '/support-channels/whatsapp', { version: 0, accessToken: 'EAAG-test' });
  assert.equal(missing.status, 400);
  assert.ok(missing.body.errors.some((e: Json) => e.field === 'phoneNumberId'));
  assert.equal((await call(owner, 'PUT', '/support-channels/whatsapp', { version: 0, accessToken: 'bad-token-0000', appSecret: 'app-secret-0000', phoneNumberId: '1098765432' })).status, 400);
  view = await ok(call(owner, 'PUT', '/support-channels/whatsapp', { version: 0, accessToken: 'EAAG-test-token-1234', appSecret: 'app-secret-5678', phoneNumberId: '1098765432' }));
  assert.equal(view.whatsapp.secretHints.accessToken, '…1234');
  assert.match(view.whatsapp.verifyToken, /^[0-9a-f]{48}$/);
  const handshake = await fetch(`${c.base}/api/v1/conversations/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${view.whatsapp.verifyToken}&hub.challenge=4242`);
  assert.equal(await handshake.text(), '4242');
  assert.equal((await call(owner, 'POST', '/support-channels/whatsapp/connect-webhook', { baseUrl: 'https://console.example.in' })).status, 400, 'needs the app or business account ID');
  view = await ok(call(owner, 'PUT', '/support-channels/whatsapp', { version: view.whatsapp.version, appId: '555000111', wabaId: '777000222' }));
  const wa = await ok(call(owner, 'POST', '/support-channels/whatsapp/connect-webhook', { baseUrl: 'https://console.example.in' }));
  assert.equal(wa.steps.length, 2);
  const subscription = providerCalls.find((p) => p.url.endsWith('555000111/subscriptions'))!;
  assert.equal(subscription.body!.callback_url, 'https://console.example.in/api/v1/conversations/webhooks/whatsapp');
  assert.equal(subscription.body!.verify_token, view.whatsapp.verifyToken);
  assert.ok(providerCalls.some((p) => p.url.endsWith('777000222/subscribed_apps')));

  // ── delete: the connection and its keys are gone; the webhook refuses ──
  view = await ok(call(owner, 'DELETE', '/support-channels/telegram'));
  assert.equal(view.telegram.source, 'none');
  assert.equal((await update(502, 'hi')).status, 404);
  const actions = (await pool.query(`select action from audit.entries where subject_type = 'conversations.channel' order by at`)).rows.map((r) => r.action);
  for (const a of ['support.channel.added', 'support.channel.webhook_connected', 'support.channel.switched_on', 'support.channel.changed', 'support.channel.deleted']) assert.ok(actions.includes(a), a);
});

test('a sole administrator may decide their own request, with a reason, until a second one exists', { skip, timeout: 300_000 }, async () => {
  const { call, ok, owner, checker, pool } = c;
  const request = await ok(call(owner, 'POST', '/settings/changes', { key: 'support.ai_enabled', scopeNodeId: null, value: true }), 201);
  assert.ok(request.approvalId);
  // Another administrator exists: the old rule holds.
  assert.equal((await ok(call(owner, 'GET', `/approvals/${request.approvalId}`))).canDecideAlone, false);
  assert.equal((await call(owner, 'POST', `/approvals/${request.approvalId}/approve`, { alone: true, reason: 'Only me' })).body.code, 'maker_cannot_check');

  // The second administrator leaves: nobody else can decide.
  const second = (await pool.query(`select id from identity.persons where name = 'Second Admin'`)).rows[0].id as string;
  const person = await ok(call(owner, 'GET', `/identity/people/${second}`));
  await ok(call(owner, 'PATCH', `/identity/people/${second}`, { version: person.version, status: 'disabled' }));
  assert.equal((await ok(call(owner, 'GET', `/approvals/${request.approvalId}`))).canDecideAlone, true);
  assert.equal((await call(owner, 'POST', `/approvals/${request.approvalId}/approve`, {})).body.code, 'maker_cannot_check', 'deciding alone must be asked for');
  assert.equal((await call(owner, 'POST', `/approvals/${request.approvalId}/approve`, { alone: true })).status, 400, 'a reason is required');
  const decided = await ok(call(owner, 'POST', `/approvals/${request.approvalId}/approve`, { alone: true, reason: 'Sole administrator during setup' }));
  assert.equal(decided.decidedAlone, true);
  const audit = (await pool.query(`select detail from audit.entries where action = 'approvals.request.decided_alone' and subject_id = $1`, [request.approvalId])).rows;
  assert.equal(audit.length, 1);
  assert.equal(audit[0].detail.reason, 'Sole administrator during setup');

  // The same rule for checking a partner's file: the person who entered it may verify it only while alone.
  const gstin = await ok(call(owner, 'POST', `/partners/${c.distributor.id}/tax-ids`, { kind: 'gstin', value: withGstinCheckDigit('27AAAFA1234B1Z') }), 201);
  assert.equal((await call(owner, 'POST', `/partners/parts/tax_id/${gstin.id}/decide`, { decision: 'verified', reason: 'Matched' })).body.code, 'maker_cannot_check');
  await ok(call(owner, 'POST', `/partners/parts/tax_id/${gstin.id}/decide`, { decision: 'verified', reason: 'Matched certificate', alone: true }));

  // The second administrator is back: the rule returns.
  const again = await ok(call(owner, 'POST', '/settings/changes', { key: 'support.ai_enabled', scopeNodeId: null, value: false }), 201);
  const back = await ok(call(owner, 'GET', `/identity/people/${second}`));
  await ok(call(owner, 'PATCH', `/identity/people/${second}`, { version: back.version, status: 'active' }));
  assert.equal((await ok(call(owner, 'GET', `/approvals/${again.approvalId}`))).canDecideAlone, false);
  assert.equal((await call(owner, 'POST', `/approvals/${again.approvalId}/approve`, { alone: true, reason: 'Only me' })).body.code, 'maker_cannot_check');
  void checker;
});
