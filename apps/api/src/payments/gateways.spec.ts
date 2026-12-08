/**
 * Unit tests of the payment gateway adapters: signatures over the raw body (Razorpay hex HMAC with the webhook
 * secret; Cashfree base64 HMAC over timestamp + body with the client secret), event parsing into paise, and rupee
 * conversion done digit by digit; refund events (0.28.0).
 * Must never: call a real gateway (no network here).
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { loadEnv } from '@getitall/env';
import { CashfreeGateway, gatewaysFrom, hmacBase64, hmacHex, paiseToRupees, RazorpayGateway, rupeesToPaise } from './gateways';

test('rupees and paise convert exactly', () => {
  assert.equal(paiseToRupees(240000), '2400.00');
  assert.equal(paiseToRupees(5), '0.05');
  assert.deepEqual([rupeesToPaise(2400), rupeesToPaise('2400.5'), rupeesToPaise(0.1), rupeesToPaise('12.345'), rupeesToPaise('-1')], [240000, 240050, 10, null, null]);
});

test('Razorpay webhooks: signature over the raw body, events in paise', () => {
  const gateway = new RazorpayGateway({ keyId: 'rzp_test_abc', keySecret: 'secret', webhookSecret: 'whsec' });
  const raw = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1', amount: 240000, status: 'captured' } } } });
  assert.equal(gateway.verify(raw, { 'x-razorpay-signature': hmacHex('whsec', raw) }), true);
  assert.equal(gateway.verify(raw, { 'x-razorpay-signature': hmacHex('other', raw) }), false);
  assert.equal(gateway.verify(raw + ' ', { 'x-razorpay-signature': hmacHex('whsec', raw) }), false, 'any change to the body breaks it');
  assert.equal(gateway.verify(raw, {}), false);
  assert.deepEqual(gateway.parse(raw, { 'x-razorpay-event-id': 'evt_1' }), { eventId: 'evt_1', kind: 'captured', gatewayOrderId: 'order_1', gatewayPaymentId: 'pay_1', amountPaise: 240000, reason: undefined, gatewayRefundId: null, refundReference: null });
  const refund = JSON.stringify({ event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_1', payment_id: 'pay_1', amount: 20000, receipt: 'RF-100001' } }, payment: { entity: { id: 'pay_1', order_id: 'order_1', amount: 240000 } } } });
  const parsed = gateway.parse(refund, { 'x-razorpay-event-id': 'evt_2' });
  assert.deepEqual([parsed.kind, parsed.gatewayOrderId, parsed.amountPaise, parsed.gatewayRefundId, parsed.refundReference], ['refunded', 'order_1', 20000, 'rfnd_1', 'RF-100001'], 'a refund event carries the refund amount, not the payment amount');
  assert.equal(gateway.parse(JSON.stringify({ event: 'refund.failed', payload: { refund: { entity: { id: 'rfnd_2' } } } }), {}).kind, 'refund_failed');
});

test('Cashfree webhooks: signature over timestamp and body, rupees to paise', () => {
  const gateway = new CashfreeGateway({ appId: 'app', secretKey: 'cfsecret', environment: 'sandbox' });
  const raw = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: 'CO-100001', order_amount: 2400 }, payment: { cf_payment_id: 998877, payment_status: 'SUCCESS', payment_amount: 2400.5 } } });
  const ts = '1733650000';
  assert.equal(gateway.verify(raw, { 'x-webhook-timestamp': ts, 'x-webhook-signature': hmacBase64('cfsecret', ts + raw) }), true);
  assert.equal(gateway.verify(raw, { 'x-webhook-timestamp': '1733650001', 'x-webhook-signature': hmacBase64('cfsecret', ts + raw) }), false, 'the timestamp is signed too');
  const event = gateway.parse(raw, {});
  assert.deepEqual([event.kind, event.gatewayOrderId, event.gatewayPaymentId, event.amountPaise], ['captured', 'CO-100001', '998877', 240050]);
  const refund = gateway.parse(JSON.stringify({ type: 'REFUND_STATUS_WEBHOOK', data: { refund: { cf_refund_id: 5544, refund_id: 'RF-100002', order_id: 'CO-100001', refund_amount: 200, refund_status: 'SUCCESS' } } }), {});
  assert.deepEqual([refund.kind, refund.gatewayOrderId, refund.amountPaise, refund.gatewayRefundId, refund.refundReference], ['refunded', 'CO-100001', 20000, '5544', 'RF-100002']);
  assert.equal(gateway.parse(JSON.stringify({ type: 'REFUND_STATUS_WEBHOOK', data: { refund: { refund_status: 'CANCELLED' } } }), {}).kind, 'refund_failed');
});

test('gateways exist only with their keys; the sandbox never in production', () => {
  const key = Buffer.alloc(32, 1).toString('base64');
  assert.deepEqual([...gatewaysFrom(loadEnv({ GETITALL_ENV: 'test', GETITALL_SECRET_KEY: key, MESSAGING_PROVIDER: 'memory' })).keys()], ['sandbox']);
  const prod = loadEnv({ GETITALL_ENV: 'production', GETITALL_SECRET_KEY: key, DATABASE_URL: 'postgres://x/y', RAZORPAY_KEY_ID: 'rzp_live_X1', RAZORPAY_KEY_SECRET: 's', RAZORPAY_WEBHOOK_SECRET: 'w', CASHFREE_APP_ID: 'a', CASHFREE_SECRET_KEY: 'b', CASHFREE_ENV: 'production' });
  assert.deepEqual([...gatewaysFrom(prod).keys()], ['razorpay', 'cashfree']);
  assert.throws(() => loadEnv({ RAZORPAY_KEY_ID: 'rzp_test_1' }), /must be set together/);
});
