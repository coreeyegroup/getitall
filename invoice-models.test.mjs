/**
 * invoice-models.test.mjs · 0.16.0 evidence: the three invoice models (GST law per line, platform as agent, platform
 *   as reseller) selectable per city and category, fixed per order or booking at its first invoice.
 *
 * Why: each 0.16.0 claim in CHANGELOG.md must be backed by a test: who issues each document under each model, what
 *   changes in payouts and statements, the purchase invoice expected under the reseller model, scope precedence,
 *   withdrawal, the model never changing once an order is invoiced, and who may change the setting.
 * Must never: depend on network access or the order in which other test files run.
 * Dependencies: app.mjs, store.mjs, node:test.
 */
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp } from './app.mjs'
import { createStore } from './store.mjs'
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'getitall-models-'))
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
  return { login, dbPath, db: app }
}
async function result(response, status = 200) {
  const received = await response
  const payload = await received.json()
  assert.equal(received.status, status, JSON.stringify(payload))
  return payload
}
const command = (route, client, action, fields = {}) => client(route, { action, commandId: randomUUID(), ...fields })
const product = (client, action, fields) => command('/product-action', client, action, fields)
const service = (client, action, fields) => command('/service-action', client, action, fields)
const settings = (client, action, fields) => command('/settings-action', client, action, fields)

async function shippedOrder({ customer, operator, seller }, listing) {
  await result(product(customer, 'cart_item', { listing, quantity: '1' }))
  const { quote } = await result(customer('/cart'))
  const { location } = await result(product(customer, 'hold_cart', { quote, zone: 'Indiranagar', key: randomUUID() }))
  const order = location.split('/').at(-1)
  const { lines, order: purchase } = await result(customer(location))
  await result(product(operator, 'capture_payment', { order, amount: String(purchase.amount), currency: 'INR', reference: randomUUID() }))
  await result(product(seller, 'ship_product', { order, line: lines[0].id, quantity: '1', reference: 'MODEL-' + randomUUID().slice(0, 8) }))
  const [doc] = (await result(customer(location))).documents
  return { order, location, line: lines[0].id, invoice: await result(seller('/tax-document/' + doc.id)) }
}

test('goods: reseller and agent models change who invoices; payouts and statements follow', async t => {
  const { login, dbPath } = await fixture(t)
  const [customer, operator, seller, maker, checker, admin] = await Promise.all(
    ['customer', 'operator', 'seller', 'finance', 'finance-review', 'admin'].map(login))
  const people = { customer, operator, seller }
  await result(product(seller, 'edit_product', { city: 'bengaluru', org: 'supply', listing: 'lamp', units: '5', price: '149900', published: '1' }))
  await result(product(seller, 'edit_product', { city: 'bengaluru', org: 'supply', listing: 'tools', units: '5', price: '89900', published: '1' }))

  // Default: GST law per line, as before.
  const lawful = await shippedOrder(people, 'tools')
  assert.deepEqual([lawful.invoice.issuer, lawful.invoice.reason], ['org:supply', ''])

  // Only platform admins choose; bad input is refused.
  await result(settings(operator, 'set_invoice_model', { city: 'bengaluru', model: 'reseller' }), 403)
  await result(settings(admin, 'set_invoice_model', { city: 'bengaluru', model: 'broker' }), 400)
  await result(settings(admin, 'set_invoice_model', { category: 'nowhere', model: 'agent' }), 404)
  await result(settings(admin, 'set_invoice_model', { city: 'bengaluru', model: 'reseller', note: 'Platform buys and resells in Bengaluru' }))
  await result(settings(admin, 'set_invoice_model', { city: 'bengaluru', category: 'lighting', model: 'agent' }))

  // One model per order: a cart mixing items under different models is refused at checkout.
  await result(product(customer, 'cart_item', { listing: 'lamp', quantity: '1' }))
  await result(product(customer, 'cart_item', { listing: 'tools', quantity: '1' }))
  const mixed = await result(customer('/cart'))
  const refused = await result(product(customer, 'hold_cart', { quote: mixed.quote, zone: 'Indiranagar', key: randomUUID() }), 409)
  assert.match(refused.error, /different invoicing terms/)
  assert.equal((await result(customer('/cart'))).rows.length, 2, 'the cart is kept, and its stock is not held')
  await result(product(customer, 'cart_item', { listing: 'lamp', quantity: '0' }))

  // Reseller (city rule) for tools: the platform invoices the customer.
  const resold = await shippedOrder(people, 'tools')
  assert.deepEqual([resold.invoice.issuer, resold.invoice.kind], ['platform', 'tax_invoice'])
  assert.match(resold.invoice.reason, /reseller model/)
  // Agent (city + category rule, more specific) for the lamp: the seller's invoice, issued by the platform on its behalf.
  const agent = await shippedOrder(people, 'lamp')
  assert.equal(agent.invoice.issuer, 'org:supply')
  assert.match(agent.invoice.reason, /as agent on behalf of Cedar Supply/)
  assert.match(await (await customer.page('/tax-document/' + agent.invoice.id)).text(), /as agent on behalf of/)

  // Changing the rule later never changes an order already invoiced: its credit note keeps the original issuer.
  await result(settings(admin, 'set_invoice_model', { city: 'bengaluru', model: 'law' }))
  const shipment = (await result(seller(resold.location))).lines[0].shipments[0].id
  await result(product(seller, 'deliver_product', { order: resold.order, line: resold.line, reference: shipment }))
  await result(product(customer, 'request_return', { order: resold.order, line: resold.line, quantity: '1', note: 'Synthetic' }))
  const item = (await result(seller(resold.location))).lines[0].returns[0]
  await result(product(seller, 'inspect_return', { order: resold.order, line: resold.line, reference: item.id, decision: 'restock' }))
  await result(product(maker, 'refund_return', { order: resold.order, line: resold.line, reference: item.id }))
  const credit = (await result(customer(resold.location))).documents.find(doc => doc.kind === 'credit_note')
  assert.equal((await result(customer('/tax-document/' + credit.id))).issuer, 'platform')

  // Settle a reseller order that was not returned: no commission invoice, nothing kept back, and the purchase
  // invoice the platform expects from the seller equals the payout.
  await result(settings(admin, 'set_invoice_model', { city: 'bengaluru', model: 'reseller' }))
  const sold = await shippedOrder(people, 'tools')
  const delivered = (await result(seller(sold.location))).lines[0].shipments[0].id
  await result(product(seller, 'deliver_product', { order: sold.order, line: sold.line, reference: delivered }))
  await result(product(maker, 'prepare_settlement', { order: sold.order }))
  await result(product(checker, 'approve_settlement', { order: sold.order }))
  const { payout } = await result(maker(sold.location))
  assert.equal(payout.amount, 89900 - 8990, 'price less the platform margin; no TCS or TDS under the reseller model')
  const row = (await result(seller('/tax'))).statements[0]
  const statement = await result(seller('/payout-statement/' + row.id))
  assert.deepEqual([statement.model, statement.commission_document_id, statement.tcs, statement.tds, statement.eco_gst], ['reseller', null, 0, 0, 0])
  assert.equal(statement.purchase.total, payout.amount)
  assert.equal(statement.purchase.taxable + statement.purchase.cgst + statement.purchase.sgst + statement.purchase.igst, payout.amount)
  assert.deepEqual(JSON.parse(statement.purchase.lines).map(line => [line.description, line.rate_bps, line.total]), [['Tool kit', 0, 80910]],
    'Cedar Supply is not GST-registered, so it supplies the platform without GST')
  assert.match(await (await seller.page('/payout-statement/' + row.id)).text(), /Purchase invoice expected from the partner/)

  // Withdrawing the city rule falls back to the default for new orders; the lamp keeps its category rule.
  await result(settings(admin, 'set_invoice_model', { city: 'bengaluru', model: 'reseller', active: '0' }))
  assert.equal((await shippedOrder(people, 'tools')).invoice.issuer, 'org:supply')
  const settingsPage = await result(admin('/settings'))
  assert.ok(settingsPage.tax.modelHistory.length >= 5)
  assert.match(await (await admin.page('/settings')).text(), /Invoice model/)

  const store = createStore(dbPath, 'k'.repeat(32))
  try {
    assert.throws(() => store.db.prepare("UPDATE tax_subject_model SET model='law'").run(), /never changes/)
    assert.throws(() => store.db.prepare('DELETE FROM invoice_model_rule').run(), /versioned/)
    assert.throws(() => store.db.prepare('DELETE FROM reseller_purchase').run(), /never edited/)
  } finally {
    store.db.close()
  }
})

test('services: the reseller model replaces s.9(5); the agent model keeps it', async t => {
  const { login } = await fixture(t)
  const [customer, operator, provider, admin, maker, checker] = await Promise.all(
    ['customer', 'operator', 'provider', 'admin', 'finance', 'finance-review'].map(login))
  async function finishVisit(slot) {
    const { location } = await result(service(customer, 'reserve', { slot, zone: 'Indiranagar', amount: '119900' }))
    const booking = location.split('/').at(-1)
    await result(service(operator, 'capture_payment', { booking, reference: randomUUID(), amount: '119900', currency: 'INR' }))
    await result(service(operator, 'assign', { booking }))
    for (const action of ['accept', 'arrive']) await result(service(provider, action, { booking }))
    await result(service(provider, 'complete', { booking, note: 'Synthetic checklist' }))
    const [doc] = (await result(customer(location))).documents
    return { location, booking, invoice: await result(operator('/tax-document/' + doc.id)) }
  }
  // Agent: cleaning is still a s.9(5) service the platform must invoice itself (the law wins over the agent model).
  await result(settings(admin, 'set_invoice_model', { category: 'home-services', model: 'agent' }))
  const first = await finishVisit('pilot-cleaning-a')
  assert.deepEqual([first.invoice.issuer, first.invoice.flags.includes('eco_9_5'), first.invoice.reason], ['platform', true, ''])

  // Reseller: the platform sells the service itself, so there is no s.9(5) flag and nothing is kept back for it.
  await result(settings(admin, 'set_invoice_model', { category: 'cleaning', model: 'reseller' }))
  const second = await finishVisit('pilot-cleaning-c')
  assert.equal(second.invoice.issuer, 'platform')
  assert.ok(!second.invoice.flags.includes('eco_9_5'))
  assert.match(second.invoice.reason, /reseller model/)
  await result(service(maker, 'prepare_payout', { booking: second.booking }))
  await result(service(checker, 'approve_payout', { booking: second.booking }))
  const { payout } = await result(maker(second.location))
  assert.equal(payout.amount, 119900 - 11990)
  const overview = await result(provider('/tax'))
  const row = overview.statements[0]
  assert.ok(row, JSON.stringify(overview.statements))
  const statement = await result(provider('/payout-statement/' + row.id))
  assert.deepEqual([statement.model, statement.eco_gst, statement.purchase.total], ['reseller', 0, payout.amount])
})
