/**
 * Phase 3 checkout, payments and orders (build 0.27.0): a cart with two sellers becomes two orders under one payment;
 * stock is held while paying; a forged or wrong-amount webhook changes nothing; a signed sandbox payment places the
 * orders once (replays ignored); each seller sees only its own order; an unpaid checkout expires and releases stock,
 * and a late payment places it again if the stock is still there; cash on delivery works only where switched on and
 * can be cancelled before dispatch.
 * Runs the real HTTP API against GETITALL_TEST_DATABASE_URL (skipped without it).
 * Must never: run against a database whose name lacks "test" (resetTestDatabase refuses).
 */
import { strict as assert } from 'node:assert';
import { createHmac } from 'node:crypto';
import { after, before, test } from 'node:test';
import { startCommerce, type Commerce, type Json } from './commerce-fixture';
import { OrdersService } from './orders.service';

const databaseUrl = process.env.GETITALL_TEST_DATABASE_URL;
const skip = !databaseUrl && 'GETITALL_TEST_DATABASE_URL not set';
let c: Commerce;

before(async () => { if (databaseUrl) c = await startCommerce(databaseUrl, 31); });
after(async () => { await c?.close(); });

test('Phase 3 checkout, payments and orders', { skip, timeout: 300_000 }, async () => {
  const { call, ok, owner, asha, ravi, citrus, dishwashVariant, warehouse, distributorStore, places } = c;
  const level = async (locationId: string) => (await ok(call(owner, 'GET', `/inventory/locations/${locationId}`))).levels[0];
  const sandboxKey = createHmac('sha256', Buffer.alloc(32, 31)).update('getitall-sandbox-gateway').digest();
  const signedWebhook = (body: Json) => {
    const raw = JSON.stringify(body);
    return call(null, 'POST', '/payments/webhooks/sandbox', raw, { 'x-sandbox-signature': createHmac('sha256', sandboxKey).update(raw).digest('hex') });
  };

  // ── a cart with two sellers ──
  await ok(call(asha.token, 'PUT', '/cart/lines', { variantId: citrus.id, quantity: 2 }));
  await ok(call(asha.token, 'PUT', '/cart/lines', { variantId: dishwashVariant.id, quantity: 3 }));
  let cart = await ok(call(asha.token, 'PUT', '/cart/place', { pincode: '560102' }));
  assert.deepEqual(cart.sellers.map((s: Json) => [s.sellerName, s.totalGrossPaise]), [['GETITALL', 180000], ['Annapoorna', 60000]]);
  const order = { address: '12 Main Road, HSR Layout, Bengaluru', contactPhone: '9310000101', idempotencyKey: 'asha-checkout-0001', cartVersion: cart.version };
  assert.equal((await call(asha.token, 'POST', '/checkout', { ...order, paymentMethod: 'cod' })).body.code, 'cod_not_offered');
  assert.equal((await call(asha.token, 'POST', '/checkout', { ...order, paymentMethod: 'online', cartVersion: cart.version - 1 })).body.code, 'cart_changed');

  const checkout = await ok(call(asha.token, 'POST', '/checkout', { ...order, paymentMethod: 'online' }), 201);
  assert.deepEqual([checkout.number, checkout.status, checkout.totalGrossPaise, checkout.orders.length], ['CO-100001', 'awaiting_payment', 240000, 2]);
  assert.deepEqual(checkout.orders.map((o: Json) => [o.sellerName, o.status, o.totalGrossPaise]), [['GETITALL', 'awaiting_payment', 180000], ['Annapoorna', 'awaiting_payment', 60000]]);
  assert.deepEqual([checkout.paymentClient.gateway, checkout.payment.status, checkout.payment.amountPaise], ['sandbox', 'created', 240000]);
  assert.equal(checkout.contactPhone, '+919310000101');
  assert.deepEqual([(await level(warehouse.id)).reserved, (await level(distributorStore.id)).reserved], [2, 3], 'stock held while paying');
  assert.equal((await ok(call(asha.token, 'POST', '/checkout', { ...order, paymentMethod: 'online' }), 201)).id, checkout.id, 'same key, same checkout');

  // ── a forged webhook and a wrong amount change nothing ──
  const gatewayOrderId = checkout.paymentClient.orderId;
  const forged = await call(null, 'POST', '/payments/webhooks/sandbox', JSON.stringify({ id: 'evt-forged', event: 'payment.captured', orderId: gatewayOrderId, amountPaise: 240000 }), { 'x-sandbox-signature': 'deadbeef' });
  assert.deepEqual([forged.status, forged.body.code], [401, 'bad_signature']);
  assert.equal((await ok(signedWebhook({ id: 'evt-cheap', event: 'payment.captured', orderId: gatewayOrderId, paymentId: 'pay-1', amountPaise: 100 }))).outcome, 'amount mismatch: expected 240000, got 100');
  assert.equal((await ok(call(asha.token, 'GET', `/checkout/${checkout.id}`))).status, 'awaiting_payment');

  // ── a signed payment places both orders once ──
  const paid = await ok(signedWebhook({ id: 'evt-paid', event: 'payment.captured', orderId: gatewayOrderId, paymentId: 'sbx_pay_1', amountPaise: 240000 }));
  assert.equal(paid.outcome, 'captured');
  assert.equal((await ok(signedWebhook({ id: 'evt-paid', event: 'payment.captured', orderId: gatewayOrderId, paymentId: 'sbx_pay_1', amountPaise: 240000 }))).duplicate, true);
  const placed = await ok(call(asha.token, 'GET', `/checkout/${checkout.id}`));
  assert.deepEqual([placed.status, placed.orders.map((o: Json) => o.status)], ['paid', ['placed', 'placed']]);
  assert.equal((await ok(call(asha.token, 'GET', '/cart'))).lines.length, 0, 'ordered lines leave the cart');
  const ledger = await ok(call(owner, 'GET', `/payments/ledger?checkoutId=${checkout.id}`));
  assert.deepEqual(ledger.data.map((e: Json) => [e.kind, e.amountPaise]), [['captured', 240000]]);
  assert.equal((await call(asha.token, 'GET', '/payments/ledger')).status, 403);
  await assert.rejects(c.pool.query(`delete from payments.entries`), /append-only/);

  // Each seller sees only its own order; the buyer sees both.
  const sellerView = await ok(call(ravi.token, 'GET', `/orders?sellerId=${c.distributor.id}`));
  assert.deepEqual(sellerView.data.map((o: Json) => o.sellerName), ['Annapoorna']);
  const getitallOrder = placed.orders.find((o: Json) => o.sellerName === 'GETITALL');
  assert.equal((await call(ravi.token, 'GET', `/orders/${getitallOrder.id}`)).status, 404);
  assert.equal((await call(ravi.token, 'GET', '/orders')).status, 403);
  const detail = await ok(call(asha.token, 'GET', `/orders/${getitallOrder.id}`));
  assert.deepEqual(detail.lines.map((l: Json) => [l.itemName, l.quantity, l.unitGrossPaise, l.hsnSac, l.gstRateBp, l.returnDays]), [['Floor cleaner 5 l', 2, 90000, '3402', 1800, 7]]);
  assert.deepEqual(detail.events.map((e: Json) => e.status), ['awaiting_payment', 'placed']);
  assert.equal((await ok(call(asha.token, 'GET', '/orders/mine'))).data.length, 2);
  assert.equal((await call(asha.token, 'POST', `/orders/${getitallOrder.id}/cancel`, { reason: 'Changed my mind' })).body.code, 'refund_needed');

  // ── an unpaid checkout expires and releases the stock; a late payment holds it again ──
  await ok(call(asha.token, 'PUT', '/cart/lines', { variantId: citrus.id, quantity: 8 }));
  const second = await ok(call(asha.token, 'POST', '/checkout', { ...order, idempotencyKey: 'asha-checkout-0002', paymentMethod: 'online', cartVersion: undefined }), 201);
  assert.equal((await level(warehouse.id)).reserved, 10);
  await c.pool.query(`update orders.checkouts set expires_at = now() - interval '1 minute' where id = $1`, [second.id]);
  assert.equal(await c.app.get(OrdersService).expireDue(), 1);
  const expired = await ok(call(asha.token, 'GET', `/checkout/${second.id}`));
  assert.deepEqual([expired.status, expired.orders[0].status, expired.payment.status], ['expired', 'cancelled', 'expired']);
  assert.equal((await level(warehouse.id)).reserved, 2, 'released');
  const late = await ok(call(asha.token, 'POST', `/checkout/${second.id}/sandbox-pay`, { outcome: 'success' }));
  assert.deepEqual([late.outcome, late.status, late.orders[0].status], ['captured', 'paid', 'placed']);
  assert.match(late.orders[0].statusReason, /Paid after the checkout had expired; stock held again/);
  assert.equal((await level(warehouse.id)).reserved, 10);

  // ── cash on delivery where switched on, cancelled before dispatch ──
  await c.setting('payments.cod_enabled', places.blr.id, true);
  await ok(call(asha.token, 'PUT', '/cart/lines', { variantId: dishwashVariant.id, quantity: 2 }));
  const cod = await ok(call(asha.token, 'POST', '/checkout', { ...order, idempotencyKey: 'asha-checkout-0003', paymentMethod: 'cod', cartVersion: undefined }), 201);
  assert.deepEqual([cod.status, cod.orders[0].status, cod.payment.status, cod.paymentClient], ['placed', 'placed', 'cod_pending', null]);
  assert.equal((await level(distributorStore.id)).reserved, 5);
  assert.equal((await call(ravi.token, 'POST', `/orders/${cod.orders[0].id}/cancel`, { reason: 'No' })).status, 403, 'a seller rejects instead');
  await ok(call(asha.token, 'POST', `/orders/${cod.orders[0].id}/cancel`, { reason: 'Ordered by mistake' }));
  assert.equal((await level(distributorStore.id)).reserved, 3);
  assert.equal((await ok(call(asha.token, 'GET', `/checkout/${cod.id}`))).status, 'cancelled');
  await c.setting('payments.cod_max_paise', places.blr.id, 10000);
  await ok(call(asha.token, 'PUT', '/cart/lines', { variantId: dishwashVariant.id, quantity: 1 }));
  assert.equal((await call(asha.token, 'POST', '/checkout', { ...order, idempotencyKey: 'asha-checkout-0004', paymentMethod: 'cod', cartVersion: undefined })).body.code, 'cod_limit');

  // Ordering closed in Mysuru: no checkout there.
  await ok(call(asha.token, 'PUT', '/cart/place', { pincode: '570002' }));
  assert.equal((await call(asha.token, 'POST', '/checkout', { ...order, idempotencyKey: 'asha-checkout-0005', paymentMethod: 'online', cartVersion: undefined })).status, 409);
});
