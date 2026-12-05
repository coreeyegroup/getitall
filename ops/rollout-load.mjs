/**
 * rollout-load.mjs · CI capacity check for city rollout intake.
 *
 * Purpose: Drive concurrent synthetic orders against a temporary sandbox and assert intake limits hold.
 * Must never: point at a real deployment or real data.
 * Dependencies: app.mjs. Consumers: .github/workflows/sandbox.yml.
 */
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'
import { createApp } from '../app.mjs'

const count = Number(process.argv[2] ?? 40)
if (!Number.isInteger(count) || count < 3 || count > 100) {
  console.error('Usage: node ops/rollout-load.mjs [concurrent customers: 3–100]')
  process.exit(2)
}
const directory = await mkdtemp(join(tmpdir(),'getitall-load-'))
const dbPath = join(directory,'isolated.sqlite')
const code = randomBytes(28).toString('hex')
let app
try {
  app = createApp('capacity-rehearsal', { dbPath, accessCode:code })
  await once(app.listen(0,'127.0.0.1'),'listening')
  const base = 'http://127.0.0.1:' + app.address().port + '/api/v1'
  const db = new DatabaseSync(dbPath)
  const actors = Array.from({ length:count },(_,i) => 'load-' + i)
  db.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE')
  const actor = db.prepare('INSERT INTO actor VALUES (?,?)')
  const grant = db.prepare("INSERT INTO grant_scope VALUES (?,'customer','mysuru','')")
  const invite = db.prepare("INSERT INTO city_invite VALUES ('mysuru',?)")
  for (const id of actors) {
    actor.run(id,'Synthetic ' + id)
    grant.run(id)
    invite.run(id)
  }
  db.exec('COMMIT')
  db.close()

  async function login(id) {
    const signedIn = await fetch(base + '/sign-in',{
      method:'POST',headers:{ 'content-type':'application/json' },body:JSON.stringify({ actor:id,code }),
    })
    assert.equal(signedIn.status,200)
    const { csrf } = await signedIn.json()
    const cookie = signedIn.headers.get('set-cookie').split(';')[0]
    return (path,body) => fetch(base + path,{
      method:body ? 'POST' : 'GET', headers:{ cookie,'content-type':'application/json','x-csrf-token':csrf },
      body:body ? JSON.stringify(body) : undefined,
    })
  }

  async function expect(response,status = 200) {
    const reply = await response
    const value = await reply.json()
    assert.equal(reply.status,status,JSON.stringify(value))
    return value
  }

  const [ops,checker,provider] = await Promise.all(['operator-two','launch-review','provider-mysuru'].map(login))
  const command = (client,path,action,fields = {}) => client(path,{ action,commandId:randomUUID(),...fields })
  const scope = { city:'mysuru',org:'field' }
  await expect(command(provider,'/service-action','apply_provider',{ ...scope,note:'Synthetic qualifications' }))
  await expect(command(ops,'/service-action','review_provider',{ ...scope,provider:'provider-mysuru',decision:'approved' }))
  await expect(command(provider,'/service-action','publish_package',{ ...scope,name:'Load rehearsal',note:'Synthetic appointment',minutes:'60',price:'50000' }))
  const offer = (await expect(provider('/service-desk'))).packages[0]
  const date = new Date(Date.now()+4*86400000+19800000).toISOString().slice(0,11)
  await expect(command(provider,'/service-action','publish_slot',{ ...scope,package:offer.id,start:date + '11:00' }))
  await expect(command(ops,'/rollout-action','save_policy',{
    city:'mysuru', zone:'Vijayanagar', products:'1', services:'1', owner:'operator-two', hours:'09:00–18:00 India time',
    evidence:'Isolated capacity rehearsal',version:'1',
  }))
  await expect(command(ops,'/rollout-action','request_rollout',{ city:'mysuru' }))
  await expect(command(checker,'/rollout-action','approve_rollout',{ city:'mysuru' }))
  const { listings } = await expect(ops('/services?city=mysuru'))
  const slot = listings.find(row => row.name === 'Load rehearsal').id

  const buyers = await Promise.all(actors.map(login))
  const carts = await Promise.all(buyers.map(async buyer => {
    await expect(command(buyer,'/product-action','cart_item',{ listing:'mysuru-lamp',quantity:'1' }))
    return expect(buyer('/cart'))
  }))
  async function measure(requests, successes, name) {
    const samples = await Promise.all(requests.map(async request => {
      const start = performance.now()
      const response = await request()
      await response.json()
      return { status:response.status, ms:performance.now()-start }
    }))
    assert.equal(samples.filter(x => x.status === 200).length,successes)
    assert.equal(samples.filter(x => x.status === 409).length,count-successes)
    const times = samples.map(x => x.ms).sort((a,b) => a-b)
    return { scenario:name, requests:count, reserved:successes, capacity_rejections:count-successes,
      p95_ms:Math.round(times[Math.ceil(times.length*0.95)-1]) }
  }

  const products = await measure(buyers.map((buyer,i) => () => command(buyer,'/product-action','hold_cart',{
    quote:carts[i].quote,key:randomUUID(),zone:'Vijayanagar',
  })),2,'Mysuru last two product units')
  const services = await measure(buyers.map(buyer => () => command(buyer,'/service-action','reserve',{
    slot,amount:'50000',zone:'Vijayanagar',
  })),1,'Mysuru one provider appointment')
  console.log(JSON.stringify({ environment:'isolated loopback sandbox', city:'mysuru', results:[products,services] },null,2))
} finally {
  if (app?.listening) await new Promise(resolve => app.close(resolve))
  await rm(directory,{ recursive:true,force:true })
}
