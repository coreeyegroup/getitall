import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rename, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.mjs'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'getitall-test-'))
  const dbPath = join(directory, 'sandbox.sqlite')
  const accessCode = randomBytes(20).toString('hex')
  const apps = []
  t.after(async () => {
    await Promise.all(apps.map(app => new Promise(resolve => app.close(resolve))))
    await rm(directory, { recursive: true, force: true })
  })
  async function start(path = dbPath, code = accessCode) {
    const app = createApp('test', { dbPath: path, accessCode: code })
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
    return (path, fields) => fetch(host + '/api/v1' + path, {
      method: fields ? 'POST' : 'GET',
      headers: { cookie: cookie.split(';')[0], 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: fields ? JSON.stringify(fields) : undefined,
    })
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
  await result(otherCity('/city', { city: 'mysuru', enabled: '1' }))
  assert.equal((await result(api('/products?city=mysuru'))).listings[0].id, 'mysuru-lamp')
  await result(other('/checkout', order('mysuru-lamp', 139900, 'Vijayanagar')), 403)
  const secondCity = await result(customer('/checkout', order('mysuru-lamp', 139900, 'Vijayanagar')))
  await result(operator('/activity/' + secondCity.id), 404)
  assert.equal((await result(otherCity('/activity/' + secondCity.id))).sale.city_id, 'mysuru')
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
    assert.deepEqual(receipt, { mode, integrity: 'ok', sales: 1, audit: 1, journal: 1 })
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
    assert.equal((await session('/sign-in', { actor, code: accessCode })).next, '/workspace')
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
  const product = await checkout('lamp', 'Buy with simulated payment')
  await signIn(staff, 'seller')
  assert.match((await staff('/workspace')).html, /Seller fulfillment/)
  await command(product, 'pack')
  await command(product, 'ship')
  await command(product, 'deliver', { note: 'Demo delivery receipt' })
  await signIn(staff, 'finance')
  await command(product, 'payout')
  await command(product, 'reconcile')
  assert.match((await customer(product)).html, /Reconciled/)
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
  assert.match(history, /Desk lamp/)
  assert.match(history, /Appliance setup/)
  assert.match((await customer(service)).html, /Reconciled/)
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
        assert.equal(health.version, '0.2.0')
        return { url, child }
      }
      await delay(50)
    }
    assert.fail('Packaged service did not become healthy: ' + errors)
  }

  async function signIn(url, code) {
    const response = await fetch(url + '/api/v1/sign-in', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ actor: 'customer', code }),
    })
    const { csrf } = await result(response)
    return { cookie: response.headers.get('set-cookie').split(';')[0], 'x-csrf-token': csrf, 'content-type': 'application/json' }
  }

  const first = await start(accessCode)
  const second = await start(accessCode)
  const headers = await signIn(first.url, accessCode)
  const commands = [order('lamp', 149900), order('lamp', 149900)]
  const checkouts = await Promise.all([first.url, second.url].map((url, index) => fetch(url + '/api/v1/checkout', {
    method: 'POST', headers, body: JSON.stringify(commands[index]),
  })))
  assert.deepEqual(checkouts.map(response => response.status).sort(), [200, 409])
  const { id } = await result(checkouts.find(response => response.ok))
  await Promise.all([stop(first.child), stop(second.child)])

  const restarted = await start(accessCode)
  assert.equal((await result(fetch(restarted.url + '/api/v1/activity/' + id, { headers }))).sale.state, 'paid')
  await stop(restarted.child)
  const newCode = randomBytes(24).toString('hex')
  const rotated = await start(newCode)
  await result(fetch(rotated.url + '/api/v1/activity/' + id, { headers }), 401)
  const newHeaders = await signIn(rotated.url, newCode)
  assert.equal((await result(fetch(rotated.url + '/api/v1/activity/' + id, { headers: newHeaders }))).sale.state, 'paid')
  await stop(rotated.child)
  const disabled = await start('')
  assert.equal((await result(fetch(disabled.url + '/api/v1/sign-in'))).enabled, false)
  await result(fetch(disabled.url + '/api/v1/activity/' + id, { headers: newHeaders }), 401)
})
