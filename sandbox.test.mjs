import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rename, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.mjs'
import { verifyPartner } from './partner-support.test.mjs'

async function fixture(t, now) {
  const directory = await mkdtemp(join(tmpdir(), 'getitall-test-'))
  const dbPath = join(directory, 'sandbox.sqlite')
  const accessCode = randomBytes(20).toString('hex')
  const apps = []
  t.after(async () => {
    await Promise.all(apps.map(app => new Promise(resolve => app.close(resolve))))
    await rm(directory, { recursive: true, force: true })
  })
  async function start(path = dbPath, code = accessCode) {
    const app = createApp('test', { dbPath: path, accessCode: code, now })
    apps.push(app)
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    return 'http://127.0.0.1:' + app.address().port
  }
  const base = await start()
  const api = (path, options) => fetch(base + '/api/v1' + path, options)
  async function login(actor, host = base) {
    const auth = await fetch(host + '/api/v1/sign-in', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ actor, code: accessCode }),
    })
    assert.equal(auth.status, 200)
    const cookie = auth.headers.get('set-cookie')
    assert.match(cookie, /HttpOnly; SameSite=Strict/)
    const { csrf } = await auth.json()
    const client = (path, fields) => fetch(host + '/api/v1' + path, {
      method: fields ? 'POST' : 'GET',
      headers: { cookie: cookie.split(';')[0], 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: fields ? JSON.stringify(fields) : undefined,
    })
    client.upload = form => fetch(host + '/api/v1/partner-document', { method: 'POST', headers: { cookie: cookie.split(';')[0], 'x-csrf-token': csrf }, body: form })
    return client
  }
  return { api, base, dbPath, directory, start, login, accessCode }
}

const order = (listing, amount, zone = 'Indiranagar') => ({ listing, expectedPrice: String(amount), key: randomUUID(), zone })
async function result(response, status = 200) {
  const received = await response
  const payload = await received.json()
  assert.equal(received.status, status, JSON.stringify(payload))
  return payload
}
const act = (client, id, action, extra) => client('/action', { id, action, ...extra })

test('product: final unit, duplicate retry, fulfillment, settlement and reconciliation', async t => {
  const { login, start, dbPath } = await fixture(t)
  const secondApp = await start(dbPath)
  const [customer, other, seller, wrongSeller, finance] = await Promise.all([
    login('customer'), login('customer-two', secondApp), login('seller'), login('seller-two'), login('finance'),
  ])
  const commands = [order('lamp', 149900), order('lamp', 149900)]
  const responses = await Promise.all([customer('/checkout', commands[0]), other('/checkout', commands[1])])
  assert.deepEqual(responses.map(item => item.status).sort(), [200, 409])
  const winner = responses[0].ok ? customer : other
  const loser = responses[0].ok ? other : customer
  const { id } = await responses.find(item => item.ok).json()
  const retry = commands[responses.findIndex(item => item.ok)]
  assert.equal((await result(winner('/checkout', retry))).id, id)
  await result(winner('/checkout', { ...retry, listing: 'tools' }), 409)
  await result(loser('/activity/' + id), 404)
  await result(wrongSeller('/activity/' + id), 404)
  assert.deepEqual((await result(wrongSeller('/workspace'))).transactions, [])
  assert.equal((await result(seller('/workspace'))).transactions[0].id, id)
  await result(act(seller, id, 'deliver', { note: 'Demo delivered' }), 409)
  await result(act(seller, id, 'pack'))
  await result(act(seller, id, 'ship'))
  await result(act(seller, id, 'deliver', { note: 'Demo delivered' }))
  await result(act(seller, id, 'payout'), 403)
  await result(act(finance, id, 'payout'))
  await result(act(finance, id, 'payout'), 409)
  await result(act(finance, id, 'reconcile'))
  const record = await result(finance('/activity/' + id))
  assert.equal(record.sale.state, 'reconciled')
  assert.deepEqual(record.timeline.map(event => event.action), ['paid', 'pack', 'ship', 'deliver', 'payout', 'reconcile'])
  assert.equal(record.report.amount, 134910)
  const balances = {}
  for (const line of record.journal) {
    balances[line.debit] = (balances[line.debit] ?? 0) + line.minor
    balances[line.credit] = (balances[line.credit] ?? 0) - line.minor
  }
  assert.deepEqual(balances, { sandbox_clearing: 14990, customer_funds: 0, partner_payable: 0, commission: -14990 })
  assert.equal((await result(winner('/activity/' + id))).journal.length, 0)
})

test('service: simultaneous claims, decline and reassignment, city pause and finance mismatch', async t => {
  const { login, api, dbPath } = await fixture(t)
  const [customer, other, operator, otherCity, provider, finance] = await Promise.all([
    login('customer'), login('customer-two'), login('operator'), login('operator-two'), login('provider'), login('finance'),
  ])
  const claims = await Promise.all([customer('/checkout', order('setup', 79900)), other('/checkout', order('setup', 79900))])
  assert.deepEqual(claims.map(item => item.status).sort(), [200, 409])
  const { id } = await claims.find(item => item.ok).json()
  await result(provider('/activity/' + id), 404)
  await result(otherCity('/activity/' + id), 404)
  await result(otherCity('/city', { city: 'bengaluru', enabled: '0' }), 403)
  await result(operator('/city', { city: 'bengaluru', enabled: '0' }))
  assert.deepEqual((await result(api('/services?city=bengaluru'))).listings, [])
  await result(customer('/checkout', order('cleaning', 119900)), 409)
  await result(act(operator, id, 'assign', { assignee: 'seller' }), 400)
  await result(act(operator, id, 'assign', { assignee: 'provider' }))
  await result(act(provider, id, 'decline'))
  await result(provider('/activity/' + id), 404)
  await result(act(operator, id, 'assign', { assignee: 'provider' }))
  await result(act(provider, id, 'accept'))
  await result(act(provider, id, 'arrive'))
  await result(act(provider, id, 'complete', { note: 'Synthetic checklist completed' }))
  await result(act(finance, id, 'payout'))
  const db = new DatabaseSync(dbPath)
  db.prepare('UPDATE sandbox_report SET amount=amount+1 WHERE sale_id=?').run(id)
  db.close()
  await result(act(finance, id, 'reconcile'), 409)
  const mismatch = await result(finance('/activity/' + id))
  assert.equal(mismatch.sale.state, 'paid_out')
  assert.ok(mismatch.timeline.some(item => item.action === 'reconciliation_mismatch'))
  assert.deepEqual((await result(api('/products?city=mysuru'))).listings, [])
  await result(otherCity('/city', { city: 'mysuru', enabled: '1' }), 409)
  assert.deepEqual((await result(api('/products?city=mysuru'))).listings, [])
})

test('price and zone guards, checkout replay, cancellation, full refund and access revocation', async t => {
  const { login, api, dbPath } = await fixture(t)
  const [customer, seller, finance] = await Promise.all([login('customer'), login('seller'), login('finance')])
  await result(customer('/checkout', order('tools', 89901)), 409)
  await result(customer('/checkout', order('tools', 89900, 'Vijayanagar')), 409)
  const request = order('tools', 89900)
  const { id } = await result(customer('/checkout', request))
  assert.equal((await result(customer('/checkout', request))).id, id)
  await result(act(customer, id, 'cancel'))
  assert.equal((await result(api('/listing/tools'))).units, 2)
  assert.equal((await result(finance('/activity/' + id))).sale.state, 'refunded')
  const second = await result(customer('/checkout', order('tools', 89900)))
  for (const action of ['pack', 'ship', 'deliver']) await result(act(seller, second.id, action, { note: 'Demo evidence' }))
  await result(act(customer, second.id, 'request_refund'))
  await result(act(finance, second.id, 'payout'), 409)
  await result(act(finance, second.id, 'approve_refund'))
  const record = await result(finance('/activity/' + second.id))
  assert.equal(record.sale.state, 'refunded')
  assert.equal(record.journal.filter(line => line.action === 'refund').reduce((total, line) => total + line.minor, 0), 89900)
  assert.equal((await result(api('/listing/tools'))).units, 1)
  const db = new DatabaseSync(dbPath)
  db.prepare("DELETE FROM grant_scope WHERE actor_id='seller'").run()
  db.close()
  await result(seller('/activity/' + second.id), 404)
  assert.deepEqual((await result(seller('/workspace'))).transactions, [])
})

test('rejects cross-site, forged, unauthenticated and malformed commands', async t => {
  const { api, base, login, accessCode } = await fixture(t)
  await result(api('/activity'), 401)
  await result(api('/sign-in', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://example.com' },
    body: JSON.stringify({ actor: 'customer', code: accessCode }) }), 403)
  const signIn = await api('/sign-in', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ actor: 'customer', code: accessCode }) })
  const cookie = signIn.headers.get('set-cookie').split(';')[0]
  await result(fetch(base + '/api/v1/checkout', { method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(order('tools', 89900)) }), 403)
  const customer = await login('customer')
  await result(customer('/checkout', { ...order('tools', 89900), zone: {} }), 400)
  await result(customer('/checkout', { ...order('tools', 89900), zone: 'a'.repeat(9000) }), 413)
  await result(customer('/sign-out', {}))
  await result(customer('/workspace'), 401)
})

test('snapshot and restore to a separate database preserve an in-flight order and clear old sessions', async t => {
  const { login, dbPath, directory, start } = await fixture(t)
  const customer = await login('customer')
  const { id } = await result(customer('/checkout', order('lamp', 149900)))
  const snapshot = join(directory, 'snapshot.sqlite')
  const restored = join(directory, 'restored.sqlite')
  for (const [mode, from, to] of [['snapshot', dbPath, snapshot], ['restore', snapshot, restored]]) {
    const receipt = JSON.parse(execFileSync(process.execPath, ['backup.mjs', mode, from, to], { encoding: 'utf8' }))
    assert.deepEqual(receipt, { mode, integrity: 'ok', sales: 1, audit: 1, journal: 1, product_orders: 0, service_bookings: 0, payments: 1, migrations: 15, managed_cities: 1 })
  }
  const duplicate = spawnSync(process.execPath, ['backup.mjs', 'restore', snapshot, restored], { encoding: 'utf8' })
  assert.equal(duplicate.status, 1)
  assert.match(duplicate.stderr, /EEXIST/)
  const copy = new DatabaseSync(restored)
  assert.equal(copy.prepare('SELECT count(*) as total FROM session').get().total, 0)
  copy.close()
  const host = await start(restored)
  const seller = await login('seller', host)
  await result(act(seller, id, 'pack'))
  assert.equal((await result(seller('/activity/' + id))).sale.state, 'packed')
  assert.equal((await result(customer('/activity/' + id))).sale.state, 'paid')
})

test('HTML forms carry both journeys through customer and staff handoffs', async t => {
  const { base, accessCode } = await fixture(t)
  const client = () => {
    let cookie
    return async (path, fields) => {
      const response = await fetch(base + path, {
        redirect: 'manual',
        method: fields ? 'POST' : 'GET',
        headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/x-www-form-urlencoded' },
        body: fields ? new URLSearchParams(fields) : undefined,
      })
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0]
      return { status: response.status, html: await response.text(), next: response.headers.get('location') }
    }
  }
  const customer = client()
  const staff = client()
  const signIn = async (session, actor) => {
    assert.equal((await session('/sign-in', { actor, code: accessCode })).next, '/dashboard')
  }
  function hidden(html) {
    return Object.fromEntries(Array.from(html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g))
      .map(([, key, value]) => [key, value]))
  }
  async function checkout(listing, text) {
    const offer = await customer('/listing/' + listing)
    assert.match(offer.html, new RegExp(text))
    const checkedOut = await customer('/checkout', { ...hidden(offer.html), zone: 'Indiranagar' })
    assert.equal(checkedOut.status, 303, checkedOut.html)
    assert.match(checkedOut.next, /^\/activity\//)
    return checkedOut.next
  }
  async function command(path, action, fields) {
    const detail = await staff(path)
    assert.equal(detail.status, 200, detail.html)
    const forms = detail.html.match(/<form method="post" action="\/action">[\s\S]*?<\/form>/g) ?? []
    const commandFields = forms.map(hidden).find(item => item.action === action)
    assert.ok(commandFields, 'Missing form for ' + action)
    const response = await staff('/action', { ...commandFields, ...fields })
    assert.equal(response.next, path, response.html)
  }
  await signIn(customer, 'customer')
  async function pilotForm(client, path, action, fields, endpoint = '/product-action') {
    const detail = await client(path)
    assert.equal(detail.status, 200, detail.html)
    const forms = (detail.html.match(/<form [\s\S]*?<\/form>/g) ?? []).filter(html => html.startsWith('<form method="post" action="' + endpoint + '">'))
    const commandFields = forms.map(hidden).find(item => item.action === action)
    assert.ok(commandFields, 'Missing form for ' + action)
    const response = await client(endpoint, { ...commandFields, ...fields })
    assert.equal(response.status, 303, response.html)
    return response.next
  }
  assert.equal(await pilotForm(customer, '/listing/lamp', 'cart_item', { quantity: '1' }), '/cart')
  const product = await pilotForm(customer, '/cart', 'hold_cart', { zone: 'Indiranagar' })
  assert.match(product, /^\/product-orders\//)
  await signIn(staff, 'operator')
  await pilotForm(staff, product, 'capture_payment')
  await signIn(staff, 'seller')
  await pilotForm(staff, product, 'ship_product', { quantity: '1', reference: 'FORM-LAMP' })
  await pilotForm(staff, product, 'deliver_product')
  await signIn(staff, 'finance')
  await pilotForm(staff, product, 'prepare_settlement')
  await signIn(staff, 'finance-review')
  await pilotForm(staff, product, 'approve_settlement')
  const expected = (await staff(product)).html.match(/Expected report: (demo-[a-f0-9-]+) · .*?\((\d+) paise\)/)
  assert.ok(expected)
  // 149,900 less 10% commission (134,910) less TDS kept back (DEC-25).
  assert.equal(Number(expected[2]), 134910 - 127)
  await pilotForm(staff, product, 'match_settlement', { reference: expected[1], amount: expected[2], currency: 'INR' })
  assert.match((await customer(product)).html, /reconciled/)
  const service = await checkout('setup', 'Book with simulated payment')
  assert.match((await customer(service)).html, /Awaiting assignment/)
  await signIn(staff, 'operator')
  await command(service, 'assign', { assignee: 'provider' })
  await signIn(staff, 'provider')
  assert.match((await staff('/workspace')).html, /Service jobs/)
  await command(service, 'accept')
  await command(service, 'arrive')
  await command(service, 'complete', { note: 'Demo service checklist complete' })
  await signIn(staff, 'finance')
  await command(service, 'payout')
  await command(service, 'reconcile')
  const history = (await customer('/activity')).html
  assert.match(history, /Product workspace/)
  assert.match(history, /Appliance setup/)
  assert.match((await customer(service)).html, /Reconciled/)

  const serviceForm = (client, path, action, fields) => pilotForm(client, path, action, fields, '/service-action')
  const booking = await serviceForm(customer, '/listing/pilot-cleaning-c', 'reserve', { zone: 'Indiranagar' })
  assert.match(booking, /^\/service-bookings\//)
  await signIn(staff, 'operator')
  await serviceForm(staff, booking, 'capture_payment')
  await serviceForm(staff, booking, 'assign')
  await signIn(staff, 'provider')
  await serviceForm(staff, booking, 'accept')
  await serviceForm(staff, booking, 'arrive')
  await serviceForm(staff, booking, 'complete', { note: 'Synthetic visit checklist' })
  await signIn(staff, 'finance')
  await serviceForm(staff, booking, 'prepare_payout')
  await signIn(staff, 'finance-review')
  await serviceForm(staff, booking, 'approve_payout')
  const serviceReport = (await staff(booking)).html.match(/Expected report: (service-[a-f0-9-]+) · (\d+) paise/)
  assert.ok(serviceReport)
  // 119,900 less 10% commission (107,910) less what is kept back (DEC-25).
  assert.ok(Number(serviceReport[2]) < 107910)
  await serviceForm(staff, booking, 'reconcile_payout', { reference: serviceReport[1], amount: serviceReport[2], currency: 'INR' })
  assert.match((await customer(booking)).html, /reconciled/)
})

test('expired appointments and overlapping bookings for one provider pool are rejected', async t => {
  const { login, api, dbPath } = await fixture(t)
  const customer = await login('customer')
  const db = new DatabaseSync(dbPath)
  t.after(() => db.close())
  db.exec(`UPDATE listing SET slot_start='2001-01-01T04:30:00.000Z', slot_end='2001-01-01T05:30:00.000Z'
    WHERE id='cleaning'`)
  await result(api('/listing/cleaning'), 404)
  await result(customer('/checkout', order('cleaning', 119900)), 409)
  db.exec(`UPDATE listing SET slot_start=(SELECT slot_start FROM listing WHERE id='setup'),
    slot_end=(SELECT slot_end FROM listing WHERE id='setup') WHERE id='cleaning'`)
  const first = await result(customer('/checkout', order('setup', 79900)))
  assert.equal((await result(api('/listing/cleaning'))).available, 0)
  await result(customer('/checkout', order('cleaning', 119900)), 409)
  await result(act(customer, first.id, 'cancel'))
  assert.equal((await result(api('/listing/cleaning'))).available, 1)
  await result(customer('/checkout', order('cleaning', 119900)))
})

test('packaged Ubuntu launcher preserves state across restart and invalidates sessions on code rotation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'getitall-release-'))
  const stage = join(directory, 'stage')
  const release = join(directory, 'release')
  const repository = fileURLToPath(new URL('./', import.meta.url))
  const revision = '1'.repeat(40)
  const accessCode = randomBytes(24).toString('hex')
  const servers = new Set()
  async function stop(child) {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    child.kill()
    await exited
  }
  t.after(async () => {
    await Promise.all([...servers].map(stop))
    await rm(directory, { recursive: true, force: true })
  })
  execFileSync('bash', [join(repository, 'ops/package.sh'), repository, stage, release, process.execPath, revision])
  await rename(stage, release)

  async function start(code) {
    const reservePort = createServer().listen(0, '127.0.0.1')
    await once(reservePort, 'listening')
    const port = reservePort.address().port
    await new Promise(resolve => reservePort.close(resolve))
    const url = 'http://127.0.0.1:' + port
    const processEnv = { ...process.env, STATE_DIRECTORY: join(directory, 'state'), GETITALL_PORT: String(port), GETITALL_ACCESS_CODE: code }
    const child = spawn(join(release, 'start'), [], { env: processEnv, stdio: ['ignore', 'ignore', 'pipe'] })
    servers.add(child)
    let errors = ''
    let spawnError
    child.on('error', error => { spawnError = error })
    child.stderr.on('data', data => { errors += data })
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (spawnError) throw spawnError
      assert.equal(child.exitCode, null, errors)
      const response = await fetch(url + '/health').catch(() => null)
      if (response?.ok) {
        const health = await response.json()
        assert.equal(health.revision, revision)
        assert.equal(health.version, readFileSync(new URL('./VERSION', import.meta.url), 'utf8').trim())
        return { url, child }
      }
      await delay(50)
    }
    assert.fail('Packaged service did not become healthy: ' + errors)
  }

  async function signIn(url, code, actor) {
    const response = await fetch(url + '/api/v1/sign-in', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ actor, code }),
    })
    const { csrf } = await result(response)
    return { cookie: response.headers.get('set-cookie').split(';')[0], 'x-csrf-token': csrf, 'content-type': 'application/json' }
  }

  const first = await start(accessCode)
  const second = await start(accessCode)
  const buyers = await Promise.all([first, second].map(async ({ url }, index) => {
    const actor = index ? 'customer-two' : 'customer'
    const headers = await signIn(url, accessCode, actor)
    const post = (action, fields) => fetch(url + '/api/v1/product-action', {
      method: 'POST', headers, body: JSON.stringify({ action, commandId: randomUUID(), ...fields }),
    })
    await result(post('cart_item', { listing: 'lamp', quantity: '1' }))
    const { quote } = await result(fetch(url + '/api/v1/cart', { headers }))
    return { actor, headers, post, quote }
  }))
  const checkouts = await Promise.all(buyers.map(buyer => buyer.post('hold_cart', {
    quote: buyer.quote, key: randomUUID(), zone: 'Indiranagar',
  })))
  assert.deepEqual(checkouts.map(response => response.status).sort(), [200, 409])
  const winner = checkouts.findIndex(response => response.ok)
  const { actor, headers } = buyers[winner]
  const { location } = await result(checkouts[winner])
  const reservations = await Promise.all([first, second].map(({ url }, index) => fetch(url + '/api/v1/service-action', {
    method: 'POST', headers: buyers[index].headers, body: JSON.stringify({
      action: 'reserve', commandId: randomUUID(), slot: 'pilot-cleaning-a', zone: 'Indiranagar', amount: '119900',
    }),
  })))
  assert.deepEqual(reservations.map(response => response.status).sort(), [200, 409])
  const serviceWinner = reservations.findIndex(response => response.ok)
  const heldService = await result(reservations[serviceWinner])
  await Promise.all([stop(first.child), stop(second.child)])

  const restarted = await start(accessCode)
  assert.equal((await result(fetch(restarted.url + '/api/v1' + location, { headers }))).order.state, 'held')
  const resumedService = await result(fetch(restarted.url + '/api/v1' + heldService.location, { headers: buyers[serviceWinner].headers }))
  assert.equal(resumedService.booking.state, 'held')
  await stop(restarted.child)
  const newCode = randomBytes(24).toString('hex')
  const rotated = await start(newCode)
  await result(fetch(rotated.url + '/api/v1' + location, { headers }), 401)
  const newHeaders = await signIn(rotated.url, newCode, actor)
  assert.equal((await result(fetch(rotated.url + '/api/v1' + location, { headers: newHeaders }))).order.state, 'held')
  await stop(rotated.child)
  const disabled = await start('')
  assert.equal((await result(fetch(disabled.url + '/api/v1/sign-in'))).enabled, false)
  await result(fetch(disabled.url + '/api/v1' + location, { headers: newHeaders }), 401)
})

const productCommand = (client, action, extra = {}) => client('/product-action', {
  action, commandId: randomUUID(), ...extra,
})
async function cartHold(client) {
  const { quote } = await result(client('/cart'))
  return { quote, zone: 'Indiranagar', key: randomUUID() }
}
const orderId = location => location.split('/').at(-1)

test('product pilot: seller approval, inventory, price revalidation and last-stock contention', async t => {
  const { login, api } = await fixture(t)
  const [applicant, operator, otherOperator, seller, customer, other] = await Promise.all([
    login('seller-applicant'), login('operator'), login('operator-two'), login('seller'), login('customer'), login('customer-two'),
  ])
  const scope = { city: 'bengaluru', org: 'north' }
  const listing = { ...scope, name: 'Demo kettle', note: 'Synthetic listing', units: '2', price: '50000' }
  await result(productCommand(applicant, 'list_product', listing), 403)
  await result(productCommand(applicant, 'apply_seller', { ...scope, note: 'Synthetic seller profile' }))
  await result(productCommand(otherOperator, 'review_seller', { ...scope, decision: 'approved' }), 403)
  await result(productCommand(operator, 'review_seller', { ...scope, decision: 'approved' }), 409)
  await verifyPartner(applicant, operator, 'north')
  await result(productCommand(operator, 'review_seller', { ...scope, decision: 'approved' }))
  await result(productCommand(applicant, 'list_product', listing))
  const { listings } = await result(api('/products'))
  const kettle = listings.find(item => item.name === 'Demo kettle')
  assert.equal(kettle.available, 2)
  await result(productCommand(customer, 'cart_item', { listing: kettle.id, quantity: '2' }))
  const stale = await cartHold(customer)
  const edit = { ...scope, listing: kettle.id, price: '55000', published: '1', units: '-1', commandId: randomUUID() }
  await result(productCommand(seller, 'edit_product', edit), 403)
  await result(productCommand(applicant, 'edit_product', edit))
  await result(productCommand(applicant, 'edit_product', edit))
  assert.equal((await result(api('/listing/' + kettle.id))).available, 1)
  await result(productCommand(applicant, 'edit_product', { ...edit, units: '1' }), 409)
  await result(productCommand(customer, 'hold_cart', stale), 409)
  await result(productCommand(customer, 'cart_item', { listing: kettle.id, quantity: '1' }))
  await result(productCommand(other, 'cart_item', { listing: kettle.id, quantity: '1' }))
  const holds = await Promise.all([
    productCommand(customer, 'hold_cart', await cartHold(customer)),
    productCommand(other, 'hold_cart', await cartHold(other)),
  ])
  assert.deepEqual(holds.map(response => response.status).sort(), [200, 409])
  const { location } = await result(holds.find(response => response.ok))
  const winner = holds[0].ok ? customer : other
  assert.equal((await result(winner(location))).order.amount, 55000)
  assert.equal((await result(api('/listing/' + kettle.id))).available, 0)
})

test('product pilot: expired hold, late capture and exact-once cancellation/callback', async t => {
  let timestamp = Date.now()
  const { login, api } = await fixture(t, () => timestamp)
  const [customer, operator, finance] = await Promise.all([login('customer'), login('operator'), login('finance')])
  await result(productCommand(customer, 'cart_item', { listing: 'lamp', quantity: '1' }))
  const checkout = await cartHold(customer)
  const hold = await result(productCommand(customer, 'hold_cart', checkout))
  assert.deepEqual(await result(productCommand(customer, 'hold_cart', checkout)), hold)
  const { location } = hold
  const order = orderId(location)
  timestamp += 600001
  assert.equal((await result(api('/listing/lamp'))).available, 1)
  assert.equal((await result(customer(location))).order.state, 'expired')
  const event = { order, reference: randomUUID(), amount: '149900', currency: 'INR' }
  await result(productCommand(operator, 'capture_payment', { ...event, amount: '1' }), 409)
  await result(productCommand(operator, 'capture_payment', event))
  await result(productCommand(operator, 'capture_payment', event))
  await result(productCommand(operator, 'capture_payment', { ...event, reference: randomUUID() }), 409)
  const record = await result(finance(location))
  assert.equal(record.order.state, 'late_refunded')
  assert.deepEqual(record.journal.map(item => item.operation), ['capture', 'late_refund'])
  assert.equal(record.cases[0].state, 'open')
  assert.equal((await result(api('/listing/lamp'))).available, 1)
  await result(productCommand(customer, 'cancel_hold', { order }), 409)

  await result(productCommand(customer, 'cart_item', { listing: 'lamp', quantity: '1' }))
  const next = await result(productCommand(customer, 'hold_cart', await cartHold(customer)))
  const nextOrder = orderId(next.location)
  const race = await Promise.all([
    productCommand(customer, 'cancel_hold', { order: nextOrder }),
    productCommand(operator, 'capture_payment', { ...event, order: nextOrder, reference: randomUUID() }),
  ])
  assert.equal(race[1].status, 200)
  const outcome = (await result(finance(next.location))).order.state
  assert.equal(outcome, race[0].ok ? 'late_refunded' : 'paid')
  assert.equal((await result(api('/listing/lamp'))).available, race[0].ok ? 1 : 0)
})

test('product pilot: split delivery, selected-line refund, support, payout mismatch and reversal', async t => {
  const { login, api } = await fixture(t)
  const [customer, operator, seller, outsider, maker, checker] = await Promise.all([
    login('customer'), login('operator'), login('seller'), login('seller-two'), login('finance'), login('finance-review'),
  ])
  await result(productCommand(customer, 'cart_item', { listing: 'tools', quantity: '2' }))
  await result(productCommand(customer, 'cart_item', { listing: 'lamp', quantity: '1' }))
  const { location } = await result(productCommand(customer, 'hold_cart', await cartHold(customer)))
  const order = orderId(location)
  await result(outsider(location), 404)
  const { lines, order: purchase } = await result(customer(location))
  const tools = lines.find(item => item.listing_id === 'tools').id
  const lamp = lines.find(item => item.listing_id === 'lamp').id
  await result(productCommand(operator, 'capture_payment', { order, amount: String(purchase.amount), currency: 'INR', reference: randomUUID() }))
  async function deliver(line, tracking) {
    await result(productCommand(seller, 'ship_product', { order, line, quantity: '1', reference: tracking }))
    const shipment = (await result(seller(location))).lines.find(item => item.id === line).shipments.find(item => item.tracking === tracking)
    await result(productCommand(seller, 'deliver_product', { order, line, reference: shipment.id }))
  }
  await deliver(tools, 'TOOLS-1')
  await result(productCommand(seller, 'ship_product', { order, line: tools, quantity: '2', reference: 'OVER' }), 409)
  await result(productCommand(customer, 'request_return', { order, line: tools, quantity: '2', note: 'Synthetic return' }), 409)
  await result(productCommand(customer, 'request_return', { order, line: tools, quantity: '1', note: 'Synthetic return' }))
  const item = (await result(seller(location))).lines.find(line => line.id === tools).returns[0]
  await result(productCommand(seller, 'inspect_return', { order, line: tools, reference: item.id, decision: 'restock' }))
  await result(productCommand(maker, 'refund_return', { order, line: tools, reference: item.id }))
  assert.equal((await result(api('/listing/tools'))).units, 1)
  await deliver(tools, 'TOOLS-2')
  await deliver(lamp, 'LAMP-1')
  assert.equal((await result(customer(location))).order.state, 'delivered')
  await result(productCommand(customer, 'open_case', { order, note: 'Check shipping tracking' }))
  await result(productCommand(maker, 'prepare_settlement', { order }), 409)
  const { cases } = await result(operator(location))
  await result(productCommand(operator, 'resolve_case', { order, reference: cases[0].id, note: 'Tracking confirmed' }))
  await result(productCommand(maker, 'prepare_settlement', { order }))
  await result(productCommand(maker, 'approve_settlement', { order }), 403)
  await result(productCommand(checker, 'approve_settlement', { order }))
  let record = await result(maker(location))
  // Net of 10% commission, less income-tax TDS kept back at 0.1% of taxable value (DEC-25): 215,820 − 203.
  assert.equal(record.payout.amount, (149900 + 89900) * 0.9 - 203)
  const reference = record.payout.provider_ref
  await result(productCommand(maker, 'match_settlement', { order, reference, amount: '1', currency: 'INR' }))
  assert.equal((await result(maker(location))).payout.state, 'mismatch')
  await result(productCommand(maker, 'match_settlement', { order, reference, amount: String(record.payout.amount), currency: 'INR' }))
  record = await result(maker(location))
  assert.equal(record.payout.state, 'reconciled')
  assert.deepEqual(record.reports.map(report => report.matched), [0, 1])
  assert.deepEqual((await result(customer(location))).reports, [])
  await result(productCommand(maker, 'reverse_settlement', { order, reference }), 403)
  await result(productCommand(checker, 'reverse_settlement', { order, reference }))
  assert.equal((await result(maker(location))).payout.state, 'reversed')
  assert.equal((await result(operator(location))).cases.at(-1).state, 'open')
})

test('product pilot: provider failure releases the hold and restore preserves the exception trail', async t => {
  const { login, api, directory, dbPath, start } = await fixture(t)
  const [customer, operator, finance] = await Promise.all([login('customer'), login('operator'), login('finance')])
  await result(productCommand(customer, 'cart_item', { listing: 'lamp', quantity: '1' }))
  const { location } = await result(productCommand(customer, 'hold_cart', await cartHold(customer)))
  const order = orderId(location)
  const failure = { order, reference: randomUUID(), amount: '149900', currency: 'INR' }
  await result(productCommand(operator, 'fail_payment', failure))
  await result(productCommand(operator, 'fail_payment', failure))
  await result(productCommand(operator, 'capture_payment', failure), 409)
  assert.equal((await result(finance(location))).journal.length, 0)
  assert.equal((await result(api('/listing/lamp'))).available, 1)
  const recovered = join(directory, 'pilot-restore.sqlite')
  const receipt = JSON.parse(execFileSync(process.execPath, ['backup.mjs', 'restore', dbPath, recovered], { encoding: 'utf8' }))
  assert.equal(receipt.product_orders, 1)
  const restoredHost = await start(recovered)
  const restoredOperator = await login('operator', restoredHost)
  await result(productCommand(restoredOperator, 'capture_payment', { ...failure, reference: randomUUID() }))
  assert.equal((await result(restoredOperator(location))).order.state, 'late_refunded')
  assert.equal((await result(operator(location))).order.state, 'payment_failed')
})

const serviceCommand = (client, action, fields = {}) => client('/service-action', { action, commandId: randomUUID(), ...fields })
const bookService = (client, slot, more) => serviceCommand(client, 'reserve', {
  slot, zone: 'Indiranagar', amount: '119900', ...more,
})
const serviceCapture = (client, booking, more) => serviceCommand(client, 'capture_payment', {
  booking, reference: randomUUID(), amount: '119900', currency: 'INR', ...more,
})

test('service pilot: provider review, scoped publishing, and calendar overlap', async t => {
  const { login, api } = await fixture(t)
  const [applicant, operator, wrongOperator, customer] = await Promise.all([
    login('provider-applicant'), login('operator'), login('operator-two'), login('customer'),
  ])
  const scope = { city: 'bengaluru', org: 'field' }
  const offer = { ...scope, name: 'Demo filter service', note: 'Synthetic scope', minutes: '60', price: '50000' }
  await result(serviceCommand(applicant, 'publish_package', offer), 403)
  await result(serviceCommand(applicant, 'apply_provider', { ...scope, note: 'Synthetic qualification' }))
  const review = { ...scope, provider: 'provider-applicant', decision: 'approved' }
  await result(serviceCommand(wrongOperator, 'review_provider', review), 403)
  await result(serviceCommand(operator, 'review_provider', review))
  await result(serviceCommand(applicant, 'publish_package', offer))
  const desk = await result(applicant('/service-desk'))
  const first = desk.packages.find(item => item.name === offer.name)
  const start = new Date(Date.now() + 4 * 86400000 + 19800000).toISOString().slice(0,11) + '10:00'
  await result(serviceCommand(applicant, 'publish_slot', { ...scope, package: first.id, start }))
  await result(serviceCommand(applicant, 'publish_slot', { ...scope, package: first.id, start: start.replace('10:00','10:30') }), 409)
  const catalog = await result(api('/services'))
  const listing = catalog.listings.find(item => item.name === offer.name)
  assert.ok(listing)
  await result(bookService(customer, listing.id, { amount: '50000', zone: 'Outside zone' }), 409)
  await result(serviceCommand(applicant, 'withdraw_slot', { ...scope, slot: listing.id }))
  await result(api('/listing/' + listing.id), 404)
})

test('service pilot: competition, reschedule, provider reassignment, and safe settlement with consented extras', async t => {
  const { login, api } = await fixture(t)
  const [buyer, other, ops, provider, backup, trust, maker, checker] = await Promise.all([
    login('customer'), login('customer-two'), login('operator'), login('provider'), login('provider-backup'),
    login('trust'), login('finance'), login('finance-review'),
  ])
  const token = randomUUID()
  const race = await Promise.all([bookService(buyer, 'pilot-cleaning-a', { commandId: token }), bookService(other, 'pilot-cleaning-a')])
  assert.deepEqual(race.map(response => response.status).sort(), [200,409])
  const winner = race[0].ok ? buyer : other
  const loser = race[0].ok ? other : buyer
  const { location } = await result(race.find(response => response.ok))
  const booking = orderId(location)
  await result(loser(location), 404)
  await result(bookService(winner, 'pilot-cleaning-b'), 409)
  await result(provider(location), 404)
  if (race[0].ok) assert.deepEqual(await result(bookService(winner, 'pilot-cleaning-a', { commandId: token })), { location })
  const payment = { reference: randomUUID() }
  await result(serviceCapture(ops, booking, payment))
  await result(serviceCapture(ops, booking, payment))
  await result(serviceCommand(winner, 'reschedule', { booking, slot: 'pilot-cleaning-c' }))
  assert.equal((await result(api('/listing/pilot-cleaning-a'))).available, 1)
  await result(serviceCommand(winner, 'reschedule', { booking, slot: 'pilot-cleaning-a' }))
  await result(serviceCommand(ops, 'assign', { booking }))
  await result(serviceCommand(provider, 'decline', { booking }))
  await result(serviceCommand(ops, 'reassign', { booking, slot: 'pilot-cleaning-b' }))
  await result(provider(location), 404)
  await result(serviceCommand(backup, 'accept', { booking }))
  await result(serviceCommand(backup, 'arrive', { booking }))
  await result(serviceCommand(backup, 'safety', { booking, note: 'Restricted synthetic report' }))
  await result(serviceCommand(backup, 'complete', { booking, note: 'Synthetic proof' }), 409)
  assert.equal((await result(ops(location))).issues.length, 0)
  assert.equal((await result(winner(location))).hold, true)
  const { issues } = await result(trust(location))
  assert.equal(issues[0].note, 'Restricted synthetic report')
  await result(serviceCommand(ops, 'resolve_issue', { booking, issue: issues[0].id, note: 'Attempt' }), 403)
  await result(serviceCommand(trust, 'resolve_issue', { booking, issue: issues[0].id, note: 'Reviewed' }))
  await result(serviceCommand(backup, 'quote_extra', { booking, amount: '10000', note: 'Synthetic supplies' }))
  const { extras } = await result(winner(location))
  await result(serviceCapture(ops, booking, { extra: extras[0].id, amount: '10000' }), 409)
  await result(serviceCommand(winner, 'decide_extra', { booking, extra: extras[0].id, decision: 'accepted' }))
  await result(serviceCapture(ops, booking, { extra: extras[0].id, amount: '10000' }))
  await result(serviceCommand(backup, 'complete', { booking, note: 'Restricted evidence' }))
  assert.equal((await result(winner(location))).events.find(e => e.action === 'complete').detail, '')
  await result(serviceCommand(maker, 'prepare_payout', { booking }))
  await result(serviceCommand(maker, 'approve_payout', { booking }), 403)
  await result(serviceCommand(checker, 'approve_payout', { booking }))
  const { payout } = await result(maker(location))
  // 129,900 net of commission (116,910), less what is kept back (DEC-25): the s.9(5) GST the platform owes on home
  // cleaning it invoiced, and 0.1% TDS.
  assert.equal(payout.amount, 116910 - 19925)
  const report = { booking, reference: payout.reference, currency: 'INR', amount: String(payout.amount) }
  await result(serviceCommand(maker, 'reconcile_payout', { ...report, amount: '11' }))
  await result(serviceCommand(maker, 'reconcile_payout', report))
  const closed = await result(maker(location))
  assert.deepEqual(closed.reports.map(r => r.matched), [0,1])
  assert.equal(closed.payout.state, 'reconciled')
  await result(serviceCommand(maker, 'reverse_payout', { booking, reference: payout.reference }), 403)
  await result(serviceCommand(checker, 'reverse_payout', { booking, reference: payout.reference }))
  const reversed = await result(maker(location))
  assert.equal(reversed.payout.state, 'reversed')
  assert.equal(reversed.journal.at(-1).operation, 'payout_reversal')
})

test('service pilot: expired hold and late capture, then missed visit, consented rework and refund', async t => {
  let clock = Date.now()
  const { login, api, directory, dbPath, start } = await fixture(t, () => clock)
  const [buyer, ops, provider, finance] = await Promise.all([
    login('customer'), login('operator'), login('provider'), login('finance'),
  ])
  const initial = await result(bookService(buyer, 'pilot-cleaning-a'))
  clock += 600001
  assert.equal((await result(api('/listing/pilot-cleaning-a'))).available, 1)
  const late = orderId(initial.location)
  await result(serviceCapture(ops, late))
  assert.equal((await result(buyer(initial.location))).booking.state, 'late_refunded')
  const { location } = await result(bookService(buyer, 'pilot-cleaning-a'))
  const booking = orderId(location)
  await result(serviceCapture(ops, booking))
  await result(serviceCommand(ops, 'no_show', { booking, decision: 'provider', note: 'Synthetic absence' }), 409)
  clock = (await result(ops(location))).current.end_ms + 1
  await result(serviceCommand(ops, 'no_show', { booking, decision: 'provider', note: 'Synthetic absence' }))
  await result(serviceCommand(ops, 'rework', { booking, slot: 'pilot-cleaning-c' }), 409)
  await result(serviceCommand(buyer, 'accept_rework_slot', { booking, slot: 'pilot-cleaning-c' }))
  await result(serviceCommand(ops, 'rework', { booking, slot: 'pilot-cleaning-c' }))
  assert.equal((await result(buyer(location))).booking.visit, 2)
  await result(serviceCommand(ops, 'assign', { booking }))
  await result(serviceCommand(provider, 'accept', { booking }))
  await result(serviceCommand(provider, 'arrive', { booking }))
  await result(serviceCommand(provider, 'complete', { booking, note: 'Rework evidence' }))
  await result(serviceCommand(finance, 'prepare_payout', { booking }), 409)
  await result(serviceCommand(finance, 'refund_service', { booking }))
  const record = await result(finance(location))
  assert.equal(record.booking.state, 'refunded')
  assert.deepEqual(record.journal.map(j => j.operation), ['capture','refund'])
  const restored = join(directory, 'service-restore.sqlite')
  const receipt = JSON.parse(execFileSync(process.execPath, ['backup.mjs', 'restore', dbPath, restored], { encoding: 'utf8' }))
  assert.equal(receipt.service_bookings, 2)
  const host = await start(restored)
  const restoredFinance = await login('finance', host)
  assert.equal((await result(restoredFinance(location))).booking.state, 'refunded')
})

const rolloutCommand = (client, action, extra = {}) => client('/rollout-action',{ action, city:'mysuru', ...extra })
const cityPolicy = {
  zone:'Vijayanagar', products:'1', services:'1', owner:'operator-two',
  hours:'09:00–18:00 India time', evidence:'Synthetic preflight rehearsal', version:'1',
}

test('Phase 5: role dashboards scope cities, organizations, and role permissions', async t => {
  const { login } = await fixture(t)
  const [buyer, seller, otherSeller, provider, operator, cityOperator, checker] = await Promise.all([
    login('customer'), login('seller'), login('seller-two'), login('provider'),
    login('operator'), login('operator-two'), login('launch-review'),
  ])
  assert.deepEqual((await result(buyer('/dashboard'))).choices, ['customer'])
  await result(buyer('/dashboard/admin'), 403)
  await result(seller('/dashboard/provider'), 403)
  await result(provider('/dashboard/customer'), 403)
  await result(operator('/dashboard/admin?city=mysuru'), 404)
  await result(cityOperator('/dashboard/admin?city=bengaluru'), 404)
  const primary = await result(operator('/dashboard/admin'))
  assert.equal(primary.rollouts.length, 0)
  assert.deepEqual(primary.cities.map(c => c.id), ['bengaluru'])
  const reviewer = await result(checker('/dashboard/admin'))
  assert.equal(reviewer.rollouts[0].city_id, 'mysuru')
  assert.deepEqual(reviewer.product, [])
  assert.deepEqual(reviewer.services, [])
  assert.equal(reviewer.rollouts[0].customers.length, 0)
  const cedar = await result(seller('/dashboard/distributor'))
  assert.deepEqual(cedar.inventory.map(row => row.id).sort(), ['lamp','tools'])
  const west = await result(otherSeller('/dashboard/distributor?city=mysuru'))
  assert.deepEqual(west.inventory.map(row => row.id), ['mysuru-lamp'])
  await result(seller('/dashboard/distributor?city=mysuru'), 404)
  assert.ok((await result(provider('/dashboard/provider'))).upcoming.length)
})

test('Phase 5: approve Mysuru rollout, rehearse both categories, widen intake, pause and preserve handoffs', async t => {
  const { login, api, dbPath, directory, start } = await fixture(t)
  const [buyer, outsider, seller, provider, ops, checker, maker, financeReviewer, wrongOps] = await Promise.all([
    login('customer'),login('customer-two'),login('seller-two'),login('provider-mysuru'),login('operator-two'),
    login('launch-review'),login('finance'),login('finance-review'),login('operator'),
  ])
  await result(rolloutCommand(wrongOps,'save_policy',cityPolicy),403)
  await result(rolloutCommand(ops,'save_policy',cityPolicy))
  await result(rolloutCommand(ops,'save_policy',cityPolicy),409)
  await result(rolloutCommand(ops,'request_rollout'),409)
  const providerScope = { city:'mysuru',org:'field' }
  await result(serviceCommand(provider,'apply_provider',{ ...providerScope,note:'Synthetic Mysuru service qualifications' }))
  assert.equal((await result(ops('/dashboard/admin?city=mysuru'))).approvals[0].kind,'Service provider')
  await result(serviceCommand(ops,'review_provider',{ ...providerScope,provider:'provider-mysuru',decision:'approved' }))
  await result(serviceCommand(provider,'publish_package',{ ...providerScope,name:'Mysuru pilot visit',note:'Synthetic visit',minutes:'60',price:'50000' }))
  const offer = (await result(provider('/service-desk'))).packages.find(p => p.name === 'Mysuru pilot visit')
  const local = new Date(Date.now()+4*86400000+19800000).toISOString().slice(0,11)
  for (const time of ['10:00','12:00']) await result(serviceCommand(provider,'publish_slot',{ ...providerScope,package:offer.id,start:local+time }))
  await result(rolloutCommand(ops,'request_rollout'))
  await result(rolloutCommand(ops,'approve_rollout'),403)
  await result(rolloutCommand(checker,'approve_rollout'))
  let roll = (await result(ops('/dashboard/admin?city=mysuru'))).rollouts[0]
  assert.equal(roll.mode,'invite')
  await result(rolloutCommand(ops,'request_rollout'),409)
  await result(rolloutCommand(ops,'invite_rehearsal',{ note:'Missing transactions' }),409)
  await result(productCommand(outsider,'cart_item',{ listing:'mysuru-lamp',quantity:'1' }),403)
  const slots = (await result(api('/services?city=mysuru'))).listings
  assert.equal(slots.length,2)
  await result(bookService(outsider,slots[0].id,{ zone:'Vijayanagar',amount:'50000' }),403)
  await result(outsider('/checkout',order('mysuru-lamp',139900,'Vijayanagar')),403)

  await result(productCommand(buyer,'cart_item',{ listing:'mysuru-lamp',quantity:'1' }))
  const productLocation = (await result(productCommand(buyer,'hold_cart',{ ...await cartHold(buyer),zone:'Vijayanagar' }))).location
  const product = orderId(productLocation)
  await result(productCommand(ops,'capture_payment',{ order:product,reference:randomUUID(),amount:'139900',currency:'INR' }))
  let line = (await result(seller(productLocation))).lines[0]
  await result(productCommand(seller,'ship_product',{ order:product,line:line.id,quantity:'1',reference:'MYSURU-REHEARSAL' }))
  line = (await result(seller(productLocation))).lines[0]
  await result(productCommand(seller,'deliver_product',{ order:product,line:line.id,reference:line.shipments[0].id }))
  await result(productCommand(maker,'prepare_settlement',{ order:product }))
  await result(productCommand(financeReviewer,'approve_settlement',{ order:product }))
  const p = (await result(maker(productLocation))).payout
  await result(productCommand(maker,'match_settlement',{ order:product,reference:p.provider_ref,currency:'INR',amount:String(p.amount) }))

  const serviceLocation = (await result(bookService(buyer,slots[0].id,{ zone:'Vijayanagar',amount:'50000' }))).location
  const service = orderId(serviceLocation)
  await result(serviceCapture(ops,service,{ amount:'50000' }))
  await result(serviceCommand(ops,'assign',{ booking:service }))
  await result(serviceCommand(provider,'accept',{ booking:service }))
  await result(serviceCommand(provider,'arrive',{ booking:service }))
  await result(serviceCommand(provider,'complete',{ booking:service,note:'Mysuru synthetic service complete' }))
  await result(serviceCommand(maker,'prepare_payout',{ booking:service }))
  await result(serviceCommand(financeReviewer,'approve_payout',{ booking:service }))
  const s = (await result(maker(serviceLocation))).payout
  await result(serviceCommand(maker,'reconcile_payout',{ booking:service,reference:s.reference,currency:'INR',amount:String(s.amount) }))

  await result(rolloutCommand(ops,'invite_rehearsal',{ note:'Product and service reconciled' }))
  await result(rolloutCommand(ops,'request_rollout'))
  await result(rolloutCommand(checker,'approve_rollout'))
  roll = (await result(ops('/dashboard/admin?city=mysuru'))).rollouts[0]
  assert.equal(roll.mode,'open')
  await result(productCommand(outsider,'cart_item',{ listing:'mysuru-lamp',quantity:'1' }))
  const outstanding = (await result(productCommand(outsider,'hold_cart',{ ...await cartHold(outsider),zone:'Vijayanagar' }))).location
  const heldVisit = (await result(bookService(outsider,slots[1].id,{ zone:'Vijayanagar',amount:'50000' }))).location
  await result(rolloutCommand(ops,'pause',{ note:'Sandbox capacity drill' }))
  assert.deepEqual((await result(api('/products?city=mysuru'))).listings,[])
  assert.deepEqual((await result(api('/services?city=mysuru'))).listings,[])
  await result(bookService(outsider,slots[1].id,{ zone:'Vijayanagar',amount:'50000' }),409)
  await result(productCommand(ops,'capture_payment',{ order:orderId(outstanding),reference:randomUUID(),amount:'139900',currency:'INR' }))
  assert.equal((await result(seller(outstanding))).order.state,'paid')
  await result(serviceCapture(ops,orderId(heldVisit),{ amount:'50000' }))
  await result(serviceCommand(ops,'assign',{ booking:orderId(heldVisit) }))
  assert.equal((await result(provider(heldVisit))).booking.state,'assigned')
  assert.equal((await result(outsider('/dashboard/customer?city=mysuru'))).product[0].href,outstanding)
  assert.equal((await result(buyer('/dashboard/customer?city=mysuru'))).product[0].href,productLocation)
  assert.equal((await result(ops('/dashboard/admin?city=mysuru'))).rollouts[0].history[0].action,'pause')
  await result(wrongOps(outstanding),404)
  const copy = join(directory, 'rollout-restore.sqlite')
  const receipt = JSON.parse(execFileSync(process.execPath,['backup.mjs','restore',dbPath,copy],{ encoding:'utf8' }))
  assert.equal(receipt.managed_cities,1)
  const host = await start(copy)
  const restoredOps = await login('operator-two',host)
  assert.equal((await result(restoredOps('/dashboard/admin?city=mysuru'))).rollouts[0].mode,'paused')
  assert.equal((await result(restoredOps(outstanding))).order.state,'paid')
  assert.equal((await result(restoredOps(heldVisit))).booking.state,'assigned')

  await result(rolloutCommand(ops,'save_policy',{ ...cityPolicy,version:'2',services:'0' }))
  await result(productCommand(seller,'edit_product',{ city:'mysuru',org:'west',listing:'mysuru-lamp',
    price:'139900',published:'1',units:'2' }))
  await result(rolloutCommand(ops,'request_rollout'))
  await result(rolloutCommand(checker,'approve_rollout'))
  assert.equal((await result(api('/products?city=mysuru'))).listings.length,1)
  assert.deepEqual((await result(api('/services?city=mysuru'))).listings,[])
  await result(rolloutCommand(ops,'invite_rehearsal',{ note:'Prior policy evidence cannot be reused' }),409)
})
