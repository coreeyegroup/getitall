/**
 * fulfilment.test.mjs · 0.11.0 evidence: fulfilment records, visit records, availability windows, service levels and
 *   the operations control tower.
 *
 * Why: each 0.11.0 claim in CHANGELOG.md must be backed by a test, including rejects (wrong role, double steps,
 *   overlapping windows, taken times), late promises, a rollback-era record and a restart.
 * Must never: depend on network access or on the order in which other test files run.
 * Dependencies: app.mjs, node:test.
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

const minute = 60000
const hour = 60 * minute
const local = ms => new Date(ms + 19800000).toISOString().slice(0, 16)

async function fixture(t, now) {
  const directory = await mkdtemp(join(tmpdir(), 'getitall-fulfilment-'))
  const dbPath = join(directory, 'sandbox.sqlite')
  const accessCode = randomBytes(20).toString('hex')
  const apps = []
  t.after(async () => {
    await Promise.all(apps.map(app => new Promise(resolve => app.close(resolve))))
    await rm(directory, { recursive: true, force: true })
  })
  let base
  async function start() {
    const app = createApp('test', { dbPath, accessCode, now })
    apps.push(app)
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    base = 'http://127.0.0.1:' + app.address().port
  }
  await start()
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
  const restart = async () => {
    await Promise.all(apps.splice(0).map(app => new Promise(resolve => app.close(resolve))))
    await start()
  }
  return { login, dbPath, restart, api: path => fetch(base + '/api/v1' + path) }
}
async function result(response, status = 200) {
  const received = await response
  const payload = await received.json()
  assert.equal(received.status, status, JSON.stringify(payload))
  return payload
}
const command = (route, client, action, extra = {}) => client(route, { action, commandId: randomUUID(), ...extra })
const product = (client, action, extra) => command('/product-action', client, action, extra)
const service = (client, action, extra) => command('/service-action', client, action, extra)
async function paidOrder(customer, operator, listing = 'lamp', price = 149900) {
  await result(product(customer, 'cart_item', { listing, quantity: '1' }))
  const { quote } = await result(customer('/cart'))
  const { location } = await result(product(customer, 'hold_cart', { quote, zone: 'Indiranagar', key: randomUUID() }))
  const order = location.split('/').at(-1)
  await result(product(operator, 'capture_payment', { order, amount: String(price), currency: 'INR', reference: randomUUID() }))
  return { order, location }
}

test('fulfilment: distributor accepts and packs, promise times are fixed at payment, late orders reach the control tower', async t => {
  let clock = Date.now()
  const { login, dbPath } = await fixture(t, () => clock)
  const [customer, operator, seller, admin] = await Promise.all(['customer', 'operator', 'seller', 'admin'].map(login))
  const { order, location } = await paidOrder(customer, operator)
  let record = await result(seller(location))
  assert.equal(record.status.fulfilment, 'awaiting_acceptance')
  assert.equal(record.fulfilment.accept_by_ms - record.fulfilment.paid_ms, 120 * minute)
  assert.equal(record.fulfilment.dispatch_by_ms - record.fulfilment.paid_ms, 24 * hour)
  await result(product(customer, 'accept_order', { order }), 403)

  // Nothing is late yet; after the acceptance promise passes, the order is in the control tower with its next step.
  assert.deepEqual((await result(operator('/operations'))).cities[0].items, [])
  clock += 121 * minute
  const tower = (await result(operator('/operations'))).cities.find(city => city.id === 'bengaluru')
  assert.deepEqual(tower.items.map(item => [item.id, item.problem, item.overdue_minutes]), [[order, 'not accepted in time', 1]])
  await result(customer('/operations'), 403)

  await result(product(seller, 'accept_order', { order }))
  await result(product(seller, 'accept_order', { order }), 409)
  record = await result(seller(location))
  assert.deepEqual([record.status.fulfilment, record.fulfilment.accept_late], ['accepted', true])
  await result(product(seller, 'pack_order', { order }))
  assert.equal((await result(customer(location))).status.fulfilment, 'packed')
  assert.deepEqual((await result(operator('/operations'))).cities[0].items, [])
  const line = record.lines[0]
  await result(product(seller, 'ship_product', { order, line: line.id, quantity: '1', reference: 'TRK-1' }))
  const shipment = (await result(seller(location))).lines[0].shipments[0]
  await result(product(seller, 'deliver_product', { order, line: line.id, reference: shipment.id, proof: 'Received by Asha' }))
  record = await result(customer(location))
  assert.equal(record.status.fulfilment, 'delivered')
  assert.deepEqual(record.fulfilment.events.map(item => item.action), ['accepted', 'packed', 'shipped', 'delivered'])
  assert.equal(JSON.parse(record.fulfilment.events[3].detail).proof, 'Received by Asha')

  // Service levels are platform settings; a new order uses them, the old promise stays as it was.
  await result(command('/settings-action', operator, 'set_service_level', { city: 'bengaluru', accept_minutes: '30', dispatch_hours: '4', assign_lead_minutes: '60', arrival_grace_minutes: '10' }), 403)
  await result(command('/settings-action', admin, 'set_service_level', { city: 'bengaluru', accept_minutes: '3', dispatch_hours: '4', assign_lead_minutes: '60', arrival_grace_minutes: '10' }), 400)
  await result(command('/settings-action', admin, 'set_service_level', { city: 'bengaluru', accept_minutes: '30', dispatch_hours: '4', assign_lead_minutes: '60', arrival_grace_minutes: '10' }))
  const second = await paidOrder(customer, operator, 'tools', 89900)
  const promise = (await result(seller(second.location))).fulfilment
  assert.deepEqual([promise.accept_by_ms - promise.paid_ms, promise.dispatch_by_ms - promise.paid_ms], [30 * minute, 4 * hour])
  assert.equal((await result(admin('/settings'))).cities.find(city => city.id === 'bengaluru').level.dispatch_hours, 4)
  const db = new DatabaseSync(dbPath)
  t.after(() => db.close())
  assert.throws(() => db.prepare('UPDATE product_fulfilment SET dispatch_by_ms=0 WHERE order_id=?').run(order), /fixed/)
  assert.throws(() => db.prepare('DELETE FROM fulfilment_event').run(), /append-only/)
})

test('availability: customers book a time inside a provider window; visits record who went and whether they were late', async t => {
  let clock = Date.now()
  const { login, api, dbPath, restart } = await fixture(t, () => clock)
  let [customer, other, operator, provider] = await Promise.all(['customer', 'customer-two', 'operator', 'provider'].map(login))
  const day = Math.ceil((clock + 4 * 86400000) / 86400000) * 86400000 - 19800000 + 9 * hour   // 09:00 India, clear of seeded slots
  const fields = { city: 'bengaluru', org: 'field' }
  await result(service(provider, 'publish_window', { ...fields, start: local(day), end: local(day + 2 * hour) }))
  await result(service(provider, 'publish_window', { ...fields, start: local(day + hour), end: local(day + 3 * hour) }), 409)
  // A window starting off the grid offers the next grid points inside it.
  await result(service(provider, 'publish_window', { ...fields, start: local(day + 5 * hour + 15 * minute), end: local(day + 7 * hour + 15 * minute) }))
  await result(service(provider, 'publish_window', { ...fields, start: local(clock - hour), end: local(clock) }), 400)
  await result(service(customer, 'publish_window', { ...fields, start: local(day + 5 * hour), end: local(day + 6 * hour) }), 403)

  // The browse page lists the package (not single appointments); its page offers the window's 30-minute grid.
  const listed = await result(api('/services?city=bengaluru'))
  assert.ok(listed.packages.some(item => item.id === 'pilot-cleaning'))
  const pkg = await result(api('/service-package/pilot-cleaning'))
  const fromWindow = pkg.times.filter(item => !item.slot && item.start_ms >= day && item.start_ms < day + 2 * hour).map(item => item.start_ms)
  assert.deepEqual(fromWindow, [day, day + 30 * minute, day + hour])
  assert.deepEqual(pkg.times.filter(item => item.start_ms > day + 5 * hour && item.start_ms < day + 8 * hour).map(item => (item.start_ms - day) / minute),
    [330, 360])

  const { location } = await result(service(customer, 'reserve_choice', { package: 'pilot-cleaning', choice: 'time:' + (day + 30 * minute), zone: 'Indiranagar', amount: '119900' }))
  const booking = location.split('/').at(-1)
  const taken = (await result(api('/service-package/pilot-cleaning'))).times.filter(item => !item.slot && item.start_ms >= day && item.start_ms < day + 2 * hour)
  assert.deepEqual(taken, [])
  await result(service(other, 'reserve_time', { package: 'pilot-cleaning', start: String(day + 30 * minute), zone: 'Indiranagar', amount: '119900' }), 409)
  await result(service(other, 'reserve_time', { package: 'pilot-cleaning', start: String(day + 7 * minute), zone: 'Indiranagar', amount: '119900' }), 400)

  // Visit records follow the booking; arriving after the grace period is flagged late.
  await result(service(operator, 'capture_payment', { booking, reference: randomUUID(), amount: '119900', currency: 'INR' }))
  let record = await result(customer(location))
  assert.deepEqual(record.visits.map(item => [item.visit, item.state, item.provider_id]), [[1, 'unassigned', null]])
  await result(service(operator, 'assign', { booking }))
  await result(service(provider, 'accept', { booking }))
  clock = day + 30 * minute + 20 * minute
  const tower = (await result(operator('/operations'))).cities.find(city => city.id === 'bengaluru')
  assert.deepEqual(tower.items.filter(item => item.id === booking).map(item => item.problem), ['professional has not arrived'])
  await result(service(provider, 'arrive', { booking }))
  record = await result(customer(location))
  assert.equal(record.status.visit, 'in_progress')
  const [visit] = record.visits
  assert.deepEqual([visit.state, visit.provider_id, visit.late, visit.arrived_ms], ['in_progress', 'provider', true, clock])
  await result(service(provider, 'complete', { booking, note: 'Synthetic done' }))
  assert.deepEqual((await result(customer(location))).visits.map(item => item.state), ['done'])
  // A later refund leaves the visit's outcome and history as they were.
  const db = new DatabaseSync(dbPath)
  db.prepare("UPDATE service_booking SET state='refunded' WHERE id=?").run(booking)
  db.close()
  await restart()
  const after = (await result((await login('customer'))(location))).visits[0]
  assert.deepEqual([after.state, after.arrived_ms, after.late], ['done', visit.arrived_ms, true])

  // Withdrawing a window removes its open times; a window cannot be withdrawn by someone else.
  const windows = (await result(provider('/service-desk'))).windows
  await result(service(operator, 'withdraw_window', { ...fields, window: windows[0].id }), 403)
  await result(service(provider, 'withdraw_window', { ...fields, window: windows[0].id }))
  assert.deepEqual((await result(api('/service-package/pilot-cleaning'))).times.filter(item => !item.slot && item.start_ms >= day && item.start_ms < day + 2 * hour), [])
})

test('rollback recovery: a paid order and a moved booking written without the new tables are brought up to date at start', async t => {
  const { login, dbPath, restart } = await fixture(t)
  const [customer, operator] = await Promise.all(['customer', 'operator'].map(login))
  const { order } = await paidOrder(customer, operator)
  const { location } = await result(service(customer, 'reserve', { slot: 'pilot-cleaning-a', zone: 'Indiranagar', amount: '119900' }))
  const booking = location.split('/').at(-1)
  await result(service(operator, 'capture_payment', { booking, reference: randomUUID(), amount: '119900', currency: 'INR' }))
  // An older release knows neither table: drop the rows and move the booking on, as it would.
  const db = new DatabaseSync(dbPath)
  db.prepare('DELETE FROM product_fulfilment').run()
  db.prepare("UPDATE service_booking SET state='assigned', assigned_to='provider' WHERE id=?").run(booking)
  db.close()
  await restart()
  const check = new DatabaseSync(dbPath)
  t.after(() => check.close())
  assert.ok(check.prepare('SELECT 1 FROM product_fulfilment WHERE order_id=?').get(order))
  assert.equal(check.prepare('SELECT state FROM service_visit WHERE booking_id=?').get(booking).state, 'assigned')
})
