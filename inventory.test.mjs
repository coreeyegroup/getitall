/**
 * inventory.test.mjs · 0.14.0 evidence: stock locations, the stock ledger, shipping from a location, and surfaced
 *   stock differences.
 *
 * Why: each 0.14.0 claim in CHANGELOG.md must be backed by a test: opening balances, receive, count, transfer,
 *   shipping from a chosen location, restocked returns, seller stock edits, unexplained changes after an older release,
 *   rejects (other sellers, insufficient stock, promised units, last location), idempotent replay, and the invariant
 *   on hand − promised = for sale.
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
  const directory = await mkdtemp(join(tmpdir(), 'getitall-inventory-'))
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
  return { login, dbPath }
}
async function result(response, status = 200) {
  const received = await response
  const payload = await received.json()
  assert.equal(received.status, status, JSON.stringify(payload))
  return payload
}
const stock = (client, action, fields) => client('/inventory-action', { action, commandId: randomUUID(), ...fields })
const product = (client, action, fields) => client('/product-action', { action, commandId: randomUUID(), ...fields })
const scopeOf = (record, org, city = 'bengaluru') => record.scopes.find(item => item.org_id === org && item.city_id === city)
const row = (scope, listing) => scope.listings.find(item => item.id === listing)

test('locations: opening balances, receive, transfer, count, and the rejects that protect stock', async t => {
  const { login } = await fixture(t)
  const [seller, other, operator, customer] = await Promise.all([login('seller'), login('seller-two'), login('operator'), login('customer')])
  let cedar = scopeOf(await result(seller('/inventory')), 'supply')
  const main = cedar.locations[0]
  assert.equal(main.name, 'Main store')
  assert.deepEqual([row(cedar, 'tools').on_hand, row(cedar, 'tools').reserved, row(cedar, 'tools').available, row(cedar, 'tools').difference], [2, 0, 2, 0])
  assert.equal(cedar.movements.find(item => item.listing_id === 'tools').reason, 'opening')

  // Locations: only the business's own sellers add or change them; operators see stock read-only.
  await result(stock(other, 'add_location', { org: 'supply', city: 'bengaluru', name: 'Back room', address: 'Synthetic' }), 403)
  await result(stock(seller, 'add_location', { org: 'supply', city: 'bengaluru', name: 'Back room', address: 'Synthetic' }))
  await result(stock(seller, 'add_location', { org: 'supply', city: 'bengaluru', name: 'Back room', address: 'Synthetic' }), 409)
  assert.equal(scopeOf(await result(operator('/inventory')), 'supply').editable, false)
  assert.deepEqual((await result(customer('/inventory'))).scopes, [])
  cedar = scopeOf(await result(seller('/inventory')), 'supply')
  const back = cedar.locations.find(item => item.name === 'Back room')

  // Receive adds to on hand and to what is for sale; a replayed command applies once.
  const receive = { action: 'receive', commandId: randomUUID(), location: back.id, listing: 'tools', quantity: '5', note: 'Synthetic delivery' }
  await result(seller('/inventory-action', receive))
  await result(seller('/inventory-action', receive))
  await result(stock(seller, 'receive', { location: back.id, listing: 'mysuru-lamp', quantity: '1' }), 400)
  assert.equal((await result(customer('/listing/tools'))).units, 7)

  // Transfer moves units between locations without changing what is for sale.
  await result(stock(seller, 'transfer', { location: back.id, to: main.id, listing: 'tools', quantity: '6' }), 409)
  await result(stock(seller, 'transfer', { location: back.id, to: main.id, listing: 'tools', quantity: '3' }))
  cedar = scopeOf(await result(seller('/inventory')), 'supply')
  assert.deepEqual([row(cedar, 'tools').by_location[main.id], row(cedar, 'tools').by_location[back.id], row(cedar, 'tools').available], [5, 2, 7])

  // A count corrects on hand and what is for sale, but never below what customers were promised.
  await result(stock(seller, 'count', { location: main.id, listing: 'tools', counted: '5' }), 409)
  await result(stock(seller, 'count', { location: main.id, listing: 'tools', counted: '4', note: 'One damaged' }))
  await result(product(customer, 'cart_item', { listing: 'tools', quantity: '6' }))
  const { quote } = await result(customer('/cart'))
  await result(product(customer, 'hold_cart', { quote, zone: 'Indiranagar', key: randomUUID() }))
  cedar = scopeOf(await result(seller('/inventory')), 'supply')
  assert.deepEqual([row(cedar, 'tools').on_hand, row(cedar, 'tools').reserved, row(cedar, 'tools').available, row(cedar, 'tools').difference], [6, 6, 0, 0])
  await result(stock(seller, 'count', { location: back.id, listing: 'tools', counted: '0' }), 409)

  // Locations with stock, or the last active one, cannot be switched off.
  await result(stock(seller, 'set_location', { location: back.id, active: '0' }), 409)
  await result(stock(seller, 'transfer', { location: back.id, to: main.id, listing: 'tools', quantity: '2' }))
  await result(stock(seller, 'set_location', { location: back.id, active: '0' }))
  await result(stock(seller, 'set_location', { location: main.id, active: '0' }), 409)
  // Stock cannot be added where it can never ship from; counting it down stays possible.
  await result(stock(seller, 'receive', { location: back.id, listing: 'tools', quantity: '1' }), 409)
  await result(stock(seller, 'count', { location: back.id, listing: 'tools', counted: '1' }), 409)
  const html = await (await seller.page('/inventory')).text()
  assert.match(html, /Stock and locations/)
  assert.match(html, /Back room \(inactive\)/)
})

test('orders ship from a location; returns, stock edits and unexplained changes all land in the ledger', async t => {
  const { login, dbPath } = await fixture(t)
  const [seller, operator, customer, maker] = await Promise.all([login('seller'), login('operator'), login('customer'), login('finance')])
  let cedar = scopeOf(await result(seller('/inventory')), 'supply')
  const main = cedar.locations[0]
  await result(stock(seller, 'add_location', { org: 'supply', city: 'bengaluru', name: 'Store room', address: 'Synthetic' }))
  cedar = scopeOf(await result(seller('/inventory')), 'supply')
  const room = cedar.locations.find(item => item.name === 'Store room')
  await result(stock(seller, 'transfer', { location: main.id, to: room.id, listing: 'tools', quantity: '1' }))

  await result(product(customer, 'cart_item', { listing: 'tools', quantity: '2' }))
  const { quote } = await result(customer('/cart'))
  const { location } = await result(product(customer, 'hold_cart', { quote, zone: 'Indiranagar', key: randomUUID() }))
  const order = location.split('/').at(-1)
  const { lines, order: purchase } = await result(seller(location))
  const line = lines[0].id
  assert.deepEqual(lines[0].locations.map(item => [item.name, item.on_hand]), [['Main store', 1], ['Store room', 1]])
  await result(product(operator, 'capture_payment', { order, amount: String(purchase.amount), currency: 'INR', reference: randomUUID() }))
  await result(product(seller, 'ship_product', { order, line, quantity: '2', reference: 'LOC-1', location: room.id }), 409)
  await result(product(seller, 'ship_product', { order, line, quantity: '1', reference: 'LOC-1', location: room.id }))
  await result(product(seller, 'ship_product', { order, line, quantity: '1', reference: 'LOC-2' }))
  cedar = scopeOf(await result(seller('/inventory')), 'supply')
  assert.deepEqual([row(cedar, 'tools').by_location[main.id], row(cedar, 'tools').by_location[room.id], row(cedar, 'tools').reserved], [0, 0, 0])
  assert.equal(cedar.movements.filter(item => item.reason === 'shipment').length, 2)

  for (const shipment of (await result(seller(location))).lines[0].shipments) await result(product(seller, 'deliver_product', { order, line, reference: shipment.id }))
  await result(product(customer, 'request_return', { order, line, quantity: '1', note: 'Synthetic' }))
  const item = (await result(seller(location))).lines[0].returns[0]
  await result(product(seller, 'inspect_return', { order, line, reference: item.id, decision: 'restock' }))
  await result(product(maker, 'refund_return', { order, line, reference: item.id }))
  cedar = scopeOf(await result(seller('/inventory')), 'supply')
  assert.equal(row(cedar, 'tools').on_hand, 1)
  // It goes back to the location the line first shipped from.
  assert.equal(row(cedar, 'tools').by_location[room.id], 1)
  assert.ok(cedar.movements.some(entry => entry.reason === 'return_restock' && entry.delta === 1))

  // A seller's stock edit on the listing is an attributed adjustment.
  await result(product(seller, 'edit_product', { city: 'bengaluru', org: 'supply', listing: 'lamp', units: '3', price: '149900', published: '1' }))
  cedar = scopeOf(await result(seller('/inventory')), 'supply')
  const adjust = cedar.movements.find(entry => entry.reason === 'adjust')
  assert.deepEqual([adjust.listing_id, adjust.delta, adjust.actor_id], ['lamp', 3, 'seller'])

  // A change made outside any command (as an older release would after a rollback) is recorded at the next start,
  // visibly, and the books balance again.
  const outside = createStore(dbPath, 'k'.repeat(32))
  try {
    outside.db.prepare("UPDATE listing SET units=units-2 WHERE id='lamp'").run()
    outside.inventory.backfill()
    outside.inventory.backfill()
    // Location changes are audited and the audit cannot be rewritten.
    assert.ok(outside.db.prepare("SELECT count(*) AS n FROM stock_location_event WHERE action='added'").get().n >= 1)
    assert.throws(() => outside.db.prepare('DELETE FROM stock_location_event').run(), /append-only/)
  } finally {
    outside.db.close()
  }
  cedar = scopeOf(await result(operator('/inventory')), 'supply')
  assert.equal(cedar.unexplained.length, 1)
  assert.equal(cedar.unexplained[0].delta, -2)
  for (const listing of cedar.listings) assert.equal(listing.difference, 0, listing.id + ' balances')
})

test('a legacy sale ships from a location that holds the unit', async t => {
  const { login } = await fixture(t)
  const [seller, customer] = await Promise.all([login('seller'), login('customer')])
  let cedar = scopeOf(await result(seller('/inventory')), 'supply')
  const main = cedar.locations[0]
  await result(stock(seller, 'add_location', { org: 'supply', city: 'bengaluru', name: 'Store room', address: 'Synthetic' }))
  cedar = scopeOf(await result(seller('/inventory')), 'supply')
  const room = cedar.locations.find(item => item.name === 'Store room')
  await result(stock(seller, 'transfer', { location: main.id, to: room.id, listing: 'tools', quantity: '2' }))
  const { id } = await result(customer('/checkout', { listing: 'tools', expectedPrice: '89900', key: randomUUID(), zone: 'Indiranagar' }))
  for (const action of ['pack', 'ship']) await result(seller('/action', { id, action, note: 'Synthetic' }))
  cedar = scopeOf(await result(seller('/inventory')), 'supply')
  const tools = row(cedar, 'tools')
  assert.deepEqual([tools.by_location[main.id], tools.by_location[room.id], tools.on_hand, tools.difference], [0, 1, 1, 0])
  assert.equal(cedar.movements.find(item => item.reason === 'legacy_shipment').location_id, room.id)
})
