import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import { createApp } from './app.mjs'
import { createMobileClient, parseReturnLink, detailPath } from './mobile/api.mjs'

function storage() {
  const items = new Map()
  return { get: async key => items.get(key), set: async (key,value) => items.set(key,value), remove: async key => items.delete(key) }
}

async function fixture(t) {
  const code = randomBytes(24).toString('hex')
  const app = createApp('test', { accessCode: code })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(() => new Promise(resolve => app.close(resolve)))
  const origin = 'http://127.0.0.1:' + app.address().port
  const mobile = (vault = storage(), fetcher = fetch) => createMobileClient({ origin, vault, uuid: randomUUID, fetcher })
  async function staff(actor) {
    const response = await fetch(origin + '/api/v1/sign-in', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ actor, code }),
    })
    assert.equal(response.status, 200)
    const { csrf } = await response.json()
    const cookie = response.headers.get('set-cookie').split(';')[0]
    return { csrf, cookie, post: async (path, fields) => {
      const result = await fetch(origin + '/api/v1' + path, {
        method: 'POST', headers: { 'Content-Type':'application/json', Cookie: cookie, 'X-CSRF-Token': csrf },
        body: JSON.stringify({ commandId:randomUUID(), ...fields }),
      })
      assert.equal(result.status, 200)
      return result.json()
    } }
  }
  return { code, origin, mobile, staff }
}

test('mobile: customer-only credentials are isolated from web sessions and staff actions', async t => {
  const { code, origin, mobile, staff } = await fixture(t)
  const vault = storage()
  const client = mobile(vault)
  const available = await client.accounts()
  assert.equal(available.contract, 1)
  assert.deepEqual(available.actors.map(actor => actor.id), ['customer','customer-two'])
  await assert.rejects(client.signIn('operator',code), { status:401 })
  await assert.rejects(client.get('/activity'), { status:401 })
  await client.signIn('customer',code)
  const session = JSON.parse(await vault.get('getitall.session.v1'))
  assert.equal((await client.get('/session')).actor, 'customer')
  const headers = { Authorization:'Bearer ' + session.token, 'Content-Type':'application/json' }
  const read = route => fetch(origin + '/api/v1' + route, { headers })
  assert.equal((await read('/activity')).status, 401)
  assert.equal((await read('/mobile/product-desk')).status, 404)
  assert.equal((await fetch(origin + '/api/v1/activity', { headers: { Cookie:'getitall_session=' + session.token } })).status, 401)
  const web = await staff('customer')
  assert.equal((await fetch(origin + '/api/v1/mobile/activity', { headers: { Cookie:web.cookie } })).status, 401)
  const send = (fields, additional = {}) => fetch(origin + '/api/v1/mobile/service-action', {
    method:'POST', headers:{ ...headers,...additional }, body:JSON.stringify({ commandId:randomUUID(), ...fields }),
  })
  const reserve = { action:'reserve',slot:'pilot-cleaning-a',zone:'Indiranagar',amount:'119900' }
  assert.equal((await send(reserve)).status, 403)
  assert.equal((await send({ action:'assign' }, { 'X-CSRF-Token':session.csrf })).status, 403)
  assert.equal((await send(reserve, { 'X-CSRF-Token':session.csrf, Origin:'https://getitall.in' })).status, 403)
  await client.setAlertsPreference(true)
  const recovered = mobile(vault)
  assert.equal((await recovered.restore()).actor, 'customer')
  assert.equal(await recovered.alertsPreference(), true)
  assert.equal(await recovered.signOut(), true)
  await assert.rejects(client.get('/session'), { status:401 })
  assert.equal(await vault.get('getitall.session.v1'), undefined)
})

test('mobile: checkout, retry after lost response, service booking and private return links', async t => {
  const { code, mobile, staff } = await fixture(t)
  const vault = storage()
  let loseReply = false
  const client = mobile(vault, async (url, options) => {
    const reply = await fetch(url, options)
    if (loseReply && url.endsWith('/product-action')) {
      loseReply = false
      await reply.text()
      throw new Error('Simulated dropped connection after commit')
    }
    return reply
  })
  await client.signIn('customer',code)
  const listing = (await client.get('/products')).listings.find(item => item.id === 'lamp')
  assert.ok((await client.get('/products')).cities.some(city => city.id === 'bengaluru'))
  await client.command('/product-action', { action:'cart_item', listing:listing.id, quantity:'1' })
  const cart = await client.get('/cart')
  loseReply = true
  await assert.rejects(client.command('/product-action', { action:'hold_cart',quote:cart.quote,zone:'Indiranagar',key:randomUUID() }), { status:0 })
  const pending = await client.pending()
  assert.equal(pending.fields.action, 'hold_cart')
  const restored = mobile(vault)
  await restored.restore()
  const product = await restored.retry()
  assert.equal(await restored.pending(), null)
  const productId = product.location.split('/').at(-1)
  const operator = await staff('operator')
  await operator.post('/product-action', { action:'capture_payment',order:productId, reference:randomUUID(),amount:'149900',currency:'INR' })
  assert.equal((await restored.get(product.location)).order.state, 'paid')
  const productReturn = parseReturnLink('getitall-sandbox://return?kind=product&id=' + productId)
  assert.equal(productReturn, product.location)
  const serviceListing = await restored.get('/listing/pilot-cleaning-a')
  assert.equal(serviceListing.servicePilot, true)
  const service = await restored.command('/service-action', { action:'reserve',slot:serviceListing.id,amount:'119900',zone:'Indiranagar' })
  const booking = service.location.split('/').at(-1)
  await operator.post('/service-action', { action:'capture_payment',booking,reference:randomUUID(),amount:'119900',currency:'INR' })
  assert.equal((await restored.get(detailPath('service',booking))).booking.state, 'pending_assignment')
  await restored.command('/service-action', { action:'reschedule',booking,slot:'pilot-cleaning-c' })
  const serviceReturn = parseReturnLink('getitall-sandbox://return?kind=service&id=' + booking)
  assert.equal((await restored.get(serviceReturn)).booking.slot_id, 'pilot-cleaning-c')
  assert.equal((await restored.get('/activity')).items.length, 2)
  const other = mobile()
  await other.signIn('customer-two', code)
  await assert.rejects(other.get(productReturn), { status:404 })
  await assert.rejects(other.get(serviceReturn), { status:404 })
  assert.deepEqual((await other.get('/activity')).items, [])
})

test('mobile: incompatible backends and untrusted destinations fail closed', async () => {
  const create = origin => createMobileClient({ origin, vault:storage(), uuid:randomUUID,
    fetcher:async () => new Response('{}', { status:404 }) })
  for (const origin of ['https://getitall.in','http://127.0.0.1:18981@evil.example','http://127.0.0.1:99999']) {
    assert.throws(() => create(origin), /loopback/)
  }
  await assert.rejects(create('http://127.0.0.1:18981').accounts(), /does not support/)
  const id = randomUUID()
  assert.equal(parseReturnLink('https://getitall.in/return?kind=product&id=' + id), null)
  assert.equal(parseReturnLink('getitall-sandbox://return?kind=operator&id=' + id), null)
  assert.equal(parseReturnLink('getitall-sandbox://return?kind=product&id=' + id + '&next=https://example.com'), null)
  assert.equal(parseReturnLink('getitall-sandbox://return?kind=legacy&id=' + id), '/activity/' + id)
})
