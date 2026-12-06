/**
 * taxes.test.mjs · 0.13.0 evidence: GST rules, invoices, bills of supply, credit notes, commission invoices and
 *   payout statements.
 *
 * Why: each 0.13.0 claim in CHANGELOG.md must be backed by a test: the rounding rule, numbering, who issues (seller,
 *   provider or platform under s.9(5)), credit notes after returns and refunds, statements with TCS and TDS,
 *   visibility, settings rejects, immutability, and no duplicates when the documents are rebuilt at start.
 * Must never: depend on network access, real tax identifiers, or the order in which other test files run.
 * Dependencies: app.mjs, store.mjs, taxes.mjs, partner-support.test.mjs, node:test.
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
import { financialYear, percentToBps, splitHeads, splitInclusive } from './taxes.mjs'
import { partnerCommand, syntheticGstin } from './partner-support.test.mjs'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'getitall-taxes-'))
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
const fy = financialYear(Date.now()).code

test('tax arithmetic: inclusive split, rounding, heads, financial year and percentages', () => {
  assert.deepEqual(splitInclusive(11800, 1800), { taxable: 10000, tax: 1800 })
  assert.deepEqual(splitInclusive(179800, 1800), { taxable: 152373, tax: 27427 }, '152372.88 rounds up')
  assert.deepEqual(splitInclusive(5, 1800), { taxable: 4, tax: 1 }, '4.237 rounds down')
  assert.deepEqual(splitInclusive(1000, 0), { taxable: 1000, tax: 0 })
  assert.deepEqual(splitHeads(27427, true), { cgst: 13713, sgst: 13714, igst: 0 })
  assert.deepEqual(splitHeads(27427, false), { cgst: 0, sgst: 0, igst: 27427 })
  // 31 March 23:59 India time is still the old year; 1 April 00:00 India time starts the next.
  assert.equal(financialYear(Date.UTC(2027, 2, 31, 18, 29)).label, '2026-27')
  assert.equal(financialYear(Date.UTC(2027, 2, 31, 18, 30)).label, '2027-28')
  assert.equal(financialYear(Date.UTC(2027, 2, 31, 18, 30)).code, '2728')
  assert.equal(percentToBps('18', 4000), 1800)
  assert.equal(percentToBps('0.5', 500), 50)
  assert.equal(percentToBps('0.25', 500), 25)
  assert.equal(percentToBps('41', 4000), null)
  assert.equal(percentToBps('1.234', 4000), null)
})

test('goods: the distributor invoices at first shipment, credits returns, and the payout gets a statement', async t => {
  const { login, dbPath } = await fixture(t)
  const [customer, operator, seller, outsider, otherCustomer, maker, checker] = await Promise.all([
    login('customer'), login('operator'), login('seller'), login('seller-two'), login('customer-two'), login('finance'), login('finance-review')])
  await result(product(customer, 'cart_item', { listing: 'tools', quantity: '2' }))
  await result(product(customer, 'cart_item', { listing: 'lamp', quantity: '1' }))
  const { quote } = await result(customer('/cart'))
  const { location } = await result(product(customer, 'hold_cart', { quote, zone: 'Indiranagar', key: randomUUID() }))
  const order = location.split('/').at(-1)
  const { lines, order: purchase } = await result(customer(location))
  const tools = lines.find(item => item.listing_id === 'tools').id
  const lamp = lines.find(item => item.listing_id === 'lamp').id
  await result(product(operator, 'capture_payment', { order, amount: String(purchase.amount), currency: 'INR', reference: randomUUID() }))
  assert.deepEqual((await result(customer(location))).documents, [], 'no invoice before goods ship')

  await result(product(seller, 'ship_product', { order, line: tools, quantity: '2', reference: 'TAX-TOOLS' }))
  const { documents } = await result(customer(location))
  assert.equal(documents.length, 1)
  assert.equal(documents[0].number, `INV/${fy}/000001`)
  const invoice = await result(customer('/tax-document/' + documents[0].id))
  assert.equal(invoice.kind, 'tax_invoice')
  assert.equal(invoice.issuer, 'org:supply')
  assert.deepEqual(invoice.flags, [], 'customers do not see data-quality flags')
  assert.deepEqual((await result(seller('/tax-document/' + documents[0].id))).flags, ['issuer_gstin_missing', 'issuer_profile_missing'],
    'Cedar Supply has no business profile yet: GST charged, flagged for the issuer')
  assert.deepEqual(invoice.lines.map(line => [line.hsn_sac, line.quantity, line.rate_bps, line.taxable, line.cgst, line.sgst, line.igst, line.total]), [
    ['9405', 1, 1800, 127034, 11433, 11433, 0, 149900],
    ['8205', 2, 1800, 152373, 13713, 13714, 0, 179800],
  ])
  assert.equal(invoice.total, purchase.amount)
  assert.equal(invoice.taxable + invoice.cgst + invoice.sgst + invoice.igst, invoice.total)
  await result(outsider('/tax-document/' + invoice.id), 404)
  await result(otherCustomer('/tax-document/' + invoice.id), 404)
  await result(operator('/tax-document/' + invoice.id))
  const html = await (await customer.page('/tax-document/' + invoice.id)).text()
  assert.match(html, /Tax invoice INV\//)
  assert.match(html, /HSN\/SAC/)

  // A second shipment does not issue a second invoice.
  await result(product(seller, 'ship_product', { order, line: lamp, quantity: '1', reference: 'TAX-LAMP' }))
  for (const line of (await result(seller(location))).lines) {
    for (const shipment of line.shipments) await result(product(seller, 'deliver_product', { order, line: line.id, reference: shipment.id }))
  }
  assert.equal((await result(customer(location))).documents.length, 1)

  // A refunded return gets a credit note for that line only.
  await result(product(customer, 'request_return', { order, line: tools, quantity: '1', note: 'Synthetic return' }))
  const item = (await result(seller(location))).lines.find(line => line.id === tools).returns[0]
  await result(product(seller, 'inspect_return', { order, line: tools, reference: item.id, decision: 'restock' }))
  await result(product(maker, 'refund_return', { order, line: tools, reference: item.id }))
  const credit = (await result(customer(location))).documents.find(doc => doc.kind === 'credit_note')
  assert.equal(credit.number, `CRN/${fy}/000001`)
  const note = await result(customer('/tax-document/' + credit.id))
  assert.equal(note.original.number, invoice.number)
  assert.deepEqual(note.lines.map(line => [line.description, line.quantity, line.taxable, line.cgst + line.sgst, line.total]),
    [['Return: Tool kit', 1, 76186, 13714, 89900]])

  // Settlement: one statement and one commission invoice to the partner (never shown to the customer).
  await result(product(maker, 'prepare_settlement', { order }))
  await result(product(checker, 'approve_settlement', { order }))
  const overview = await result(seller('/tax'))
  assert.equal(overview.statements.length, 1)
  const statement = await result(seller('/payout-statement/' + overview.statements[0].id))
  assert.equal(statement.number, `PST/${fy}/000001`)
  assert.deepEqual([statement.sales, statement.refunds, statement.commission, statement.payout], [329700, 89900, 23980, 215617])
  assert.equal(statement.sales - statement.refunds - statement.commission - statement.tcs - statement.tds - statement.eco_gst, statement.payout,
    'the statement adds up to the payout, with statutory amounts kept back (0.15.0, DEC-25)')
  assert.equal(statement.tcs, 0, 'no TCS for a supplier not known to be GST-registered')
  assert.equal(statement.tds, 203, '0.1% of taxable value net of returns (203,221 paise)')
  assert.equal(statement.commissionInvoice.number, `COM/${fy}/000001`)
  assert.deepEqual([statement.commissionInvoice.taxable, statement.commissionInvoice.cgst, statement.commissionInvoice.sgst], [20322, 1829, 1829])
  await result(customer('/tax-document/' + statement.commission_document_id), 404)
  await result(customer('/payout-statement/' + statement.id), 404)
  assert.ok(!(await result(customer(location))).documents.some(doc => doc.kind === 'commission_invoice'))

  // Documents are immutable, and rebuilding at start issues nothing twice.
  const store = createStore(dbPath, 'k'.repeat(32))
  try {
    assert.throws(() => store.db.prepare('UPDATE tax_document SET total=1 WHERE id=?').run(invoice.id), /immutable/)
    assert.throws(() => store.db.prepare('DELETE FROM tax_document_line WHERE document_id=?').run(invoice.id), /never deleted/)
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM tax_document').get().n, 3)
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM payout_statement').get().n, 1)
  } finally {
    store.db.close()
  }
})

test('services: platform invoices s.9(5) work for an unregistered provider; a registered provider invoices itself', async t => {
  const { login } = await fixture(t)
  const [customer, operator, provider, trust, maker, checker, admin, seller] = await Promise.all([
    login('customer'), login('operator'), login('provider'), login('trust'), login('finance'), login('finance-review'), login('admin'), login('seller')])
  async function finishVisit(slot) {
    const { location } = await result(service(customer, 'reserve', { slot, zone: 'Indiranagar', amount: '119900' }))
    const booking = location.split('/').at(-1)
    await result(service(operator, 'capture_payment', { booking, reference: randomUUID(), amount: '119900', currency: 'INR' }))
    await result(service(operator, 'assign', { booking }))
    for (const action of ['accept', 'arrive']) await result(service(provider, action, { booking }))
    assert.deepEqual((await result(customer(location))).documents, [], 'no invoice before the work is done')
    await result(service(provider, 'complete', { booking, note: 'Synthetic checklist' }))
    return { location, booking }
  }

  // Fieldworks has no GST registration on file, and cleaning is a s.9(5) category: the platform invoices.
  const first = await finishVisit('pilot-cleaning-a')
  const [doc] = (await result(customer(first.location))).documents
  const invoice = await result(customer('/tax-document/' + doc.id))
  assert.equal(invoice.issuer, 'platform')
  assert.deepEqual(invoice.flags, ['eco_9_5'])
  assert.deepEqual((await result(operator('/tax-document/' + doc.id))).flags, ['eco_9_5', 'platform_gstin_missing'])
  assert.deepEqual([invoice.taxable, invoice.cgst, invoice.sgst, invoice.lines[0].hsn_sac], [101610, 9145, 9145, '9985'])
  assert.match(await (await customer.page('/tax-document/' + doc.id)).text(), /section 9\(5\)/)
  // A full refund after the work is a full credit note.
  await result(service(customer, 'support', { booking: first.booking, note: 'Synthetic complaint' }))
  await result(service(maker, 'refund_service', { booking: first.booking }))
  const credit = (await result(customer(first.location))).documents.find(item => item.kind === 'credit_note')
  assert.equal(credit.total, 119900)

  // Settings: only platform admins; rates validated; s.9(5) only for services.
  await result(settings(operator, 'set_tax_rule', { category: 'cleaning', hsn_sac: '9985', rate: '5', liability: 'supplier' }), 403)
  await result(settings(admin, 'set_tax_rule', { category: 'cleaning', hsn_sac: '99', rate: '5', liability: 'supplier' }), 400)
  await result(settings(admin, 'set_tax_rule', { category: 'cleaning', hsn_sac: '9985', rate: '50', liability: 'supplier' }), 400)
  await result(settings(admin, 'set_tax_rule', { category: 'lighting', hsn_sac: '9405', rate: '18', liability: 'eco_9_5' }), 400)
  await result(settings(admin, 'set_tax_profile', { legal_name: 'Get It All', gstin: syntheticGstin('AAACG1234Q', '27'), state_code: '29',
    address: 'Synthetic', commission_sac: '998599', commission_gst: '18', tcs: '0.5', tds: '0.1' }), 400)
  await result(settings(admin, 'set_tax_profile', { legal_name: 'Get It All', gstin: syntheticGstin('AAACG1234Q'), state_code: '29',
    address: 'Synthetic', commission_sac: '998599', commission_gst: '18', tcs: '0.5', tds: '0.1' }))
  assert.equal((await result(admin('/settings'))).tax.profile.version, 2)
  // The first invoice keeps the values it was issued with.
  assert.equal((await result(customer('/tax-document/' + doc.id))).issuer_gstin, null)

  // Once the provider is GST-registered (and in another state), it invoices; inter-state means IGST.
  const pan = 'AAAFF1234K'
  await result(partnerCommand(provider, 'save_profile', { org: 'field', legal_name: 'Fieldworks Home Services', business_type: 'partnership', pan,
    gst_status: 'registered', gstin: syntheticGstin(pan, '33'), state_code: '33', address: 'Synthetic, Chennai', phone: '9000000002' }))
  const second = await finishVisit('pilot-cleaning-c')
  const own = await result(customer('/tax-document/' + (await result(customer(second.location))).documents[0].id))
  assert.equal(own.issuer, 'org:field')
  assert.equal(own.issuer_gstin, syntheticGstin(pan, '33'))
  assert.deepEqual([own.cgst, own.sgst, own.igst], [0, 0, 18290])
  await result(service(maker, 'prepare_payout', { booking: second.booking }))
  await result(service(checker, 'approve_payout', { booking: second.booking }))
  const row = (await result(provider('/tax'))).statements[0]
  const statement = await result(provider('/payout-statement/' + row.id))
  assert.equal(statement.tcs, 508, '0.5% of 101,610 paise taxable value')
  assert.equal(statement.eco_gst, 0)
  const commission = await result(provider('/tax-document/' + statement.commission_document_id))
  assert.equal(commission.recipient_gstin, syntheticGstin(pan, '33'))
  assert.equal(commission.issuer_gstin, syntheticGstin('AAACG1234Q'))
  assert.ok(commission.igst > 0 && commission.cgst === 0, 'commission from Karnataka to a Tamil Nadu partner is inter-state')
  await result(seller('/payout-statement/' + row.id), 404)
  // Finance sees what needs attention.
  const issues = (await result(maker('/tax'))).issues
  assert.ok(issues.some(item => item.flags.includes('platform_gstin_missing')))
  await result(trust('/tax'))
})

test('review fixes: unit-by-unit returns reverse the line exactly; extras paid in a rework get a supplementary invoice', async t => {
  const { login } = await fixture(t)
  const [customer, operator, seller, provider, maker, checker] = await Promise.all([
    login('customer'), login('operator'), login('seller'), login('provider'), login('finance'), login('finance-review')])

  // Two tool kits on one line, returned one at a time: the two credit notes add up to the invoice line to the paisa.
  await result(product(customer, 'cart_item', { listing: 'tools', quantity: '2' }))
  const { quote } = await result(customer('/cart'))
  const { location } = await result(product(customer, 'hold_cart', { quote, zone: 'Indiranagar', key: randomUUID() }))
  const order = location.split('/').at(-1)
  const { lines, order: purchase } = await result(customer(location))
  const line = lines[0].id
  await result(product(operator, 'capture_payment', { order, amount: String(purchase.amount), currency: 'INR', reference: randomUUID() }))
  await result(product(seller, 'ship_product', { order, line, quantity: '2', reference: 'UNIT-RETURNS' }))
  const shipment = (await result(seller(location))).lines[0].shipments[0]
  await result(product(seller, 'deliver_product', { order, line, reference: shipment.id }))
  for (let round = 0; round < 2; round += 1) {
    await result(product(customer, 'request_return', { order, line, quantity: '1', note: 'Synthetic return ' + round }))
    const item = (await result(seller(location))).lines[0].returns.find(entry => entry.state === 'requested')
    await result(product(seller, 'inspect_return', { order, line, reference: item.id, decision: 'restock' }))
    await result(product(maker, 'refund_return', { order, line, reference: item.id }))
  }
  const docs = await Promise.all((await result(customer(location))).documents.map(doc => result(customer('/tax-document/' + doc.id))))
  const invoice = docs.find(doc => doc.kind === 'tax_invoice')
  const credits = docs.filter(doc => doc.kind === 'credit_note')
  assert.equal(credits.length, 2)
  for (const head of ['taxable', 'cgst', 'sgst', 'igst', 'total']) {
    assert.equal(credits.reduce((total, doc) => total + doc[head], 0), invoice[head], head + ' fully reversed')
  }

  // A rework visit with an extra: the extra gets its own invoice, and the statement still adds up to the payout.
  const booked = await result(service(customer, 'reserve', { slot: 'pilot-cleaning-a', zone: 'Indiranagar', amount: '119900' }))
  const booking = booked.location.split('/').at(-1)
  await result(service(operator, 'capture_payment', { booking, reference: randomUUID(), amount: '119900', currency: 'INR' }))
  await result(service(operator, 'assign', { booking }))
  for (const action of ['accept', 'arrive']) await result(service(provider, action, { booking }))
  await result(service(provider, 'complete', { booking, note: 'First visit' }))
  await result(service(customer, 'support', { booking, note: 'Synthetic: job incomplete' }))
  await result(service(customer, 'accept_rework_slot', { booking, slot: 'pilot-cleaning-c' }))
  await result(service(operator, 'rework', { booking, slot: 'pilot-cleaning-c' }))
  await result(service(operator, 'assign', { booking }))
  for (const action of ['accept', 'arrive']) await result(service(provider, action, { booking }))
  await result(service(provider, 'quote_extra', { booking, amount: '11800', note: 'Synthetic part' }))
  const { extras } = await result(customer(booked.location))
  await result(service(customer, 'decide_extra', { booking, extra: extras[0].id, decision: 'accepted' }))
  await result(service(operator, 'capture_payment', { booking, extra: extras[0].id, amount: '11800', reference: randomUUID(), currency: 'INR' }))
  await result(service(provider, 'complete', { booking, note: 'Rework done' }))
  const invoices = (await result(customer(booked.location))).documents.filter(doc => doc.kind === 'tax_invoice')
  assert.deepEqual(invoices.map(doc => doc.total), [119900, 11800])
  const supplement = await result(customer('/tax-document/' + invoices[1].id))
  assert.deepEqual([supplement.reason, supplement.lines[0].source_kind, supplement.taxable], ['Supplementary invoice for extras', 'service_extra', 10000])
  const { issues } = await result(operator(booked.location))
  for (const issue of issues.filter(item => item.state === 'open')) await result(service(operator, 'resolve_issue', { booking, issue: issue.id, note: 'Reworked' }))
  await result(service(maker, 'prepare_payout', { booking }))
  await result(service(checker, 'approve_payout', { booking }))
  const row = (await result(maker('/tax'))).statements.find(item => item.subject_kind === 'service_booking')
  const statement = await result(maker('/payout-statement/' + row.id))
  assert.equal(statement.sales, 131700)
  assert.equal(statement.sales - statement.refunds - statement.commission - statement.tcs - statement.tds - statement.eco_gst, statement.payout)
})
