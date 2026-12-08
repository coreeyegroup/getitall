/**
 * Phase 3 exit test (build 0.28.0): an order goes from search to delivered to returned to refunded with correct
 * stock, invoice and credit note, through the real HTTP API. Also: each seller acts only on its own orders; GST is
 * split CGST and SGST inside a state and IGST across states; invoice numbers run without gaps per seller and year and
 * documents can never be edited; a rejected or cancelled paid order is refunded automatically; a return refund above
 * the limit waits for a second person; cash on delivery is recorded when delivered and refunded by bank transfer; a
 * shipment that comes back undelivered restocks, issues a credit note and refunds.
 * Runs against GETITALL_TEST_DATABASE_URL (skipped without it).
 * Must never: run against a database whose name lacks "test" (resetTestDatabase refuses).
 */
import { strict as assert } from 'node:assert';
import { after, before, test } from 'node:test';
import { startCommerce, type Commerce, type Json } from './orders/commerce-fixture';
import { financialYear, splitTax } from './invoicing/invoicing.service';
import { PaymentsService } from './payments/payments.service';
import { withGstinCheckDigit } from './pricing/rules';

const databaseUrl = process.env.GETITALL_TEST_DATABASE_URL;
const skip = !databaseUrl && 'GETITALL_TEST_DATABASE_URL not set';
let c: Commerce;

before(async () => { if (databaseUrl) c = await startCommerce(databaseUrl, 33); });
after(async () => { await c?.close(); });

test('GST arithmetic and the financial year', () => {
  assert.deepEqual(splitTax(118001, 100000, 'intra_state'), { taxable: 100000, cgst: 9000, sgst: 9001, igst: 0, total: 118001 });
  assert.deepEqual(splitTax(118000, 100000, 'inter_state'), { taxable: 100000, cgst: 0, sgst: 0, igst: 18000, total: 118000 });
  assert.deepEqual(financialYear(new Date('2026-12-08T10:00:00Z')), { label: '2026-27', short: '26' });
  assert.deepEqual(financialYear(new Date('2027-03-31T18:30:00Z')), { label: '2027-28', short: '27' }, 'midnight of 1 April in India');
  assert.deepEqual(financialYear(new Date('2027-03-31T18:29:00Z')), { label: '2026-27', short: '26' }, 'still 31 March in India');
});

test('Phase 3 exit: search to delivered to returned to refunded', { skip, timeout: 300_000 }, async () => {
  const { call, ok, owner, checker, asha, ravi, citrus, dishwashVariant, warehouse, distributorStore, places, distributor } = c;
  const level = async (locationId: string) => (await ok(call(owner, 'GET', `/inventory/locations/${locationId}`))).levels[0];
  const fy = financialYear(new Date()).short;
  const order = { address: '12 Main Road, HSR Layout, Bengaluru', contactPhone: '9330000101' };
  let key = 0;
  const buy = async (lines: Array<[string, number]>, paymentMethod: 'online' | 'cod' = 'online') => {
    for (const [variantId, quantity] of lines) await ok(call(asha.token, 'PUT', '/cart/lines', { variantId, quantity }));
    await ok(call(asha.token, 'PUT', '/cart/place', { pincode: '560102' }));
    const checkout = await ok(call(asha.token, 'POST', '/checkout', { ...order, paymentMethod, idempotencyKey: `phase3-exit-${++key}` }), 201);
    if (paymentMethod === 'online') assert.equal((await ok(call(asha.token, 'POST', `/checkout/${checkout.id}/sandbox-pay`, { outcome: 'success' }))).status, 'paid');
    return ok(call(asha.token, 'GET', `/checkout/${checkout.id}`));
  };
  const ledger = async (checkoutId: string) => (await ok(call(owner, 'GET', `/payments/ledger?checkoutId=${checkoutId}`))).data.map((e: Json) => [e.kind, e.amountPaise]).reverse();
  const getitallGstin = withGstinCheckDigit('29AABCG1234Q1Z');
  await c.setting('invoices.getitall_gstin', places.ka.id, getitallGstin);

  // ── search, cart, checkout, pay ──
  const found = await ok(call(null, 'GET', '/shop/search?q=dish&pincode=560102'));
  assert.deepEqual(found.data.map((r: Json) => [r.name, r.sellerName]), [['Dish wash 1 l', 'Annapoorna']]);
  const paid = await buy([[citrus.id, 2], [dishwashVariant.id, 3]]);
  const own = paid.orders.find((o: Json) => o.sellerName === 'GETITALL');
  const theirs = paid.orders.find((o: Json) => o.sellerName === 'Annapoorna');
  assert.deepEqual([own.status, theirs.status], ['placed', 'placed']);

  // ── each seller acts only on its own order ──
  assert.equal((await call(ravi.token, 'POST', `/orders/${own.id}/accept`)).status, 404, 'another seller\'s order is invisible');
  assert.equal((await call(asha.token, 'POST', `/orders/${theirs.id}/accept`)).status, 403, 'the buyer does not accept');
  assert.equal((await call(ravi.token, 'POST', `/orders/${theirs.id}/pack`)).body.code, 'wrong_status', 'accept before packing');

  // ── the distributor accepts, packs and ships through its own courier; the invoice is issued at dispatch ──
  await ok(call(ravi.token, 'POST', `/orders/${theirs.id}/accept`));
  await ok(call(ravi.token, 'POST', `/orders/${theirs.id}/pack`));
  assert.equal((await call(ravi.token, 'POST', `/orders/${theirs.id}/dispatch`, { courier: 'manual', courierName: 'Speedy Couriers' })).status, 400, 'a manual shipment needs an AWB');
  let shipped = await ok(call(ravi.token, 'POST', `/orders/${theirs.id}/dispatch`, { courier: 'manual', courierName: 'Speedy Couriers', awb: 'sp-445566', trackingUrl: 'https://track.example/sp-445566' }));
  assert.deepEqual([shipped.status, shipped.shipment.awb, shipped.shipment.status, shipped.canManage], ['dispatched', 'SP-445566', 'booked', true]);
  assert.deepEqual([(await level(distributorStore.id)).onHand, (await level(distributorStore.id)).reserved], [17, 0], 'stock left the godown');
  const invoice = await ok(call(asha.token, 'GET', `/invoices/${shipped.documents[0].id}`));
  assert.equal(invoice.number, `P${distributor.number.replace(/\D/g, '')}/${fy}/1`);
  assert.ok(invoice.number.length <= 16);
  assert.equal(invoice.sellerName, 'Annapoorna Distributors LLP');
  assert.match(invoice.sellerGstin, /^29AAAFA1234B1Z/);
  assert.deepEqual([invoice.supply, invoice.placeOfSupply, invoice.sellerStateCode, invoice.totalPaise], ['intra_state', '29', '29', 60000]);
  assert.equal(invoice.taxablePaise + invoice.cgstPaise + invoice.sgstPaise, 60000);
  assert.ok(invoice.cgstPaise > 0 && Math.abs(invoice.cgstPaise - invoice.sgstPaise) <= 1 && invoice.igstPaise === 0);
  assert.deepEqual(invoice.lines.map((l: Json) => [l.hsnSac, l.quantity, l.gstRateBp, l.totalPaise]), [['3402', 3, 1800, 60000]]);
  await assert.rejects(c.pool.query(`update invoicing.documents set total_paise = 1`), /never edited/);
  assert.equal((await call(c.ravi.token, 'GET', `/invoices/${shipped.documents[0].id}`)).status, 200, 'the seller reads its own invoice');

  // ── tracking to the door ──
  assert.equal((await call(ravi.token, 'POST', `/orders/${theirs.id}/tracking`, { status: 'returned_to_seller' })).body.code, 'wrong_status');
  await ok(call(ravi.token, 'POST', `/orders/${theirs.id}/tracking`, { status: 'in_transit', note: 'Left the hub' }));
  shipped = await ok(call(ravi.token, 'POST', `/orders/${theirs.id}/tracking`, { status: 'delivered', note: 'Handed to Asha' }));
  assert.deepEqual([shipped.status, shipped.tracking.map((t: Json) => t.status)], ['delivered', ['booked', 'in_transit', 'delivered']]);
  assert.equal((await ok(call(asha.token, 'GET', `/orders/${theirs.id}`))).canReturn, true);

  // ── returned and refunded: one bottle, then the other two ──
  assert.equal((await call(asha.token, 'POST', `/orders/${theirs.id}/returns`, { reason: 'Leaking', lines: [{ lineId: shipped.lines[0].id, quantity: 4 }] })).body.code, 'too_many');
  const firstReturn = await ok(call(asha.token, 'POST', `/orders/${theirs.id}/returns`, { reason: 'Leaking bottle', lines: [{ lineId: shipped.lines[0].id, quantity: 1 }] }), 201);
  assert.deepEqual([firstReturn.number, firstReturn.status, firstReturn.totalGrossPaise], ['RT-100001', 'requested', 20000]);
  assert.equal((await call(asha.token, 'POST', `/returns/${firstReturn.id}/decide`, { decision: 'approved' })).status, 403, 'the buyer does not approve');
  assert.equal((await call(ravi.token, 'POST', `/returns/${firstReturn.id}/receive`, { restock: true })).body.code, 'wrong_status', 'approve before receiving');
  await ok(call(ravi.token, 'POST', `/returns/${firstReturn.id}/decide`, { decision: 'approved', note: 'Pickup tomorrow' }));
  assert.equal((await ok(call(ravi.token, 'POST', `/returns/${firstReturn.id}/receive`, { restock: true }))).status, 'received');
  assert.equal((await level(distributorStore.id)).onHand, 18, 'restocked where it left from');
  let detail = await ok(call(asha.token, 'GET', `/orders/${theirs.id}`));
  assert.equal(detail.status, 'delivered', 'part of the order is back');
  const credit = await ok(call(asha.token, 'GET', `/invoices/${detail.documents.find((d: Json) => d.kind === 'credit_note').id}`));
  assert.deepEqual([credit.number, credit.invoiceNumber, credit.totalPaise, credit.supply], [`P${distributor.number.replace(/\D/g, '')}/${fy}/C1`, invoice.number, 20000, 'intra_state']);
  assert.equal(credit.taxablePaise + credit.cgstPaise + credit.sgstPaise, 20000);
  assert.deepEqual(detail.refunds.map((r: Json) => [r.number, r.cause, r.amountPaise, r.status]), [['RF-100001', 'returned', 20000, 'refunded']]);
  const second = await ok(call(asha.token, 'POST', `/orders/${theirs.id}/returns`, { reason: 'Do not need them', lines: [{ lineId: shipped.lines[0].id, quantity: 2 }] }), 201);
  await ok(call(ravi.token, 'POST', `/returns/${second.id}/decide`, { decision: 'approved' }));
  await ok(call(ravi.token, 'POST', `/returns/${second.id}/receive`, { restock: false, note: 'Seal broken' }));
  detail = await ok(call(asha.token, 'GET', `/orders/${theirs.id}`));
  assert.equal(detail.status, 'returned', 'every unit is back');
  assert.equal((await level(distributorStore.id)).onHand, 18, 'not restocked');
  assert.equal(credit.invoiceNumber, invoice.number);
  assert.deepEqual(await ledger(paid.id), [['captured', 240000], ['refunded', -20000], ['refunded', -40000]]);
  assert.equal((await call(asha.token, 'POST', `/orders/${theirs.id}/returns`, { reason: 'Again', lines: [{ lineId: shipped.lines[0].id, quantity: 1 }] })).body.code, 'wrong_status');

  // ── GETITALL's own order: staff fulfil; a return refund above the limit needs a second person ──
  assert.equal((await call(ravi.token, 'GET', `/invoices/${invoice.id}`)).status, 200);
  await ok(call(owner, 'POST', `/orders/${own.id}/accept`));
  await ok(call(owner, 'POST', `/orders/${own.id}/pack`));
  const ownShipped = await ok(call(owner, 'POST', `/orders/${own.id}/dispatch`, { courier: 'sandbox' }));
  const ownInvoice = await ok(call(owner, 'GET', `/invoices/${ownShipped.documents[0].id}`));
  assert.deepEqual([ownInvoice.number, ownInvoice.sellerName, ownInvoice.sellerGstin, ownInvoice.totalPaise], [`GI/${fy}/1`, 'GETITALL', getitallGstin, 180000]);
  assert.equal((await call(ravi.token, 'GET', `/invoices/${ownInvoice.id}`)).status, 404, 'a seller never reads another seller\'s invoice');
  assert.deepEqual([(await level(warehouse.id)).onHand, (await level(warehouse.id)).reserved], [8, 0]);
  await ok(call(owner, 'POST', `/orders/${own.id}/tracking`, { status: 'delivered' }));
  await c.setting('payments.refund_approval_paise', places.blr.id, 100000);
  const big = await ok(call(asha.token, 'POST', `/orders/${own.id}/returns`, { reason: 'Wrong fragrance', lines: [{ lineId: ownShipped.lines[0].id, quantity: 2 }] }), 201);
  await ok(call(owner, 'POST', `/returns/${big.id}/decide`, { decision: 'approved' }));
  await ok(call(owner, 'POST', `/returns/${big.id}/receive`, { restock: true }));
  let refund = (await ok(call(owner, 'GET', `/orders/${own.id}`))).refunds[0];
  assert.deepEqual([refund.amountPaise, refund.status], [180000, 'pending_approval']);
  assert.equal((await call(owner, 'POST', `/approvals/${refund.approvalId}/approve`, {})).status, 403, 'not by the person who asked');
  await ok(call(checker, 'POST', `/approvals/${refund.approvalId}/approve`, {}));
  await c.app.get(PaymentsService).runQueued();
  refund = (await ok(call(owner, 'GET', `/orders/${own.id}`))).refunds[0];
  assert.equal(refund.status, 'refunded');
  assert.equal((await level(warehouse.id)).onHand, 10);
  assert.equal((await ok(call(owner, 'GET', `/orders/${own.id}`))).status, 'returned');

  // ── a rejected paid order and a cancelled paid order are refunded automatically ──
  const rejected = await buy([[dishwashVariant.id, 2]]);
  await ok(call(ravi.token, 'POST', `/orders/${rejected.orders[0].id}/reject`, { reason: 'Out of stock at the counter' }));
  assert.deepEqual((await ok(call(asha.token, 'GET', `/orders/${rejected.orders[0].id}`))).refunds.map((r: Json) => [r.cause, r.amountPaise, r.status]), [['rejected', 40000, 'refunded']]);
  assert.equal((await level(distributorStore.id)).reserved, 0);
  const cancelled = await buy([[citrus.id, 1]]);
  const cancel = await ok(call(asha.token, 'POST', `/orders/${cancelled.orders[0].id}/cancel`, { reason: 'Changed my mind' }));
  assert.deepEqual([cancel.status, cancel.refund.status], ['cancelled', 'queued']);
  assert.deepEqual((await ok(call(asha.token, 'GET', `/checkout/${cancelled.id}`))).refunds.map((r: Json) => [r.cause, r.status]), [['cancelled', 'refunded']]);
  assert.deepEqual(await ledger(cancelled.id), [['captured', 90000], ['refunded', -90000]]);

  // ── cash on delivery: collected at the door, refunded by bank transfer ──
  await c.setting('payments.cod_enabled', places.blr.id, true);
  const cod = await buy([[dishwashVariant.id, 1]], 'cod');
  const codOrder = cod.orders[0];
  await ok(call(ravi.token, 'POST', `/orders/${codOrder.id}/accept`));
  await ok(call(ravi.token, 'POST', `/orders/${codOrder.id}/pack`));
  await ok(call(ravi.token, 'POST', `/orders/${codOrder.id}/dispatch`, { courier: 'manual', courierName: 'Own delivery', awb: 'DN-0001' }));
  await ok(call(ravi.token, 'POST', `/orders/${codOrder.id}/tracking`, { status: 'delivered', note: 'Cash collected' }));
  assert.equal((await ok(call(asha.token, 'GET', `/checkout/${cod.id}`))).payment.status, 'cod_collected');
  const codDetail = await ok(call(asha.token, 'GET', `/orders/${codOrder.id}`));
  const codReturn = await ok(call(asha.token, 'POST', `/orders/${codOrder.id}/returns`, { reason: 'Damaged', lines: [{ lineId: codDetail.lines[0].id, quantity: 1 }] }), 201);
  await ok(call(ravi.token, 'POST', `/returns/${codReturn.id}/decide`, { decision: 'approved' }));
  await ok(call(ravi.token, 'POST', `/returns/${codReturn.id}/receive`, { restock: true }));
  const transfer = (await ok(call(owner, 'GET', `/orders/${codOrder.id}`))).refunds[0];
  assert.deepEqual([transfer.route, transfer.status], ['bank_transfer', 'awaiting_transfer']);
  assert.equal((await call(ravi.token, 'POST', `/payments/refunds/${transfer.id}/transferred`, { reference: 'UTR123' })).status, 403);
  await ok(call(owner, 'POST', `/payments/refunds/${transfer.id}/transferred`, { reference: 'HDFCN52026120812345' }));
  assert.deepEqual(await ledger(cod.id), [['cod_collected', 20000], ['refunded', -20000]]);

  // ── a shipment that comes back undelivered: restocked, credit note, refund ──
  const rto = await buy([[dishwashVariant.id, 2]]);
  const rtoOrder = rto.orders[0];
  for (const step of ['accept', 'pack']) await ok(call(ravi.token, 'POST', `/orders/${rtoOrder.id}/${step}`));
  await ok(call(ravi.token, 'POST', `/orders/${rtoOrder.id}/dispatch`, { courier: 'sandbox' }));
  const onHand = (await level(distributorStore.id)).onHand;
  await ok(call(ravi.token, 'POST', `/orders/${rtoOrder.id}/tracking`, { status: 'failed', note: 'Nobody home' }));
  const back = await ok(call(ravi.token, 'POST', `/orders/${rtoOrder.id}/tracking`, { status: 'returned_to_seller' }));
  assert.equal(back.status, 'returned');
  assert.deepEqual(back.documents.map((d: Json) => d.kind), ['invoice', 'credit_note']);
  assert.deepEqual(back.refunds.map((r: Json) => [r.cause, r.amountPaise, r.status]), [['cancelled', 40000, 'refunded']]);
  assert.equal((await level(distributorStore.id)).onHand, onHand + 2);

  // Invoice numbers run without gaps per seller; refund numbers are unique; staff see the refunds.
  const numbers = (await c.pool.query(`select number from invoicing.documents where kind = 'invoice' and seller_id is not null order by issued_at`)).rows.map((r) => r.number);
  assert.deepEqual(numbers.map((n: string) => n.split('/')[2]), ['1', '2', '3']);
  const refunds = await ok(call(owner, 'GET', '/payments/refunds'));
  assert.equal(refunds.data.length, 7);
  assert.equal((await call(asha.token, 'GET', '/payments/refunds')).status, 403);
  const returns = await ok(call(ravi.token, 'GET', '/returns'));
  assert.ok(returns.data.every((r: Json) => r.sellerName === 'Annapoorna'));
});
