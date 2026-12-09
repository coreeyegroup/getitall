/**
 * Unit tests for the support bot's reading and wording, the messenger adapters' signature checks and parsing, and the
 * AI agent's masking (0.29.0). No database, no network.
 * Must never: call a real messenger or AI provider.
 */
import { strict as assert } from 'node:assert';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { TelegramAdapter, WhatsAppAdapter, whatsappSignatureValid } from './channels';
import { deskOpen, nextOpening, orderDetail, orderList, readMessage } from './responder';
import { maskPersonal } from './ai';

const wa = new WhatsAppAdapter({ accessToken: 'token', phoneNumberId: '123456789', appSecret: 'app-secret', verifyToken: 'verify-token-0123456789', graphVersion: 'v26.0' }, true);
const tg = new TelegramAdapter({ botToken: '12345:abcdefghijklmnopqrstuvwxyz0123456789', webhookSecret: 'x'.repeat(40), botUsername: 'getitall_bot' }, true);

test('the bot reads keywords, choices, order numbers and link codes', () => {
  assert.deepEqual(readMessage('STOP'), { kind: 'stop' });
  assert.deepEqual(readMessage('  stop! '), { kind: 'stop' });
  assert.deepEqual(readMessage('START'), { kind: 'start' });
  assert.deepEqual(readMessage('/start'), { kind: 'menu' });
  assert.deepEqual(readMessage('/start link-123456'), { kind: 'link', code: '123456' });
  assert.deepEqual(readMessage('Hi'), { kind: 'menu' });
  assert.deepEqual(readMessage('LINK 654321'), { kind: 'link', code: '654321' });
  assert.deepEqual(readMessage('654321'), { kind: 'link', code: '654321' });
  assert.deepEqual(readMessage('link'), { kind: 'link', code: null });
  assert.deepEqual(readMessage('where is od-100002 please'), { kind: 'order', number: 'OD-100002' });
  assert.deepEqual(readMessage('Where is my parcel'), { kind: 'track' });
  assert.deepEqual(readMessage('I need a refund'), { kind: 'returns' });
  assert.deepEqual(readMessage('I want to file a complaint'), { kind: 'grievance' });
  assert.deepEqual(readMessage('can I talk to a person'), { kind: 'person' });
  assert.deepEqual(readMessage('thanks'), { kind: 'ignore' });
  assert.deepEqual(readMessage('👍'), { kind: 'ignore' });
  assert.deepEqual(readMessage('anything', 'menu.track'), { kind: 'track' });
  assert.deepEqual(readMessage(undefined, 'order.OD-100009'), { kind: 'order', number: 'OD-100009' });
  assert.equal(readMessage('the colour is not what I expected').kind, 'free');
});

test('order facts depend on trust: amounts and tracking only when verified', () => {
  const order = { number: 'OD-100001', status: 'dispatched', placedAt: new Date('2026-12-01T06:00:00Z'), items: 2, totalPaise: 123450, sellerName: 'Annapoorna', courierName: 'Speedy', awb: 'SP-1', trackingUrl: 'https://track.example/1', shipmentStatus: 'in_transit' };
  const linked = orderDetail(order, 'linked').text;
  assert.match(linked, /OD-100001: on its way/);
  assert.doesNotMatch(linked, /1,234|SP-1|Annapoorna|track\.example/);
  const verified = orderDetail(order, 'verified').text;
  assert.match(verified, /₹1,234\.50/);
  assert.match(verified, /AWB SP-1, in transit/);
  assert.equal(orderList([order], 'linked').choices?.[0].id, 'order.OD-100001');
});

test('desk hours are read in India time, also across midnight', () => {
  const at = (hhmmIst: string) => new Date(`2026-12-09T${hhmmIst}:00+05:30`);
  assert.equal(deskOpen(at('10:00'), '09:00', '21:00'), true);
  assert.equal(deskOpen(at('22:00'), '09:00', '21:00'), false);
  assert.equal(deskOpen(at('23:30'), '22:00', '06:00'), true);
  assert.equal(deskOpen(at('12:00'), '00:00', '00:00'), true, 'same open and close = always open');
  assert.equal(nextOpening(at('22:00'), '09:00', '21:00').toISOString(), new Date('2026-12-10T09:00:00+05:30').toISOString());
});

test('WhatsApp: only a correct signature over the exact bytes is accepted', () => {
  const body = '{"entry":[]}';
  const good = `sha256=${createHmac('sha256', 'app-secret').update(body).digest('hex')}`;
  assert.equal(whatsappSignatureValid(body, good, 'app-secret'), true);
  assert.equal(whatsappSignatureValid(body + ' ', good, 'app-secret'), false);
  assert.equal(whatsappSignatureValid(body, good, 'other'), false);
  assert.equal(whatsappSignatureValid(body, undefined, 'app-secret'), false);
  assert.equal(wa.challenge('subscribe', 'verify-token-0123456789', 'abc123'), 'abc123');
  assert.equal(wa.challenge('subscribe', 'wrong', 'abc123'), null);
});

test('WhatsApp: messages keyed on the business-scoped user ID; the phone only when Meta sends it', () => {
  const items = wa.parse(JSON.stringify({ entry: [{ changes: [{ value: {
    contacts: [{ profile: { name: 'Asha' }, wa_id: '919000000001', user_id: 'IN.111' }, { profile: { name: 'Hidden' }, user_id: 'IN.222' }],
    messages: [
      { from: '919000000001', from_user_id: 'IN.111', id: 'wamid.1', type: 'text', text: { body: 'hello' } },
      { from_user_id: 'IN.222', id: 'wamid.2', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'menu.track', title: 'Track my order' } } },
      { from: '919000000003', id: 'wamid.3', type: 'image' },
    ],
    statuses: [{ id: 'wamid.out.1', status: 'read' }, { id: 'wamid.out.2', status: 'failed', errors: [{ title: 'Re-engagement message' }] }],
  } }] }] }));
  assert.deepEqual(items.map((i) => [i.eventId, i.kind, i.externalId ?? null, i.phone ?? null, i.type ?? null]), [
    ['wamid.1', 'message', 'IN.111', '+919000000001', 'text'],
    ['wamid.2', 'message', 'IN.222', null, 'choice'],
    ['wamid.3', 'message', '919000000003', '+919000000003', 'media'],
    ['wamid.out.1:read', 'status', null, null, null],
    ['wamid.out.2:failed', 'status', null, null, null],
  ]);
  assert.equal(items[1].choiceId, 'menu.track');
  assert.equal(items[4].error, 'Re-engagement message');
  assert.deepEqual(wa.payload({ externalId: 'IN.222', phone: null }, { text: 'hi' }), { messaging_product: 'whatsapp', recipient_type: 'individual', recipient: 'IN.222', type: 'text', text: { body: 'hi', preview_url: false } });
  assert.equal((wa.payload({ externalId: 'IN.111', phone: '+919000000001' }, { text: 'hi', choices: [{ id: 'a', title: 'A very long button title indeed' }] }) as any).interactive.action.buttons[0].reply.title.length, 20);
});

test('Telegram: secret header checked; only the sender\'s own contact card gives a phone; groups ignored', () => {
  assert.equal(tg.verify('{}', { 'x-telegram-bot-api-secret-token': 'x'.repeat(40) }), true);
  assert.equal(tg.verify('{}', { 'x-telegram-bot-api-secret-token': 'y'.repeat(40) }), false);
  assert.equal(tg.verify('{}', {}), false);
  const own = tg.parse(JSON.stringify({ update_id: 10, message: { message_id: 1, from: { id: 77, first_name: 'Asha' }, chat: { id: 77, type: 'private' }, contact: { phone_number: '919000000001', user_id: 77 } } }));
  assert.equal(own[0].phone, '+919000000001');
  const forwarded = tg.parse(JSON.stringify({ update_id: 11, message: { message_id: 2, from: { id: 77 }, chat: { id: 77, type: 'private' }, contact: { phone_number: '919000000002', user_id: 99 } } }));
  assert.equal(forwarded[0].phone, null);
  assert.equal(tg.parse(JSON.stringify({ update_id: 12, message: { message_id: 3, from: { id: 77 }, chat: { id: -5, type: 'group' }, text: 'hi' } }))[0].kind, 'other');
  const button = tg.parse(JSON.stringify({ update_id: 13, callback_query: { id: 'cb1', from: { id: 77 }, data: 'menu.returns', message: { chat: { id: 77, type: 'private' } } } }));
  assert.deepEqual([button[0].type, button[0].choiceId, button[0].callbackId], ['choice', 'menu.returns', 'cb1']);
  assert.deepEqual((tg.payload({ externalId: '77', phone: null }, { text: 'x', askPhone: true }) as any).reply_markup.keyboard[0][0].request_contact, true);
});

test('text sent to the AI provider has phone numbers and e-mail addresses masked, order numbers kept', () => {
  assert.equal(maskPersonal('call me on +91 98450 12345 or mail a.b@example.com about OD-100004'), 'call me on [number] or mail [email] about OD-100004');
});
