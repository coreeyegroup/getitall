import assert from 'node:assert/strict'
import { once } from 'node:events'
import { after, before, test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createApp } from './app.mjs'

const revision = '7'.repeat(40)
const app = createApp(revision)
let base

before(async () => {
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  base = `http://127.0.0.1:${app.address().port}`
})

after(async () => {
  await new Promise((resolve, reject) => app.close(error => error ? reject(error) : resolve()))
})

test('identifies the running commit and sandbox', async () => {
  const response = await fetch(`${base}/health`)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    project: 'getitall', status: 'ok', mode: 'sandbox', version: readFileSync(new URL('./VERSION', import.meta.url), 'utf8').trim(), revision,
  })
})

test('navigates to the sample products and services', async () => {
  const home = await fetch(base)
  assert.equal(home.status, 200)
  const html = await home.text()
  assert.match(html, /href="\/products"/)
  assert.match(html, /href="\/services"/)
  for (const [path, expected] of [['/products', 'Desk lamp'], ['/services', 'Appliance setup']]) {
    const response = await fetch(base + path)
    assert.equal(response.status, 200)
    assert.match(await response.text(), new RegExp(expected))
  }
  const stylesheet = await fetch(base + '/style.css')
  assert.equal(stylesheet.status, 200)
  assert.match(stylesheet.headers.get('content-type'), /^text\/css/)
})

test('handles HEAD, unsupported methods, and unknown paths', async () => {
  const head = await fetch(base + '/health', { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
  const post = await fetch(base + '/products', { method: 'POST' })
  assert.equal(post.status, 405)
  assert.equal(post.headers.get('allow'), 'GET, HEAD')
  const missing = await fetch(base + '/missing')
  assert.equal(missing.status, 404)
  assert.match(await missing.text(), /Back to home/)
})

test('lets browsers send their real origin on form posts through the tunnel', async () => {
  // With Referrer-Policy: no-referrer, browsers send "Origin: null" on form posts and every sign-in was refused.
  const page = await fetch(base + '/sign-in')
  assert.equal(page.headers.get('referrer-policy'), 'same-origin')
  const post = origin => fetch(base + '/sign-in', {
    method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'actor=customer&code=x',
  })
  assert.equal((await post(base)).status, 503)
  assert.equal((await post('null')).status, 403)
})
