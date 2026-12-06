/**
 * gateways.test.mjs · 0.15.0 evidence: provider routing and failover, signed idempotent webhooks for every provider,
 *   split settlement with statutory amounts kept back, and daily reconciliation breaks.
 *
 * Why: each 0.15.0 claim in CHANGELOG.md must be backed by a test, including the rejects: wrong signatures, duplicate
 *   events, amount mismatches, unknown outcomes that must not fail over, people without the role, and edits to
 *   records that must stay append-only.
 * Must never: depend on network access or the order in which other test files run.
 * Dependencies: app.mjs, store.mjs, payment-providers.mjs, node:test.
 */
import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp } from './app.mjs'
import { createStore } from './store.mjs'
import { PROVIDERS, rupeesToPaise, paiseToRupees } from './payment-providers.mjs'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'getitall-gateways-'))
  const dbPath = join(directory, 'sandbox.sqlite')
  const accessCode = randomBytes(20).toString('hex')
  const app = createApp('test', { dbPath, accessCode })
  t.after(async () => {
    await new Promise(resolve => app.close(resolve))
    await rm(directory, { recursive: true, force: true })
  })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  const base = 'http://127.0.0.1:' + app.address().port
  async function login(actor) {
    const auth = await fetch(base + '/api/v1/sign-in', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ actor, code: accessCode }),
    })
    assert.equal(auth.status, 200)
    const cookie = auth.headers.get('set-cookie').split(';')[0]
    const { csrf } = await auth.json()
    const client = (path, fields) => fetch(base + '/api/v1' + path, {
      method: fields ? 'POST' : 'GET',
      headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: fields ? JSON.stringify(fields) : undefined,
    })
    client.page = path => fetch(base + path, { headers: { cookie } })
    return client
  }
  // The sandbox secret the server derives when no GETITALL_<PROVIDER>_WEBHOOK_SECRET is set (demo mode keys the store
  // with the access code).
  const secret = provider => createHmac('sha256', accessCode).update('sandbox-webhook:' + provider).digest('hex')
  const webhook = (provider, body, headers) => fetch(base + '/api/v1/payment-webhook/' + provider, { method: 'POST', headers, body })
  return { login, dbPath, accessCode, secret, webhook }
}
async function result(response, status = 200) {
  const received = await response
  const payload = await received.json()
  assert.equal(received.status, status, JSON.stringify(payload))
  return payload
}
const pay = (client, action, fields) => client('/payments-action', { action, commandId: randomUUID(), ...fields })
const product = (client, action, fields) => client('/product-action', { action, commandId: randomUUID(), ...fields })
const service = (client, action, fields) => client('/service-action', { action, commandId: randomUUID(), ...fields })

async function hold(customer, listing = 'lamp') {
  await result(product(customer, 'cart_item', { listing, quantity: '1' }))
  const { quote } = await result(customer('/cart'))
  const { location } = await result(product(customer, 'hold_cart', { quote, zone: 'Indiranagar', key: randomUUID() }))
  return location.split('/').at(-1)
}
const attemptsFor = (record, order) => record.attempts.filter(item => item.subject_id === order).sort((a, b) => a.seq - b.seq)

test('providers: money arithmetic is exact and every adapter checks its webhook signature', () => {
  assert.deepEqual(['1499', '1499.5', '1499.50', '0.01', '1499.505', '-1', '1e3', ''].map(rupeesToPaise), [149900, 149950, 149950, 1, null, null, null, null])
  assert.deepEqual([149900, 149950, 1, 0].map(paiseToRupees), ['1499.00', '1499.50', '0.01', '0.00'])
  for (const adapter of Object.values(PROVIDERS).filter(item => item.buildWebhook)) {
    const built = adapter.buildWebhook({ type: 'captured', ref: 'ref-1', amount: 149950, currency: 'INR', eventId: randomUUID() }, 'secret-a', 'key-a')
    assert.ok(adapter.verify(built.body, built.headers, 'secret-a', 'key-a'), adapter.id + ' accepts its own signature')
    assert.ok(!adapter.verify(built.body, built.headers, 'secret-b', 'key-a'), adapter.id + ' rejects another secret')
    const tampered = built.body.replace('1499', '1498').replace('149950', '149850')
    // Juspay authenticates the sender only (Basic auth); its body is not signed, which the adapter declares.
    if (adapter.bodySigned === false) assert.ok(adapter.verify(tampered, built.headers, 'secret-a', 'key-a'))
    else assert.ok(!adapter.verify(tampered, built.headers, 'secret-a', 'key-a'), adapter.id + ' rejects a changed body')
    const note = adapter.parse(built.body, built.headers)
    assert.deepEqual([note.type, note.ref, note.amount, note.currency], ['captured', 'ref-1', 149950, 'INR'], adapter.id)
  }
  assert.equal(PROVIDERS.simulator.verify('{}', {}, 'x'), false, 'the simulator takes no webhooks')
})

test('routing: per city and category, definite refusals fail over, unknown outcomes wait for a person', async t => {
  const { login } = await fixture(t)
  const [admin, operator, customer, seller] = await Promise.all([login('admin'), login('operator'), login('customer'), login('seller')])
  await result(product(seller, 'edit_product', { city: 'bengaluru', org: 'supply', listing: 'lamp', units: '20', price: '149900', published: '1' }))
  let order = await hold(customer)
  let record = await result(admin('/payments-setup'))
  assert.deepEqual(attemptsFor(record, order).map(item => [item.provider, item.state]), [['simulator', 'created']], 'built-in default')
  await result(seller('/payments-setup'), 403)

  await result(pay(operator, 'set_route', { city: 'bengaluru', providers: 'razorpay_route', split_mode: 'after_delivery' }), 403)
  await result(pay(admin, 'set_route', { city: 'bengaluru', providers: 'razorpay_route,razorpay_route', split_mode: 'after_delivery' }), 400)
  await result(pay(admin, 'set_route', { city: 'bengaluru', providers: 'stripe', split_mode: 'after_delivery' }), 400)
  await result(pay(admin, 'set_route', { city: 'bengaluru', providers: 'nodal_escrow', split_mode: 'on_capture' }), 400)
  await result(pay(admin, 'set_route', { city: 'bengaluru', providers: 'razorpay_route,cashfree_split,juspay', split_mode: 'after_delivery', note: 'Primary plus two' }))

  order = await hold(customer)
  record = await result(admin('/payments-setup'))
  assert.deepEqual(attemptsFor(record, order).map(item => [item.provider, item.state]), [['razorpay_route', 'created']])
  assert.match(attemptsFor(record, order)[0].provider_ref, /^order_/)
  assert.equal((await result(customer('/product-orders/' + order))).payments[0]?.provider ?? 'razorpay_route', 'razorpay_route')

  // A definite refusal moves on at once.
  await result(pay(admin, 'set_health', { provider: 'razorpay_route', state: 'down' }))
  order = await hold(customer)
  record = await result(admin('/payments-setup'))
  assert.deepEqual(attemptsFor(record, order).map(item => [item.provider, item.state]), [['razorpay_route', 'failed'], ['cashfree_split', 'created']])

  // No answer: nothing else is tried until someone records what the provider says.
  await result(pay(admin, 'set_health', { provider: 'razorpay_route', state: 'timeout' }))
  order = await hold(customer)
  record = await result(operator('/payments-setup'))
  let attempts = attemptsFor(record, order)
  assert.deepEqual(attempts.map(item => [item.provider, item.state]), [['razorpay_route', 'unknown']])
  await result(pay(seller, 'resolve_attempt', { attempt: attempts[0].id, outcome: 'not_created', reason: 'Dashboard shows nothing' }), 403)
  await result(pay(operator, 'resolve_attempt', { attempt: attempts[0].id, outcome: 'not_created', reason: '' }), 400)
  await result(pay(operator, 'resolve_attempt', { attempt: attempts[0].id, outcome: 'not_created', reason: 'Razorpay dashboard shows no order' }))
  attempts = attemptsFor(await result(operator('/payments-setup')), order)
  assert.deepEqual(attempts.map(item => [item.provider, item.state]), [['razorpay_route', 'abandoned'], ['cashfree_split', 'created']])
  await result(pay(operator, 'resolve_attempt', { attempt: attempts[0].id, outcome: 'created', reason: 'again' }), 409)

  // The most specific scope wins; withdrawing it falls back to the broader one.
  await result(pay(admin, 'set_health', { provider: 'razorpay_route', state: 'up' }))
  const category = record.categories.find(item => /light/i.test(item.name))?.id
  assert.ok(category, 'a lighting category exists for the lamp')
  await result(pay(admin, 'set_route', { category, providers: 'payu_split', split_mode: 'after_delivery' }))
  order = await hold(customer)
  assert.equal(attemptsFor(await result(admin('/payments-setup')), order)[0].provider, 'payu_split')
  await result(pay(admin, 'set_route', { category, providers: 'payu_split', split_mode: 'after_delivery', active: '0' }))
  order = await hold(customer)
  assert.equal(attemptsFor(await result(admin('/payments-setup')), order)[0].provider, 'razorpay_route')
  record = await result(admin('/payments-setup'))
  assert.ok(record.history.length >= 3, 'route history is kept')
  assert.ok(record.providers.every(item => !JSON.stringify(item).includes(record.providers[0].secret_variable + '=')), 'no secret values are shown')
  const html = await (await admin.page('/payments-setup')).text()
  assert.match(html, /Payment providers/)
  assert.match(html, /Razorpay Route[\s\S]*Cashfree Easy Split[\s\S]*PayU Split Payments[\s\S]*Juspay[\s\S]*Nodal or escrow/)
})

test('webhooks: signed, idempotent, matched to the right payment, for every provider', async t => {
  const { login, secret, webhook, dbPath, accessCode } = await fixture(t)
  const [admin, customer, seller] = await Promise.all([login('admin'), login('customer'), login('seller')])
  await result(pay(admin, 'set_route', { city: 'bengaluru', providers: 'razorpay_route', split_mode: 'after_delivery' }))
  const order = await hold(customer)
  const ref = attemptsFor(await result(admin('/payments-setup')), order)[0].provider_ref
  const body = JSON.stringify({ entity: 'event', event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: ref, amount: 149900, currency: 'INR' } } } })
  const sign = text => createHmac('sha256', secret('razorpay_route')).update(text).digest('hex')
  const headers = { 'content-type': 'application/json', 'x-razorpay-event-id': 'evt_one', 'x-razorpay-signature': sign(body) }

  await result(webhook('razorpay_route', body, { ...headers, 'x-razorpay-signature': sign(body + ' ') }), 401)
  await result(webhook('razorpay_route', body.replace('149900', '149800'), headers), 401)
  await result(webhook('stripe', body, headers), 404)
  assert.equal((await result(customer('/product-orders/' + order))).order.state, 'held', 'nothing happens on a bad signature')

  assert.equal((await result(webhook('razorpay_route', body, headers))).outcome, 'captured')
  assert.equal((await result(webhook('razorpay_route', body, headers))).outcome, 'duplicate')
  const paid = await result(customer('/product-orders/' + order))
  assert.equal(paid.order.state, 'paid')
  assert.deepEqual(paid.payments.map(item => [item.provider, item.state, item.captured]), [['razorpay_route', 'captured', 149900]])
  // A second, different event for the same payment does not capture twice.
  const again = { ...headers, 'x-razorpay-event-id': 'evt_two' }
  assert.equal((await result(webhook('razorpay_route', body, { ...again, 'x-razorpay-signature': sign(body) }))).outcome, 'already_captured')

  // Wrong amount: recorded, not captured.
  const second = await hold(customer, 'tools')
  const ref2 = attemptsFor(await result(admin('/payments-setup')), second)[0].provider_ref
  const short = body.replace(ref, ref2).replace('149900', '100')
  assert.equal((await result(webhook('razorpay_route', short, { ...headers, 'x-razorpay-event-id': 'evt_three', 'x-razorpay-signature': sign(short) }))).outcome, 'amount_mismatch')
  assert.equal((await result(customer('/product-orders/' + second))).order.state, 'held')
  // An unknown order reference is recorded as unmatched.
  const stray = body.replace(ref, 'order_unknown')
  assert.equal((await result(webhook('razorpay_route', stray, { ...headers, 'x-razorpay-event-id': 'evt_four', 'x-razorpay-signature': sign(stray) }))).outcome, 'unmatched')
  // A customer's failed payment releases the hold.
  await result(pay(seller, 'simulate_webhook', { kind: 'product_order', subject: second, type: 'failed' }), 403)
  await result(pay(admin, 'simulate_webhook', { kind: 'product_order', subject: second, type: 'failed' }))
  assert.equal((await result(customer('/product-orders/' + second))).order.state, 'payment_failed')
  // Money that arrives after a failure is still recorded, and refunded because the hold is gone.
  const late = body.replace(ref, ref2).replace('149900', '89900')
  assert.equal((await result(webhook('razorpay_route', late, { ...headers, 'x-razorpay-event-id': 'evt_late', 'x-razorpay-signature': sign(late) }))).outcome, 'captured')
  const refunded = await result(customer('/product-orders/' + second))
  assert.deepEqual([refunded.order.state, refunded.payments[0].state, refunded.payments[0].refunded], ['late_refunded', 'refunded', 89900])
  // A capture for a payment already captured another way is never recorded twice; it is flagged for a refund.
  const third = await hold(customer, 'tools')
  const ref3 = attemptsFor(await result(admin('/payments-setup')), third)[0].provider_ref
  const operator = await login('operator')
  await result(product(operator, 'capture_payment', { order: third, amount: '89900', currency: 'INR', reference: randomUUID() }))
  const twice = body.replace(ref, ref3).replace('149900', '89900')
  assert.equal((await result(webhook('razorpay_route', twice, { ...headers, 'x-razorpay-event-id': 'evt_twice', 'x-razorpay-signature': sign(twice) }))).outcome, 'second_capture_needs_refund')
  assert.equal((await result(customer('/product-orders/' + third))).payments[0].captured, 89900)
  await result(product(seller, 'edit_product', { city: 'bengaluru', org: 'supply', listing: 'tools', units: '5', price: '89900', published: '1' }))

  // Every other provider, through its own signed format.
  for (const provider of ['cashfree_split', 'payu_split', 'juspay', 'nodal_escrow']) {
    await result(pay(admin, 'set_route', { city: 'bengaluru', providers: provider, split_mode: 'after_delivery' }))
    const next = await hold(customer, 'tools')
    await result(pay(admin, 'simulate_webhook', { kind: 'product_order', subject: next, type: 'captured' }))
    const record = await result(customer('/product-orders/' + next))
    assert.deepEqual([record.order.state, record.payments[0].provider], ['paid', provider], provider)
    await result(seller('/product-orders/' + next))
    // Give stock back for the next round.
    await result(product(seller, 'edit_product', { city: 'bengaluru', org: 'supply', listing: 'tools', units: '5', price: '89900', published: '1' }))
  }
  // Cashfree signs the timestamp too: a replayed body with another timestamp fails.
  await result(pay(admin, 'set_route', { city: 'bengaluru', providers: 'cashfree_split', split_mode: 'after_delivery' }))
  const cf = await hold(customer, 'tools')
  const cfRef = attemptsFor(await result(admin('/payments-setup')), cf)[0].provider_ref
  const built = PROVIDERS.cashfree_split.buildWebhook({ type: 'captured', ref: cfRef, amount: 89900, currency: 'INR', eventId: randomUUID() }, secret('cashfree_split'))
  await result(webhook('cashfree_split', built.body, { ...built.headers, 'x-webhook-timestamp': '1' }), 401)
  assert.equal((await result(webhook('cashfree_split', built.body, built.headers))).outcome, 'captured')

  // A service booking paid by webhook moves on to assignment.
  const booker = await login('customer-two')
  const { location } = await result(service(booker, 'reserve', { slot: 'pilot-cleaning-a', zone: 'Indiranagar', amount: '119900' }))
  const booking = location.split('/').at(-1)
  await result(pay(admin, 'simulate_webhook', { kind: 'service_booking', subject: booking, type: 'captured' }))
  assert.equal((await result(booker(location))).booking.state, 'pending_assignment')

  const record = await result(admin('/payments-setup'))
  assert.ok(record.webhooks.length >= 8)
  const store = createStore(dbPath, accessCode)
  try {
    assert.throws(() => store.db.prepare('DELETE FROM payment_webhook').run(), /append-only/)
    assert.throws(() => store.db.prepare("UPDATE gateway_event SET action='x'").run(), /append-only/)
    assert.throws(() => store.db.prepare("UPDATE payment_route SET active=0").run(), /versioned/)
  } finally {
    store.db.close()
  }
})

test('settlement: split held at capture, statutory amounts kept back, reconciliation records every break', async t => {
  const { login, dbPath, accessCode } = await fixture(t)
  const [admin, customer, seller, maker, checker] = await Promise.all([login('admin'), login('customer'), login('seller'), login('finance'), login('finance-review')])
  await result(pay(admin, 'set_route', { city: 'bengaluru', providers: 'razorpay_route,cashfree_split', split_mode: 'on_capture' }))
  const order = await hold(customer)
  await result(pay(admin, 'simulate_webhook', { kind: 'product_order', subject: order, type: 'captured' }))
  let record = await result(admin('/payments-setup'))
  let split = record.instructions.find(item => item.subject_id === order)
  assert.deepEqual([split.state, split.provider, split.amount, split.recipient], ['on_hold', 'razorpay_route', 149900 - 14990, 'org:supply'])
  assert.equal(JSON.parse(split.payload).transfers[0].on_hold, 1)

  const location = '/product-orders/' + order
  const line = (await result(seller(location))).lines[0].id
  await result(product(seller, 'ship_product', { order, line, quantity: '1', reference: 'SPLIT-1' }))
  const shipment = (await result(seller(location))).lines[0].shipments[0].id
  await result(product(seller, 'deliver_product', { order, line, reference: shipment }))
  await result(product(maker, 'prepare_settlement', { order }))
  // A rate change between preparation and approval does not change what was kept back.
  const profile = (await result(admin('/settings'))).tax.profile
  const rates = { legal_name: profile.legal_name, gstin: profile.gstin ?? '', state_code: profile.state_code, address: profile.address,
    commission_sac: profile.commission_sac, commission_gst: String(profile.commission_gst_bps / 100), tcs: String(profile.tcs_bps / 100) }
  await result(admin('/settings-action', { action: 'set_tax_profile', commandId: randomUUID(), ...rates, tds: '0.2' }))
  await result(product(checker, 'approve_settlement', { order }))
  const { payout } = await result(maker(location))
  // 149,900 less 10% commission less 0.1% TDS on the taxable value 127,034 (127). Cedar Supply is not registered, so no TCS.
  assert.equal(payout.amount, 134910 - 127)
  record = await result(admin('/payments-setup'))
  split = record.instructions.find(item => item.subject_id === order)
  assert.deepEqual([split.state, split.amount, split.tcs, split.tds, split.gst_9_5], ['released', payout.amount, 0, 127, 0])
  const store = createStore(dbPath, accessCode)
  try {
    const journal = store.db.prepare("SELECT debit, credit, amount FROM product_journal WHERE order_id=? AND operation='withholding'").all(order)
    assert.deepEqual(journal.map(row => ({ ...row })), [{ debit: 'seller_payable', credit: 'tds_payable', amount: 127 }])
    const balance = store.db.prepare(`SELECT coalesce(sum(CASE WHEN credit='seller_payable' THEN amount ELSE -amount END),0) AS n
      FROM product_journal WHERE order_id=? AND (credit='seller_payable' OR debit='seller_payable')`).get(order).n
    assert.equal(balance, 0, 'the seller payable is fully settled: payout plus what was kept back')
  } finally {
    store.db.close()
  }
  const statement = await result(seller('/payout-statement/' + (await result(seller('/tax'))).statements[0].id))
  assert.equal(statement.sales - statement.refunds - statement.commission - statement.tcs - statement.tds - statement.eco_gst, statement.payout)

  // Reconciliation: the sandbox report matches; an edited one shows each kind of break.
  await result(seller('/payments-setup'), 403)
  record = await result(maker('/payments-setup'))
  const report = record.sample.razorpay_route
  assert.match(report, /^kind,reference,amount,fee,fee_tax\ncapture,order_[a-z0-9]+,149900,2998,540\ntransfer,/)
  await result(pay(maker, 'import_report', { provider: 'razorpay_route', date: record.today, report: 'kind,ref\n' }), 400)
  await result(pay(maker, 'import_report', { provider: 'razorpay_route', date: record.today, report }))
  let latest = (await result(maker('/payments-setup'))).reports[0]
  assert.deepEqual([latest.lines, latest.matched, latest.breaks, latest.fees, latest.fee_tax], [2, 2, 0, 2998, 540])
  const [header, capture] = report.split('\n')
  const edited = [header, capture.replace(',149900,', ',149000,'), 'refund,order_unknown,500,0,0'].join('\n')
  await result(pay(maker, 'import_report', { provider: 'razorpay_route', date: record.today, report: edited }))
  record = await result(maker('/payments-setup'))
  latest = record.reports[0]
  assert.equal(latest.breaks, 3)
  assert.deepEqual(record.breaks.filter(item => item.report_id === latest.id).map(item => item.kind).sort(),
    ['amount_mismatch', 'missing_at_provider', 'unexpected_at_provider'])
  const page = await (await maker.page('/payments-setup')).text()
  assert.match(page, /Daily reconciliation/)
  assert.match(page, /Amounts differ/)

  // A payout approved by an older release after a rollback (no split released) gets its split at the next start.
  await result(product(seller, 'edit_product', { city: 'bengaluru', org: 'supply', listing: 'tools', units: '3', price: '89900', published: '1' }))
  const later = await hold(customer, 'tools')
  await result(pay(admin, 'simulate_webhook', { kind: 'product_order', subject: later, type: 'captured' }))
  const laterLine = (await result(seller('/product-orders/' + later))).lines[0].id
  await result(product(seller, 'ship_product', { order: later, line: laterLine, quantity: '1', reference: 'SPLIT-2' }))
  const laterShipment = (await result(seller('/product-orders/' + later))).lines[0].shipments[0].id
  await result(product(seller, 'deliver_product', { order: later, line: laterLine, reference: laterShipment }))
  await result(product(maker, 'prepare_settlement', { order: later }))
  const older = createStore(dbPath, accessCode)
  try {
    older.db.prepare("UPDATE product_payout SET state='submitted', checker='finance-review', provider_ref='older-release' WHERE order_id=?").run(later)
  } finally {
    older.db.close()
  }
  const restarted = createStore(dbPath, accessCode)
  try {
    const row = restarted.db.prepare('SELECT * FROM settlement_instruction WHERE subject_id=?').get(later)
    const amount = restarted.db.prepare('SELECT amount FROM product_payout WHERE order_id=?').get(later).amount
    assert.deepEqual([row.state, row.amount, row.tds, row.reference], ['released', amount, 152, 'older-release'], 'TDS at the new 0.2% rate on 76,186')
  } finally {
    restarted.db.close()
  }
})
