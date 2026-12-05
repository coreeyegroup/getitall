import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync,randomBytes,randomUUID,sign } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { createApp } from './app.mjs'
import { createMobileClient } from './mobile/api.mjs'
import { createStore } from './store.mjs'
import { createAccountControl } from './account-control.mjs'
import { createServer } from 'node:net'

const passphrase = () => randomBytes(18).toString('hex')
function control(endpoint, fields) {
  return new Promise((resolve,reject) => {
    const body = JSON.stringify(fields)
    const client = request({ ...endpoint,path:'/command',method:'POST',headers:{ 'Content-Length':Buffer.byteLength(body) } },response => {
      const data = []
      response.on('data',part => data.push(part))
      response.on('end',() => resolve({ status:response.statusCode, body:JSON.parse(Buffer.concat(data)) }))
    })
    client.on('error',reject)
    client.end(body)
  })
}
const call = (url,route,{ fields, cookie, csrf, headers = {} } = {}) => fetch(url + route,{
  method:fields ? 'POST' : 'GET', redirect:'manual',
  headers:{ ...(cookie ? { Cookie:cookie } : {}), ...(csrf ? { 'X-CSRF-Token':csrf } : {}),
    ...(fields ? { 'Content-Type':'application/json' } : {}),...headers },
  body:fields ? JSON.stringify(fields) : undefined,
})

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(),'getitall-accounts-'))
  const dbPath = join(folder,'accounts.sqlite')
  const code = passphrase()
  const key = randomBytes(32).toString('hex')
  const cleanups = new Map()
  const probe = createServer()
  const unix = await new Promise((resolve,reject) => {
    probe.once('error',error => {
      if (['EPERM','EACCES','ENOSYS'].includes(error.code) && process.env.GETITALL_TEST_REQUIRE_UNIX !== '1') resolve(false)
      else reject(error)
    })
    probe.listen(join(folder,'probe.sock'),() => probe.close(() => resolve(true)))
  })
  if (!unix) t.diagnostic('Unix bind is blocked by this executor; running account commands on an isolated test HTTP listener.')
  t.after(async () => {
    await Promise.all([...cleanups.values()].map(cleanup => cleanup()))
    await rm(folder,{ recursive:true,force:true })
  })
  async function start(filename = dbPath, named = true, minPasswordLength, adminAccess) {
    const socket = join(folder,'identity-' + randomUUID() + '.sock')
    const options = { dbPath:filename,accessCode:code,adminAccess,...(named ? {
      accessMode:'account',sessionKey:key,minPasswordLength,...(unix ? { controlSocket:socket } : {}),
    } : {}) }
    const app = createApp('test',options)
    await once(app.listen(0,'127.0.0.1'),'listening')
    let endpoint = { socketPath:socket }
    let controlApp, controlStore
    if (named && !unix) {
      controlStore = createStore(filename,key,Date.now,minPasswordLength)
      controlApp = createAccountControl(controlStore.accounts)
      await once(controlApp.listen(0,'127.0.0.1'),'listening')
      endpoint = { host:'127.0.0.1',port:controlApp.address().port }
    }
    if (named && unix) {
      for (let attempt=0; attempt<50; attempt++) {
        const info = await stat(socket).catch(() => null)
        if (info && (info.mode & 0o777) === 0o600) break
        if (attempt === 49) assert.fail('Private control socket was not ready')
        await wait(10)
      }
    }
    const origin = 'http://127.0.0.1:' + app.address().port
    const close = async () => {
      if (controlApp) {
        await new Promise(resolve => controlApp.close(resolve))
        controlStore.db.close()
      }
      await new Promise(resolve => app.close(resolve))
      cleanups.delete(app)
    }
    cleanups.set(app,close)
    return { origin,manage:fields => control(endpoint,fields),close }
  }
  return { code, dbPath, folder, start }
}

async function signIn(origin, login, password) {
  const result = await call(origin,'/api/v1/sign-in',{ fields:{ login,password } })
  assert.equal(result.status,200)
  return { ...(await result.json()),cookie:result.headers.get('set-cookie').split(';')[0] }
}

test('named access: protected provisioning, role routing, mobile isolation and account revocation',async t => {
  const { start, code } = await fixture(t)
  const { manage,origin } = await start()
  const first = passphrase()
  const second = passphrase()
  assert.equal((await manage({ action:'provision',actor:'operator',login:'admin.ops',password:first })).status,200)
  assert.equal((await manage({ action:'provision',actor:'customer',login:'buyer.one',password:second })).status,200)
  assert.equal((await manage({ action:'provision',actor:'seller',login:'buyer.one',password:second })).status,409)
  assert.equal((await call(origin,'/api/v1/sign-in',{ fields:{ actor:'operator',code } })).status,401)
  assert.equal((await call(origin,'/api/v1/sign-in',{ fields:{ login:'admin.ops',password:first },headers:{ 'X-Forwarded-Host':'getitall.in' } })).status,404)
  assert.equal((await call(origin,'/products',{ headers:{ 'X-Forwarded-Host':'getitall.in' } })).status,200)
  assert.equal((await call(origin,'/command',{ fields:{ action:'list' } })).status,405)
  const form = await fetch(origin + '/sign-in')
  assert.match(await form.text(), /name="login"/)
  const signed = await fetch(origin + '/sign-in',{ redirect:'manual',method:'POST',
    body:new URLSearchParams({ login:'admin.ops',password:first }) })
  assert.equal(signed.headers.get('location'),'/dashboard')
  const operator = await signIn(origin,'ADMIN.OPS',first)
  assert.equal(operator.actor,'operator')
  assert.equal((await call(origin,'/dashboard/admin',{ cookie:operator.cookie })).status,200)

  const fakeVault = new Map()
  const mobile = createMobileClient({ origin,uuid:randomUUID,vault:{
    get:async key => fakeVault.get(key),set:async (key,value) => fakeVault.set(key,value),remove:async key => fakeVault.delete(key),
  } })
  const info = await mobile.accounts()
  assert.equal(info.accessMode,'account')
  assert.deepEqual(info.actors,[])
  await assert.rejects(mobile.signIn('admin.ops',first,'account'),{ status:401 })
  await mobile.signIn('buyer.one',second,'account')
  assert.equal(mobile.account.actor,'customer')
  const buyer = await signIn(origin,'buyer.one',second)
  assert.equal((await call(origin,'/dashboard/customer',{ cookie:buyer.cookie })).status,200)
  assert.equal((await call(origin,'/dashboard/admin',{ cookie:buyer.cookie })).status,403)
  assert.equal((await manage({ action:'disable',login:'buyer.one' })).body.result.revoked,2)
  assert.equal((await call(origin,'/api/v1/activity',{ cookie:buyer.cookie })).status,401)
  await assert.rejects(mobile.get('/session'),{ status:401 })
  assert.equal((await call(origin,'/api/v1/sign-in',{ fields:{ login:'buyer.one',password:second } })).status,401)
  const listed = (await manage({ action:'list' })).body.result
  const audit = (await manage({ action:'audit' })).body.result
  assert.ok(listed.some(item => item.login === 'buyer.one' && !item.enabled))
  assert.ok(audit.some(item => item.login === 'buyer.one' && item.event === 'disable'))
  const rendered = JSON.stringify({ listed,audit })
  assert.doesNotMatch(rendered,/verifier|"salt"|csrf|digest/)
  assert.ok(!rendered.includes(first) && !rendered.includes(second))
})

test('named access: lockout survives restart, reset invalidates sessions, and restore clears tokens',async t => {
  const { start,folder,dbPath } = await fixture(t)
  let current = await start()
  const first = passphrase()
  await current.manage({ action:'provision',actor:'customer',login:'buyer.lock',password:first })
  for (let attempt=0; attempt<5; attempt++) {
    assert.equal((await call(current.origin,'/api/v1/sign-in',{ fields:{ login:'buyer.lock',password:passphrase() } })).status,401)
  }
  await current.close()
  current = await start()
  assert.equal((await call(current.origin,'/api/v1/sign-in',{ fields:{ login:'buyer.lock',password:first } })).status,401)
  const reset = passphrase()
  assert.equal((await current.manage({ action:'reset',login:'buyer.lock',password:reset })).status,200)
  const a = await signIn(current.origin,'buyer.lock',reset)
  const revised = passphrase()
  assert.equal((await current.manage({ action:'reset',login:'buyer.lock',password:revised })).body.result.revoked,1)
  assert.equal((await call(current.origin,'/api/v1/activity',{ cookie:a.cookie })).status,401)
  const latest = await signIn(current.origin,'buyer.lock',revised)
  const copy = join(folder,'restored.sqlite')
  const receipt = JSON.parse(execFileSync(process.execPath,['backup.mjs','restore',dbPath,copy],{ encoding:'utf8' }))
  assert.equal(receipt.mode,'restore')
  const restored = await start(copy)
  assert.equal((await call(restored.origin,'/api/v1/activity',{ cookie:latest.cookie })).status,401)
  assert.equal((await signIn(restored.origin,'buyer.lock',revised)).actor,'customer')
  assert.equal((await current.manage({ action:'revoke',login:'buyer.lock' })).body.result.revoked,1)
  assert.equal((await call(current.origin,'/api/v1/activity',{ cookie:latest.cookie })).status,401)
})

test('named access: entering account mode clears demo sessions and validates session configuration',async t => {
  const { start,code } = await fixture(t)
  assert.throws(() => createApp('test',{ accessMode:'account',sessionKey:'short' }),/independent/)
  const prior = await start(undefined,false)
  const demo = await call(prior.origin,'/api/v1/sign-in',{ fields:{ actor:'customer',code } })
  assert.equal(demo.status,200)
  const demoCookie = demo.headers.get('set-cookie').split(';')[0]
  await prior.close()
  const next = await start()
  assert.equal((await call(next.origin,'/api/v1/activity',{ cookie:demoCookie })).status,401)
})

test('password minimum is configurable and stricter settings preserve existing sign-in',async t => {
  const { start } = await fixture(t)
  const len = async service => (await (await call(service.origin,'/api/v1/sign-in')).json()).minPasswordLength
  let service = await start()
  assert.equal(await len(service),6)
  const small = randomBytes(3).toString('hex')
  const provision = { action:'provision',actor:'operator',login:'local.admin' }
  assert.equal((await service.manage({ ...provision,password:small.slice(0,5) })).status,400)
  assert.equal((await service.manage({ ...provision,password:small })).status,200)
  const account = await signIn(service.origin,'local.admin',small)
  await service.close()

  service = await start(undefined,true,15)
  assert.equal(await len(service),15)
  assert.equal((await signIn(service.origin,'local.admin',small)).actor,'operator')
  assert.equal((await service.manage({ action:'reset',login:'local.admin',password:small })).status,400)
  assert.equal((await call(service.origin,'/dashboard/admin',{ cookie:account.cookie })).status,200)
  assert.equal((await service.manage({ action:'reset',login:'local.admin',password:passphrase() })).status,200)
  assert.equal((await call(service.origin,'/dashboard/admin',{ cookie:account.cookie })).status,401)
  assert.throws(() => createApp('test',{ accessMode:'account',sessionKey:randomBytes(32).toString('hex'),minPasswordLength:5 }),
    /whole number from 6 to 128/)
})

test('admin HTTPS verifies Cloudflare and keeps browser sessions bound to one identity',async t => {
  const { start } = await fixture(t)
  const host = 'admin.getitall.in'
  const issuer = 'https://marketplace-team.cloudflareaccess.com'
  const audience = 'a'.repeat(64)
  let now = Date.now()
  const signing = generateKeyPairSync('rsa',{ modulusLength:2048 })
  const rotated = generateKeyPairSync('rsa',{ modulusLength:2048 })
  const jwk = (key,kid) => ({ ...key.publicKey.export({ format:'jwk' }),kid,alg:'RS256',use:'sig' })
  let keys = [jwk(signing,'primary')]
  let fetches = 0
  let offline = false
  const { manage,origin } = await start(undefined,true,undefined,{
    host,issuer,audience,now:() => now,
    fetchKeys:async (url,options) => {
      assert.equal(url,issuer + '/cdn-cgi/access/certs')
      assert.equal(options.redirect,'error')
      fetches++
      if (offline) throw new Error('offline')
      return Response.json({ keys })
    },
  })
  const password = passphrase()
  const email = 'owner@example.com'
  for (const [actor,login] of [['operator','owner-admin'],['operator-two','mysuru-admin'],['customer','local-buyer']]) {
    assert.equal((await manage({ action:'provision',actor,login,password })).status,200)
  }
  assert.equal((await manage({ action:'bind-access',login:'local-buyer',email })).status,403)
  assert.equal((await manage({ action:'bind-access',login:'owner-admin',email:'Owner@Example.com' })).status,200)
  assert.equal((await manage({ action:'bind-access',login:'mysuru-admin',email })).status,409)
  const jwt = (overrides = {}, kid = 'primary', key = signing) => {
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
    const data = encode({ alg:'RS256',kid }) + '.' + encode({
      type:'app',iss:issuer,aud:[audience],exp:Math.floor(now / 1000) + 3600,sub:'access-user-1',email,...overrides,
    })
    return data + '.' + sign('RSA-SHA256',Buffer.from(data),key.privateKey).toString('base64url')
  }
  const browser = (path, { token, cookie, fields, postOrigin = 'https://' + host } = {}) => new Promise((resolve,reject) => {
    const body = fields ? new URLSearchParams(fields).toString() : undefined
    const client = request(origin + path,{
      method:fields ? 'POST' : 'GET',
      headers:{ Host:host, 'X-Forwarded-Proto':'https', 'Cf-Access-Authenticated-User-Email':email,
        ...(token ? { 'Cf-Access-Jwt-Assertion':token } : {}), ...(cookie ? { Cookie:cookie } : {}),
        ...(fields ? { Origin:postOrigin,'Content-Type':'application/x-www-form-urlencoded' } : {}),
      },
    },response => {
      const parts = []
      response.on('data',chunk => parts.push(chunk))
      response.on('end',() => resolve({ status:response.statusCode, headers:response.headers, body:Buffer.concat(parts).toString() }))
    })
    client.on('error',reject)
    client.end(body)
  })

  assert.equal((await browser('/dashboard/admin')).status,403)
  for (const token of [jwt({ aud:['wrong-app'] }),jwt({ type:'org' }),jwt({ iss:'https://other.cloudflareaccess.com' }),
    jwt({ exp:Math.floor(now / 1000) }),jwt({ nbf:Math.floor(now / 1000) + 30 })]) {
    assert.equal((await browser('/sign-in',{ token })).status,403)
  }
  assert.equal(fetches,0)
  assert.equal((await browser('/sign-in',{ token:jwt({},'primary',rotated) })).status,403)
  const token = jwt()
  assert.equal((await browser('/sign-in',{ token:jwt({ email:'stranger@example.com' }) })).status,403)
  assert.equal((await browser('/sign-in',{ token })).status,200)
  assert.equal(fetches,1)
  assert.equal((await browser('/api/v1/sign-in',{ token })).status,404)
  assert.equal((await browser('/api/v1/mobile/sign-in',{ token })).status,404)
  assert.equal((await browser('/sign-in',{ token,fields:{ login:'mysuru-admin',password } })).status,401)
  const fields = { login:'owner-admin',password }
  assert.equal((await browser('/sign-in',{ token,fields,postOrigin:'https://getitall.in' })).status,403)
  const login = await browser('/sign-in',{ token,fields })
  assert.equal(login.status,303)
  assert.equal(login.headers.location,'/dashboard/admin')
  assert.match(login.headers['set-cookie'][0],/^__Host-getitall_admin=[a-f0-9]{64}; HttpOnly; SameSite=Strict; Path=\/; Secure;/)
  const cookie = login.headers['set-cookie'][0].split(';')[0]
  const dashboard = await browser('/dashboard/admin',{ token,cookie })
  assert.equal(dashboard.status,200)
  assert.match(dashboard.body,/<h1>Main Admin<\/h1>/)
  assert.equal((await browser('/dashboard/admin',{ cookie })).status,403)
  assert.equal((await browser('/dashboard/admin',{ token:jwt({ sub:'new-subject' }),cookie })).status,401)
  const local = await signIn(origin,'owner-admin',password)
  assert.equal((await browser('/dashboard/admin',{ token,cookie:local.cookie.replace('getitall_session','__Host-getitall_admin') })).status,401)
  assert.equal((await call(origin,'/dashboard/admin',{ cookie:cookie.replace('__Host-getitall_admin','getitall_session') })).status,401)
  const forwarded = { 'X-Forwarded-Proto':'https' }
  assert.equal((await call(origin,'/products',{ headers:forwarded })).status,200)
  assert.equal((await call(origin,'/dashboard/admin',{ cookie:local.cookie,headers:forwarded })).status,404)
  assert.equal((await browser('/sign-out',{ token,cookie,fields:{ csrf:'wrong' } })).status,403)
  const csrf = dashboard.body.match(/name="csrf" value="([a-f0-9]+)"/)?.[1]
  assert.ok(csrf)
  const city = { city:'bengaluru',dashboard:'1',csrf }
  assert.equal((await browser('/city',{ token,cookie,fields:{ ...city,enabled:'0' } })).status,303)
  assert.match((await browser('/dashboard/admin',{ token,cookie })).body,/<p>Paused<\/p>/)
  assert.equal((await browser('/city',{ token,cookie,fields:{ ...city,enabled:'1' } })).status,303)
  assert.equal((await browser('/sign-out',{ token,cookie,fields:{ csrf } })).status,303)
  assert.equal((await browser('/dashboard/admin',{ token,cookie })).status,401)
  const second = await browser('/sign-in',{ token,fields })
  const secondCookie = second.headers['set-cookie'][0].split(';')[0]
  assert.equal((await manage({ action:'unbind-access',login:'owner-admin' })).status,200)
  assert.equal((await browser('/dashboard/admin',{ token,cookie:secondCookie })).status,403)
  assert.equal((await manage({ action:'bind-access',login:'owner-admin',email })).status,200)
  assert.equal((await browser('/dashboard/admin',{ token,cookie:secondCookie })).status,401)
  now += 31000
  keys = [jwk(rotated,'next')]
  assert.equal((await browser('/sign-in',{ token:jwt({},'next',rotated) })).status,200)
  assert.equal(fetches,2)
  now += 601000
  offline = true
  assert.equal((await browser('/sign-in',{ token:jwt({},'next',rotated) })).status,503)
  assert.equal(fetches,3)
  assert.throws(() => createApp('test',{ accessMode:'account',adminAccess:{ host,issuer } }),/Admin HTTPS requires/)
})
