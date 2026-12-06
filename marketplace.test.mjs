/**
 * marketplace.test.mjs · 0.10.0 evidence: suppliers and authorised distributors, search, and platform settings.
 *
 * Why: each 0.10.0 claim in CHANGELOG.md must be backed by a test, including rejects (no membership, no authorisation,
 *   revoked authorisation, duplicate offers, non-admin settings), idempotent replays and the audit trail.
 * Must never: depend on network access or on the order in which other test files run.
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
import { verifyPartner } from './partner-support.test.mjs'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'getitall-marketplace-'))
  const accessCode = randomBytes(20).toString('hex')
  const app = createApp('test', { dbPath: join(directory, 'sandbox.sqlite'), accessCode })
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
    client.page = path => fetch(base + path, { headers: { cookie }, redirect: 'manual' })
    client.upload = form => fetch(base + '/api/v1/partner-document', { method: 'POST', headers: { cookie, 'x-csrf-token': csrf }, body: form })
    return client
  }
  return { login, api: path => fetch(base + '/api/v1' + path), page: path => fetch(base + path) }
}
async function result(response, status = 200) {
  const received = await response
  const payload = await received.json()
  assert.equal(received.status, status, JSON.stringify(payload))
  return payload
}
const command = (route, client, action, extra = {}) => client(route, { action, commandId: randomUUID(), ...extra })
const product = (client, action, extra) => command('/product-action', client, action, extra)
const supplier = (client, action, extra) => command('/supplier-action', client, action, { org: 'brightlite', ...extra })
const settings = (client, action, extra) => command('/settings-action', client, action, extra)

test('suppliers: authorised distributors offer the same SKU at their own price; revoking stops new offers', async t => {
  const { login, api } = await fixture(t)
  const [maker, cedar, west, customer, operator, outsider] = await Promise.all(
    ['supplier', 'seller', 'seller-two', 'customer', 'operator', 'seller'].map(login))

  // Supplier membership is required, and supplier commands are idempotent.
  await result(supplier(outsider, 'supplier_create_product', { name: 'Fake', note: 'x', category: 'lighting' }), 403)
  const create = { action: 'supplier_create_product', commandId: randomUUID(), org: 'brightlite', name: 'Ceiling fan', note: 'Quiet 1200 mm fan.', brand: 'Brightlite', category: 'home-living' }
  assert.deepEqual(await result(maker('/supplier-action', create)), { location: '/supplier' })
  assert.deepEqual(await result(maker('/supplier-action', create)), { location: '/supplier' })
  await result(maker('/supplier-action', { ...create, name: 'Changed' }), 409)
  let view = await result(maker('/supplier'))
  const fan = view.organisations[0].products.find(item => item.name === 'Ceiling fan')
  assert.equal(view.organisations[0].products.filter(item => item.name === 'Ceiling fan').length, 1)
  await result(supplier(maker, 'supplier_add_sku', { product: fan.id, code: 'bl-fan-w', options: 'Colour=White' }))
  await result(supplier(maker, 'supplier_add_sku', { product: fan.id, code: 'BL-FAN-W', options: 'Colour=Brown' }), 409)

  // Cedar (supply) is authorised by the seed data; West is not yet.
  const offerable = (await result(cedar('/product-desk'))).offerable
  const warm = offerable.find(item => item.code === 'BL-LED9-WW' && item.city_id === 'bengaluru')
  assert.ok(warm && offerable.some(item => item.code === 'BL-FAN-W'))
  assert.equal((await result(west('/product-desk'))).offerable.length, 0)
  await result(product(cedar, 'offer_sku', { city: 'bengaluru', org: 'supply', sku: warm.sku_id, price: '19900', units: '5' }))
  await result(product(cedar, 'offer_sku', { city: 'bengaluru', org: 'supply', sku: warm.sku_id, price: '18900', units: '5' }), 409)
  await result(product(west, 'offer_sku', { city: 'bengaluru', org: 'west', sku: warm.sku_id, price: '17900', units: '3' }), 403)

  // A supplier cannot authorise a non-distributor or itself; authorising West lets it offer the same SKU.
  await result(supplier(maker, 'authorise_distributor', { distributor: 'field' }), 400)
  await result(supplier(maker, 'authorise_distributor', { distributor: 'brightlite' }), 400)
  await result(supplier(maker, 'authorise_distributor', { distributor: 'west' }))
  await result(supplier(maker, 'authorise_distributor', { distributor: 'west' }), 409)
  await result(product(west, 'offer_sku', { city: 'bengaluru', org: 'west', sku: warm.sku_id, price: '17900', units: '3' }))
  await result(product(west, 'offer_sku', { city: 'mysuru', org: 'west', sku: warm.sku_id, price: '16900', units: '2' }))

  // Customers see both distributors; each listing points to the other, cheapest first; search finds the brand.
  const found = (await result(api('/products?city=bengaluru&q=brightlite'))).listings
  assert.deepEqual(found.map(item => [item.org_id, item.price]).sort(), [['supply', 19900], ['west', 17900]])
  const cedarListing = found.find(item => item.org_id === 'supply')
  const westListing = found.find(item => item.org_id === 'west')
  const detail = await result(api('/listing/' + cedarListing.id))
  assert.deepEqual(detail.alsoSoldBy.map(item => item.id), [westListing.id])
  assert.equal(detail.category_id, 'lighting')

  // Buying from West counts as a sale on the supplier's screen.
  await result(product(customer, 'cart_item', { listing: westListing.id, quantity: '2' }))
  const { quote } = await result(customer('/cart'))
  const { location } = await result(product(customer, 'hold_cart', { quote, zone: 'Indiranagar', key: randomUUID() }))
  await result(product(operator, 'capture_payment', { order: location.split('/').at(-1), amount: '35800', currency: 'INR', reference: randomUUID() }))
  view = await result(maker('/supplier'))
  const offers = view.organisations[0].products.find(item => item.id === 'brightlite-led-bulb').skus
    .find(item => item.code === 'BL-LED9-WW').offers
  assert.deepEqual(offers.map(item => [item.org_id, item.city_id, item.sold, item.units]),
    [['supply', 'bengaluru', 0, 5], ['west', 'bengaluru', 2, 1], ['west', 'mysuru', 0, 2]])

  // Revoking stops new offers but keeps existing ones; the audit trail records each supplier change.
  await result(supplier(maker, 'revoke_distributor', { distributor: 'west' }))
  const cool = offerable.find(item => item.code === 'BL-LED9-CW' && item.city_id === 'bengaluru')
  await result(product(west, 'offer_sku', { city: 'bengaluru', org: 'west', sku: cool.sku_id, price: '17900', units: '3' }), 403)
  assert.equal((await result(west('/product-desk'))).offerable.length, 0)
  assert.ok((await result(api('/listing/' + westListing.id))).id)
  assert.deepEqual((await result(maker('/supplier'))).organisations[0].history.map(item => item.action).slice(0, 3),
    ['revoke_distributor', 'authorise_distributor', 'supplier_add_sku'])
  await result(maker('/settings'), 403)
})

test('search matches every word across name, description, brand and category, case-insensitively', async t => {
  const { api, page } = await fixture(t)
  const names = async query => (await result(api('/products?city=bengaluru&q=' + encodeURIComponent(query)))).listings.map(item => item.id)
  assert.deepEqual(await names('DESK lamp'), ['lamp'])
  assert.deepEqual(await names('home living'), ['lamp'])
  assert.deepEqual(await names('lighting workspace'), ['lamp'])
  assert.deepEqual(await names('lamp tool'), [])
  assert.deepEqual(await names('%'), [])
  assert.deepEqual((await names('')).sort(), ['lamp', 'tools'])
  const services = (await result(api('/services?city=bengaluru&q=Appliance'))).listings.map(item => item.id)
  assert.ok(services.includes('setup') && !services.includes('cleaning'))
  const html = await (await page('/products?q=' + encodeURIComponent('<script>x'))).text()
  assert.ok(html.includes('value="&lt;script&gt;x"') && html.includes('Nothing matches your search'))
})

test('platform settings: only admins change them; roles open draft reviews; every change is audited and idempotent', async t => {
  const { login } = await fixture(t)
  const [admin, operator, maker] = await Promise.all(['admin', 'operator', 'supplier'].map(login))
  await result(operator('/settings'), 403)
  await result(settings(operator, 'create_person', { id: 'x', name: 'X' }), 403)

  const org = { action: 'create_org', commandId: randomUUID(), id: 'kaveri', name: 'Kaveri Traders', distributor: '1' }
  await result(admin('/settings-action', org))
  await result(admin('/settings-action', org))
  await result(settings(admin, 'create_org', { id: 'kaveri', name: 'Again', supplier: '1' }), 409)
  await result(settings(admin, 'create_org', { id: 'nocap', name: 'No capability' }), 400)
  await result(settings(admin, 'create_org', { id: 'Bad Code', name: 'Bad', supplier: '1' }), 400)
  await result(settings(admin, 'create_person', { id: 'kaveri-owner', name: 'Kavya · Distributor' }))
  await result(settings(admin, 'grant_role', { person: 'kaveri-owner', role: 'distributor', city: 'bengaluru', org: 'kaveri' }))
  await result(settings(admin, 'grant_role', { person: 'kaveri-owner', role: 'distributor', city: 'bengaluru', org: 'kaveri' }), 409)
  await result(settings(admin, 'grant_role', { person: 'kaveri-owner', role: 'provider', city: 'bengaluru', org: 'kaveri' }), 400)
  await result(settings(admin, 'grant_role', { person: 'kaveri-owner', role: 'customer', city: '' }), 400)

  // The new distributor must still apply and be approved by the city operator before listing.
  const owner = await login('kaveri-owner')
  const review = (await result(owner('/product-desk'))).reviews.find(item => item.org_id === 'kaveri')
  assert.equal(review.state, 'draft')
  await result(product(owner, 'list_product', { city: 'bengaluru', org: 'kaveri', name: 'Rice', note: 'Sona masoori 5 kg', price: '45000', units: '4' }), 403)
  await result(product(owner, 'apply_seller', { city: 'bengaluru', org: 'kaveri', note: 'Synthetic profile' }))
  // From 0.12.0 the first approval waits for a verified business (DEC-17).
  await result(product(operator, 'review_seller', { city: 'bengaluru', org: 'kaveri', decision: 'approved' }), 409)
  await verifyPartner(owner, operator, 'kaveri')
  await result(product(operator, 'review_seller', { city: 'bengaluru', org: 'kaveri', decision: 'approved' }))
  await result(product(owner, 'list_product', { city: 'bengaluru', org: 'kaveri', name: 'Rice', note: 'Sona masoori 5 kg', price: '45000', units: '4' }))

  // Supplier membership, categories, capabilities and revocation.
  await result(settings(admin, 'grant_role', { person: 'kaveri-owner', role: 'supplier', org: 'brightlite' }))
  assert.equal((await result(owner('/dashboard'))).supplier, true)
  await result(settings(admin, 'revoke_role', { person: 'kaveri-owner', role: 'supplier', org: 'brightlite' }))
  await result(owner('/supplier'), 403)
  await result(settings(admin, 'add_category', { kind: 'product', id: 'groceries', name: 'Groceries', position: '30' }))
  await result(settings(admin, 'add_category', { kind: 'product', id: 'rice', name: 'Rice', parent: 'cleaning' }), 400)
  await result(settings(admin, 'add_category', { kind: 'product', id: 'rice', name: 'Rice and grains', parent: 'groceries' }))
  await result(settings(admin, 'set_category', { id: 'rice', active: '0' }))
  await result(settings(admin, 'set_category', { id: 'rice', active: '0' }), 409)
  const categories = await result((await login('customer'))('/categories'))
  assert.ok(categories.product.some(item => item.id === 'groceries') && !categories.product.some(item => item.id === 'rice'))
  await result(settings(admin, 'set_capability', { org: 'kaveri', capability: 'service', enabled: '1' }))
  await result(settings(admin, 'grant_role', { person: 'kaveri-owner', role: 'provider', city: 'bengaluru', org: 'kaveri' }))
  await result(settings(admin, 'revoke_role', { person: 'admin', role: 'platform_admin' }), 409)

  // A role stays removable after its organisation loses the capability.
  await result(settings(admin, 'set_capability', { org: 'kaveri', capability: 'service', enabled: '0' }))
  await result(settings(admin, 'revoke_role', { person: 'kaveri-owner', role: 'provider', city: 'bengaluru', org: 'kaveri' }))
  await result(settings(admin, 'set_capability', { org: 'kaveri', capability: 'service', enabled: '1' }))
  await result(settings(admin, 'grant_role', { person: 'kaveri-owner', role: 'provider', city: 'bengaluru', org: 'kaveri' }))

  // A service-only organisation becomes visible once the operator approves its first professional.
  await result(settings(admin, 'create_org', { id: 'swift', name: 'Swift Home Care', service: '1' }))
  await result(settings(admin, 'create_person', { id: 'swift-pro', name: 'Sana · Service professional' }))
  await result(settings(admin, 'grant_role', { person: 'swift-pro', role: 'provider', city: 'bengaluru', org: 'swift' }))
  const pro = await login('swift-pro')
  await result(command('/service-action', pro, 'apply_provider', { city: 'bengaluru', org: 'swift', note: 'Synthetic profile' }))
  let swift = (await result(admin('/settings'))).organisations.find(item => item.id === 'swift')
  assert.equal(swift.approved, 0)
  await verifyPartner(pro, operator, 'swift', 'BBBPS5678D')
  await result(command('/service-action', operator, 'review_provider', { city: 'bengaluru', org: 'swift', provider: 'swift-pro', decision: 'approved' }))
  swift = (await result(admin('/settings'))).organisations.find(item => item.id === 'swift')
  assert.equal(swift.approved, 1)

  const record = await result(admin('/settings'))
  assert.deepEqual(record.people.find(item => item.id === 'kaveri-owner').roles.map(item => item.role).sort(), ['distributor', 'provider'])
  assert.deepEqual(record.history.map(item => item.action).reverse(), ['create_org', 'create_person', 'grant_role', 'grant_role',
    'revoke_role', 'add_category', 'add_category', 'deactivate_category', 'add_capability', 'grant_role',
    'remove_capability', 'revoke_role', 'add_capability', 'grant_role', 'create_org', 'create_person', 'grant_role'])
  assert.ok(record.organisations.find(item => item.id === 'kaveri').capabilities.includes('service'))

  // Supplier-only people land on their workspace; the settings screen renders for admins.
  const redirect = await maker.page('/dashboard')
  assert.equal(redirect.status, 303)
  assert.equal(redirect.headers.get('location'), '/supplier')
  assert.match(await (await admin.page('/settings')).text(), /Platform settings[\s\S]*Kaveri Traders/)
  assert.match(await (await maker.page('/supplier')).text(), /Distributors allowed to sell your products/)
})

test('0.10.0 schema: audit is append-only and the database refuses unauthorised or duplicate offers', t => {
  const store = createStore(':memory:', 'k'.repeat(32))
  t.after(() => store.db.close())
  const db = store.db
    db.prepare("INSERT INTO settings_event(actor_id,action,subject,detail,created_ms) VALUES ('admin','x','y','{}',0)").run()
  assert.throws(() => db.prepare('DELETE FROM settings_event').run(), /append-only/)
  db.prepare("INSERT INTO supplier_event(org_id,actor_id,action,detail,created_ms) VALUES ('brightlite','supplier','x','y',0)").run()
  assert.throws(() => db.prepare('UPDATE supplier_event SET action=?').run('z'), /append-only/)
  // sku_offer is untouched (0.9.0 shape and rules); other organisations' products go to distributor_offer.
  db.prepare("INSERT INTO listing VALUES ('west-bulb','product','bengaluru','west','Bulb','x',100,1,1,NULL,NULL)").run()
  assert.throws(() => db.prepare("INSERT INTO sku_offer VALUES ('west-bulb','brightlite-led-warm','bengaluru')").run(), /SKU offer/)
  assert.throws(() => db.prepare("INSERT INTO distributor_offer VALUES ('west-bulb','brightlite-led-warm','bengaluru','west')").run(), /authorised/)
  db.prepare("INSERT INTO listing VALUES ('supply-bulb','product','bengaluru','supply','Bulb','x',100,1,1,NULL,NULL)").run()
  db.prepare("INSERT INTO listing VALUES ('supply-bulb-2','product','bengaluru','supply','Bulb','x',100,1,1,NULL,NULL)").run()
  db.prepare("INSERT INTO distributor_offer VALUES ('supply-bulb','brightlite-led-warm','bengaluru','supply')").run()
  assert.throws(() => db.prepare("INSERT INTO distributor_offer VALUES ('supply-bulb-2','brightlite-led-warm','bengaluru','supply')").run(), /UNIQUE/)
  assert.throws(() => db.prepare("UPDATE distributor_offer SET city_id='mysuru'").run(), /fixed/)
  const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE name='sku_offer'").get().sql
  assert.match(schema, /UNIQUE \(sku_id, city_id\)/)
})
