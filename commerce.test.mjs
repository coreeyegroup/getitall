/**
 * commerce.test.mjs · Stage 1 (0.9.0) evidence: migration ledger, rollback safety, catalogue, commission and payments.
 *
 * Why: each Stage 1 claim in CHANGELOG.md must be backed by a test, including rejects, restarts and records written
 *   by an older release after a rollback.
 * Must never: depend on network access or on the order in which other test files run.
 * Dependencies: app.mjs, store.mjs, lifecycle.mjs, commission.mjs, catalogue.mjs, node:test.
 */
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createApp } from './app.mjs'
import { createStore } from './store.mjs'
import { bpsToPercent, feeFor, percentToBps } from './commission.mjs'
import { parseOptions } from './catalogue.mjs'
import { inferProductPayment, productOrderStatus, serviceBookingStatus } from './lifecycle.mjs'

async function fixture(t, now) {
  const directory = await mkdtemp(join(tmpdir(), 'getitall-commerce-'))
  const dbPath = join(directory, 'sandbox.sqlite')
  const accessCode = randomBytes(20).toString('hex')
  const apps = []
  t.after(async () => {
    await Promise.all(apps.map(app => new Promise(resolve => app.close(resolve))))
    await rm(directory, { recursive: true, force: true })
  })
  async function start(path = dbPath) {
    const app = createApp('test', { dbPath: path, accessCode, now })
    apps.push(app)
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    return 'http://127.0.0.1:' + app.address().port
  }
  const stop = () => Promise.all(apps.splice(0).map(app => new Promise(resolve => app.close(resolve))))
  let base = await start()
  const api = (path, options) => fetch(base + '/api/v1' + path, options)
  async function login(actor) {
    const auth = await fetch(base + '/api/v1/sign-in', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ actor, code: accessCode }),
    })
    assert.equal(auth.status, 200)
    const cookie = auth.headers.get('set-cookie').split(';')[0]
    const { csrf } = await auth.json()
    return (path, fields) => fetch(base + '/api/v1' + path, {
      method: fields ? 'POST' : 'GET',
      headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: fields ? JSON.stringify(fields) : undefined,
    })
  }
  async function restart() {
    await stop()
    base = await start()
  }
  return { api, login, dbPath, restart, stop, page: path => fetch(base + path) }
}
async function result(response, status = 200) {
  const received = await response
  const payload = await received.json()
  assert.equal(received.status, status, JSON.stringify(payload))
  return payload
}
const product = (client, action, extra = {}) => client('/product-action', { action, commandId: randomUUID(), ...extra })
const service = (client, action, extra = {}) => client('/service-action', { action, commandId: randomUUID(), ...extra })
const commission = (client, action, extra = {}) => client('/commission-action', { action, commandId: randomUUID(), ...extra })
async function holdCart(client, listing, quantity = '1') {
  await result(product(client, 'cart_item', { listing, quantity }))
  const { quote } = await result(client('/cart'))
  const { location } = await result(product(client, 'hold_cart', { quote, zone: 'Indiranagar', key: randomUUID() }))
  return location
}
const capture = (operator, order, amount, reference = randomUUID()) =>
  product(operator, 'capture_payment', { order, amount: String(amount), currency: 'INR', reference })

test('migration ledger: ordered, recorded once, tamper-evident, and user_version stays readable by 0.8.0', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'getitall-ledger-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'ledger.sqlite')
  createStore(path, 'k'.repeat(32)).db.close()
  createStore(path, 'k'.repeat(32)).db.close()
  const db = new DatabaseSync(path)
  assert.deepEqual(db.prepare('SELECT number FROM schema_migration ORDER BY number').all().map(row => row.number), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1)
  assert.equal(db.prepare("SELECT count(*) AS n FROM category WHERE id='lighting'").get().n, 1)
  db.prepare("UPDATE schema_migration SET sha256='0' WHERE number=8").run()
  db.close()
  assert.throws(() => createStore(path, 'k'.repeat(32)), /changed after it was applied/)
})

test('rollback safety: tables that 0.8.0 writes positionally keep their exact column count', async t => {
  const store = createStore(':memory:', 'k'.repeat(32))
  t.after(() => store.db.close())
  // 0.8.0 inserts into these with INSERT ... VALUES and no column list; adding a column would break a rollback.
  const frozen = { actor: 2, city: 8, city_invite: 2, grant_scope: 4, journal: 6, listing: 11, named_session: 5, organization: 3,
    product_cart: 4, product_case: 4, product_command: 4, product_journal: 6, product_line: 6, product_order: 12,
    product_payment_event: 5, product_payout: 6, product_return: 8, product_shipment: 5, sale: 17, service_booking: 12,
    service_capture: 5, service_command: 4, service_extra: 5, service_issue: 6, service_journal: 6, service_package: 7,
    service_payout: 6, session: 4 }
  for (const [table, columns] of Object.entries(frozen)) {
    assert.equal(store.db.prepare(`SELECT count(*) AS n FROM pragma_table_info('${table}')`).get().n, columns, table)
  }
})

test('rollback recovery: records written by an older release get catalogue links and payments at next startup', async t => {
  const { dbPath, login, restart, stop } = await fixture(t)
  // A hold taken under 0.9.0 (payment initiated) that 0.8.0 later captures and then delivers without payment rows.
  const buyer = await login('customer')
  const earlier = await holdCart(buyer, 'lamp')
  await stop()
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys=ON')
  // What 0.8.0 does: a new listing and a paid order, with no catalogue, commission or payment rows.
  db.prepare("INSERT INTO listing VALUES ('old-kettle','product','bengaluru','supply','Kettle','Old release item',50000,3,1,NULL,NULL)").run()
  const id = randomUUID()
  db.prepare("INSERT INTO product_order VALUES (?,'customer','bengaluru','supply','Indiranagar','INR',0,?,?,'paid',50000,5000)")
    .run(id, randomUUID(), 'a'.repeat(64))
  db.prepare('INSERT INTO product_line VALUES (?,?,?,?,?,?)').run(randomUUID(), id, 'old-kettle', 'Kettle', 50000, 1)
  db.prepare("UPDATE product_order SET state='paid' WHERE id=?").run(earlier.split('/').at(-1))
  db.close()
  await restart()
  const customer = await login('customer')
  const healed = await result(customer(earlier))
  assert.deepEqual([healed.status.payment, healed.payments[0].captured], ['captured', 149900])
  const reconciledEvents = new DatabaseSync(dbPath).prepare(`SELECT e.from_state, e.to_state, e.source FROM payment_event e
    JOIN payment p ON p.id=e.payment_id WHERE p.subject_id=? ORDER BY e.id`).all(earlier.split('/').at(-1))
  assert.deepEqual(reconciledEvents.map(row => [row.from_state, row.to_state, row.source]),
    [[null, 'initiated', 'command'], ['initiated', 'captured', 'backfill']])
  const record = await result(customer('/product-orders/' + id))
  assert.deepEqual(record.status, { order: 'confirmed', fulfilment: 'awaiting_acceptance', payment: 'captured' })
  assert.equal(record.payments[0].captured, 50000)
  const listing = await result(customer('/listing/old-kettle'))
  assert.equal(listing.category_id, 'general-products')
  const finance = await login('finance')
  assert.equal((await result(finance('/product-orders/' + id))).lines[0].commission_bps, 1000)
})

test('catalogue: category tree, filtered browse, products with variants and seller scope', async t => {
  const { api, login, page, dbPath } = await fixture(t)
  const tree = await result(api('/categories'))
  assert.deepEqual(tree.product.filter(item => item.parent_id === 'home-living').map(item => item.id), ['lighting', 'kitchen'])
  assert.equal(tree.service.find(item => item.id === 'cleaning').path, 'Home services › Cleaning')
  const lighting = await result(api('/products?city=bengaluru&category=home-living'))
  assert.deepEqual(lighting.listings.map(item => item.id), ['lamp'])
  assert.equal((await result(api('/services?city=bengaluru&category=appliances'))).listings[0].id, 'setup')
  await result(api('/products?category=nope'), 404)

  const [seller, applicant, otherSeller, customer] = await Promise.all([login('seller'), login('seller-applicant'), login('seller-two'), login('customer')])
  const scope = { city: 'bengaluru', org: 'supply' }
  await result(product(seller, 'create_product', { ...scope, name: 'Pendant light', note: 'Ceiling pendant', category: 'cleaning' }), 400)
  await result(product(applicant, 'create_product', { city: 'bengaluru', org: 'north', name: 'X', note: 'Y', category: 'lighting' }), 403)
  await result(product(seller, 'create_product', { ...scope, name: 'Pendant light', note: 'Ceiling pendant', category: 'lighting', brand: 'Cedar' }))
  const desk = await result(seller('/product-desk'))
  const pendant = desk.products.find(item => item.name === 'Pendant light')
  assert.equal(pendant.category, 'Lighting')
  await result(product(otherSeller, 'add_variant', { city: 'bengaluru', org: 'west', product: pendant.id, code: 'P-1', price: '1000', units: '1' }), 404)
  const variant = { ...scope, product: pendant.id, price: '249900', units: '4' }
  await result(product(seller, 'add_variant', { ...variant, code: 'pend-blk', options: 'Colour=Black' }))
  await result(product(seller, 'add_variant', { ...variant, code: 'PEND-WHT', options: 'Colour=White', price: '259900' }))
  await result(product(seller, 'add_variant', { ...variant, code: 'PEND-2', options: 'Colour=Black' }), 409)
  await result(product(seller, 'add_variant', { ...variant, code: 'PEND-BLK', options: 'Finish=Matte' }), 409)
  await result(product(seller, 'add_variant', { ...variant, code: 'bad code', options: '' }), 400)
  const skus = (await result(seller('/product-desk'))).products.find(item => item.id === pendant.id).skus
  // A seller sees offers only in cities where they hold the seller role for that organisation.
  const db = new DatabaseSync(dbPath)
  db.prepare("DELETE FROM grant_scope WHERE actor_id='seller-two' AND city_id='mysuru'").run()
  db.close()
  const westDesk = await result(otherSeller('/product-desk'))
  assert.deepEqual(westDesk.inventory, [])
  assert.deepEqual(westDesk.products.flatMap(item => item.skus), [])
  assert.deepEqual(skus.map(item => [item.code, item.options]), [['PEND-BLK', '{"Colour":"Black"}'], ['PEND-WHT', '{"Colour":"White"}']])
  const browse = await result(api('/products?city=bengaluru&category=lighting'))
  assert.deepEqual(browse.listings.map(item => item.name).sort(), ['Desk lamp', 'Pendant light · Black', 'Pendant light · White'])
  const black = skus[0].listing_id
  const html = await (await page('/listing/' + black)).text()
  assert.match(html, /Home and living › Lighting/)
  assert.match(html, new RegExp(`href="/listing/${skus[1].listing_id}">White`))
  // A variant is an ordinary listing for cart, hold and payment.
  const location = await holdCart(customer, black, '2')
  assert.equal((await result(customer(location))).order.amount, 499800)
  // list_product still works and lands in the chosen category.
  await result(product(seller, 'list_product', { ...scope, name: 'Chef knife', note: 'Steel', price: '99900', units: '1', category: 'kitchen' }))
  assert.equal((await result(api('/products?city=bengaluru&category=kitchen'))).listings[0].name, 'Chef knife')
})

test('commission: 0.8.0 rate preserved, maker-checker rules, most specific wins, committed orders keep their rate', async t => {
  const { login } = await fixture(t)
  const [customer, operator, seller, maker, checker] = await Promise.all([
    login('customer'), login('operator'), login('seller'), login('finance'), login('finance-review'),
  ])
  const before = await holdCart(customer, 'lamp')
  assert.equal((await result(maker(before))).order.fee, 14990)

  const lighting = { kind: 'product', city: 'bengaluru', org: '', category: 'lighting', rate: '12.5', reason: 'Lighting launch pricing' }
  await result(commission(customer, 'propose_commission', lighting), 403)
  await result(commission(operator, 'propose_commission', lighting), 403)
  await result(commission(maker, 'propose_commission', { ...lighting, rate: '60' }), 400)
  await result(commission(maker, 'propose_commission', { ...lighting, rate: '1.234' }), 400)
  await result(commission(maker, 'propose_commission', { ...lighting, category: 'cleaning' }), 400)
  await result(commission(maker, 'propose_commission', lighting))
  let view = await result(maker('/commission'))
  const proposed = view.rules.find(rule => rule.state === 'proposed')
  assert.equal(proposed.rate_bps, 1250)
  assert.equal(proposed.can_decide, false)
  await result(commission(maker, 'approve_commission', { rule: proposed.id }), 403)
  await result(commission(checker, 'approve_commission', { rule: proposed.id }))
  await result(commission(checker, 'approve_commission', { rule: proposed.id }), 409)

  await result(product(customer, 'cancel_hold', { order: before.split('/').at(-1) }))
  const after = await holdCart(customer, 'lamp')
  assert.equal((await result(maker(after))).order.fee, 18737)
  const tools = await holdCart(customer, 'tools')
  assert.equal((await result(maker(tools))).order.fee, 8990)

  // A seller-specific rule beats the category rule.
  await result(commission(maker, 'propose_commission', { kind: 'product', city: '', org: 'supply', category: '', rate: '8', reason: 'Anchor seller' }))
  view = await result(checker('/commission'))
  await result(commission(checker, 'approve_commission', { rule: view.rules.find(rule => rule.state === 'proposed').id }))
  await result(product(customer, 'cancel_hold', { order: after.split('/').at(-1) }))
  const latest = await holdCart(customer, 'lamp')
  assert.equal((await result(maker(latest))).order.fee, 11992)

  // The tools order committed at 10% keeps that rate through delivery, although a seller rule (8%) now applies.
  const order = tools.split('/').at(-1)
  await result(capture(operator, order, 89900))
  const line = (await result(seller(tools))).lines[0]
  assert.equal(line.commission_bps, 1000)
  await result(product(seller, 'ship_product', { order, line: line.id, quantity: '1', reference: 'T-1' }))
  const shipment = (await result(seller(tools))).lines[0].shipments[0]
  await result(product(seller, 'deliver_product', { order, line: line.id, reference: shipment.id }))
  const journal = (await result(maker(tools))).journal
  assert.deepEqual(journal.filter(item => item.operation.startsWith('delivery')).map(item => item.amount), [80910, 8990])

  // Approving a replacement retires the rule it replaces; the catch-all default cannot be retired.
  await result(commission(maker, 'propose_commission', { ...lighting, rate: '11', reason: 'Lighting adjusted' }))
  view = await result(checker('/commission'))
  await result(commission(checker, 'approve_commission', { rule: view.rules.find(rule => rule.state === 'proposed').id }))
  view = await result(checker('/commission'))
  assert.deepEqual(view.rules.filter(rule => rule.category_id === 'lighting').map(rule => [rule.rate_bps, rule.state]).sort(),
    [[1100, 'active'], [1250, 'retired']])
  await result(commission(maker, 'retire_commission', { rule: 'default-product', reason: 'Try it' }), 409)
  assert.ok(view.history.some(item => item.action === 'retired'))

  // Retiring without replacement is maker-checker too: the request alone changes nothing.
  const active = view.rules.find(rule => rule.category_id === 'lighting' && rule.state === 'active')
  await result(commission(maker, 'approve_retirement', { rule: active.id }), 409)
  await result(commission(maker, 'retire_commission', { rule: active.id, reason: 'End of launch' }))
  await result(commission(maker, 'retire_commission', { rule: active.id, reason: 'Again' }), 409)
  await result(commission(maker, 'approve_retirement', { rule: active.id }), 403)
  assert.equal((await result(checker('/commission'))).rules.find(rule => rule.id === active.id).state, 'active')
  await result(commission(checker, 'reject_retirement', { rule: active.id }))
  await result(commission(maker, 'retire_commission', { rule: active.id, reason: 'End of launch' }))
  await result(commission(checker, 'approve_retirement', { rule: active.id }))
  view = await result(checker('/commission'))
  assert.equal(view.rules.find(rule => rule.id === active.id).state, 'retired')
  assert.deepEqual(view.history.filter(item => item.rule_id === active.id).map(item => item.action).slice(0, 4),
    ['retired', 'retirement_requested', 'retirement_rejected', 'retirement_requested'])
})

test('commission: rules and their audit cannot be rewritten in the database', async t => {
  const store = createStore(':memory:', 'k'.repeat(32))
  t.after(() => store.db.close())
  assert.throws(() => store.db.exec("UPDATE commission_rule SET rate_bps=1 WHERE id='default-product'"), /terms are fixed/)
  assert.throws(() => store.db.exec("DELETE FROM commission_rule WHERE id='default-product'"), /never deleted/)
  assert.throws(() => store.db.exec('DELETE FROM commission_event'), /append-only/)
  store.payments.open({ kind: 'sale', id: 'audit-check', city: 'bengaluru', amount: 1, currency: 'INR' })
  assert.throws(() => store.db.exec('UPDATE payment_event SET amount=1'), /append-only/)
  assert.throws(() => store.db.exec('DELETE FROM payment'), /never deleted/)
})

test('payments: product hold, failure, capture, partial refund, expiry and late capture each have their own state', async t => {
  let clock = Date.now()
  const { login, restart, dbPath } = await fixture(t, () => clock)
  const [customer, operator, seller, finance] = await Promise.all([login('customer'), login('operator'), login('seller'), login('finance')])
  const charge = async location => (await result(finance(location))).payments.find(item => item.purpose === 'charge')

  const first = await holdCart(customer, 'tools', '2')
  assert.deepEqual((await result(customer(first))).status, { order: 'awaiting_payment', fulfilment: 'not_applicable', payment: 'initiated' })
  const order = first.split('/').at(-1)
  await result(capture(operator, order, 179800))
  assert.equal((await charge(first)).state, 'captured')
  const line = (await result(seller(first))).lines[0]
  await result(product(seller, 'ship_product', { order, line: line.id, quantity: '2', reference: 'TK-2' }))
  const shipment = (await result(seller(first))).lines[0].shipments[0]
  assert.equal((await result(customer(first))).status.fulfilment, 'shipped')
  await result(product(seller, 'deliver_product', { order, line: line.id, reference: shipment.id }))
  assert.deepEqual((await result(customer(first))).status, { order: 'completed', fulfilment: 'delivered', payment: 'captured' })
  await result(product(customer, 'request_return', { order, line: line.id, quantity: '1', note: 'Changed mind' }))
  const item = (await result(seller(first))).lines[0].returns[0]
  await result(product(seller, 'inspect_return', { order, line: line.id, reference: item.id, decision: 'restock' }))
  await result(product(finance, 'refund_return', { order, line: line.id, reference: item.id }))
  const partial = await charge(first)
  assert.deepEqual([partial.state, partial.captured, partial.refunded], ['partially_refunded', 179800, 89900])
  assert.deepEqual((await result(seller(first))).payments, [])

  const failing = await holdCart(customer, 'lamp')
  await result(product(operator, 'fail_payment', { order: failing.split('/').at(-1), amount: '149900', currency: 'INR', reference: randomUUID() }))
  assert.equal((await charge(failing)).state, 'failed')

  const expiring = await holdCart(customer, 'lamp')
  clock += 600001
  assert.equal((await charge(expiring)).state, 'voided')
  await result(capture(operator, expiring.split('/').at(-1), 149900))
  const late = await charge(expiring)
  assert.deepEqual([late.state, late.refunded], ['refunded', 149900])
  const events = (await result(finance(expiring))).payments
  assert.equal(events.length, 1)
  // Startup reconciliation leaves payments written by 0.9.0 itself untouched.
  await restart()
  const db = new DatabaseSync(dbPath)
  assert.equal(db.prepare("SELECT count(*) AS n FROM payment_event WHERE source='backfill'").get().n, 0)
  db.close()
})

test('payments: service booking charge and extras refund together; booking and visit status are separate', async t => {
  const { login } = await fixture(t)
  const [customer, operator, provider, finance] = await Promise.all([login('customer'), login('operator'), login('provider'), login('finance')])
  const { location } = await result(service(customer, 'reserve', { slot: 'pilot-cleaning-a', zone: 'Indiranagar', amount: '119900' }))
  const booking = location.split('/').at(-1)
  assert.deepEqual((await result(customer(location))).status, { booking: 'tentative', visit: 'not_applicable', payment: 'initiated' })
  await result(service(operator, 'capture_payment', { booking, reference: randomUUID(), amount: '119900', currency: 'INR' }))
  await result(service(operator, 'assign', { booking }))
  await result(service(provider, 'accept', { booking }))
  await result(service(provider, 'arrive', { booking }))
  assert.deepEqual((await result(customer(location))).status, { booking: 'confirmed', visit: 'in_progress', payment: 'captured' })
  await result(service(provider, 'quote_extra', { booking, amount: '20000', note: 'Extra room' }))
  const extra = (await result(customer(location))).extras[0]
  await result(service(customer, 'decide_extra', { booking, extra: extra.id, decision: 'accepted' }))
  await result(service(operator, 'capture_payment', { booking, extra: extra.id, reference: randomUUID(), amount: '20000', currency: 'INR' }))
  await result(service(provider, 'complete', { booking, note: 'Done' }))
  let record = await result(finance(location))
  assert.equal(record.commission_bps, 1000)
  assert.deepEqual(record.payments.map(item => [item.purpose.split(':')[0], item.state]), [['charge', 'captured'], ['extra', 'captured']])
  await result(service(customer, 'support', { booking, note: 'Not satisfied' }))
  await result(service(finance, 'refund_service', { booking }))
  record = await result(finance(location))
  assert.deepEqual(record.payments.map(item => item.state), ['refunded', 'refunded'])
  assert.deepEqual(record.status, { booking: 'closed', visit: 'not_applicable', payment: 'refunded' })
})

test('pure rules: fees, rates, options and state projections', () => {
  assert.equal(feeFor(149900, 1, 1000), Math.floor(149900 / 10))
  assert.equal(feeFor(149900, 3, 1250), 18737 * 3)
  assert.equal(feeFor(99, 1, 0), 0)
  assert.equal(percentToBps('12.5'), 1250)
  assert.equal(percentToBps('0.05'), 5)
  assert.equal(percentToBps('50'), 5000)
  assert.equal(percentToBps('50.01'), null)
  assert.equal(percentToBps('-1'), null)
  assert.equal(percentToBps('1e2'), null)
  assert.equal(bpsToPercent(1250), '12.5%')
  assert.equal(bpsToPercent(1205), '12.05%')
  assert.equal(bpsToPercent(1000), '10%')
  const fail = (status, message) => { throw Object.assign(new Error(message), { status }) }
  assert.equal(parseOptions('Size=M; Colour=Black', fail), '{"Colour":"Black","Size":"M"}')
  assert.equal(parseOptions('', fail), '{}')
  assert.throws(() => parseOptions('Colour', fail), /Name=Value/)
  assert.throws(() => parseOptions('A=1;A=2', fail), /Name=Value/)
  assert.throws(() => parseOptions('A=1;B=2;C=3;D=4', fail), /at most three/)
  assert.deepEqual(productOrderStatus({ state: 'paid' }, [{ quantity: 2, shipments: [{ quantity: 1, state: 'delivered' }] }]),
    { order: 'confirmed', fulfilment: 'partially_delivered' })
  assert.deepEqual(productOrderStatus({ state: 'late_refunded' }), { order: 'cancelled', fulfilment: 'not_applicable' })
  assert.deepEqual(serviceBookingStatus({ state: 'no_show' }), { booking: 'missed', visit: 'no_show' })
  assert.deepEqual(inferProductPayment({ state: 'delivered', amount: 100 }, 40), { state: 'partially_refunded', captured: 100, refunded: 40 })
  assert.deepEqual(inferProductPayment({ state: 'expired', amount: 100 }), { state: 'voided', captured: 0, refunded: 0 })
})
