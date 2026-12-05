import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const version = readFileSync(new URL('./VERSION', import.meta.url), 'utf8').trim()
const revisionUrl = new URL('./REVISION', import.meta.url)
const css = readFileSync(new URL('./style.css', import.meta.url), 'utf8')
const sections = {
  '/': {
    title: 'Shop products. Book local services.',
    description: 'Explore the Get It All marketplace sandbox with sample listings.',
    body: '<div class="links"><a href="/products">Browse products</a><a href="/services">Browse services</a></div>',
  },
  '/products': {
    title: 'Browse products',
    description: 'Sample products for the Bengaluru pilot.',
    body: '<ul class="cards"><li><h2>Desk lamp</h2><p>Home and lighting</p></li><li><h2>Tool kit</h2><p>Home improvement</p></li></ul>',
  },
  '/services': {
    title: 'Browse services',
    description: 'Sample local services for the Bengaluru pilot.',
    body: '<ul class="cards"><li><h2>Appliance setup</h2><p>Home installation</p></li><li><h2>Home cleaning</h2><p>Home care</p></li></ul>',
  },
}

function page({ title, description, body }, path) {
  const nav = [['/', 'Home'], ['/products', 'Products'], ['/services', 'Services']]
    .map(([url, label]) => `<a href="${url}"${path === url ? ' aria-current="page"' : ''}>${label}</a>`).join('')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} | Get It All</title>
<link rel="stylesheet" href="/style.css"></head><body><header><div class="wrap">
<a class="brand" href="/">Get It All</a><nav aria-label="Main navigation">${nav}</nav></div></header>
<main class="wrap"><p class="status">Sandbox · Sample listings only</p><h1>${title}</h1>
<p class="intro">${description}</p>${body}</main><footer class="wrap">By Core Eye Group</footer></body></html>`
}

export function createApp(revision = 'development') {
  return createServer((request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'")
    response.setHeader('Cache-Control', 'no-store')
    const send = (status, type, body) => {
      response.writeHead(status, { 'Content-Type': type })
      response.end(request.method === 'HEAD' ? undefined : body)
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD')
      return send(405, 'text/plain; charset=utf-8', 'Method not allowed')
    }
    const path = request.url.split('?', 1)[0]
    if (path === '/health') {
      return send(200, 'application/json; charset=utf-8',
        JSON.stringify({ project: 'getitall', status: 'ok', mode: 'sandbox', version, revision }))
    }
    if (path === '/style.css') return send(200, 'text/css; charset=utf-8', css)
    if (Object.hasOwn(sections, path)) return send(200, 'text/html; charset=utf-8', page(sections[path], path))
    return send(404, 'text/html; charset=utf-8', page({
      title: 'Page not found',
      description: 'Return to the marketplace to keep browsing.',
      body: '<div class="links"><a href="/">Back to home</a></div>',
    }, path))
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.GETITALL_PORT ?? '18981')
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid GETITALL_PORT')
  let revision = 'development'
  try {
    revision = readFileSync(revisionUrl, 'utf8').trim()
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  createApp(revision).listen(port, '127.0.0.1')
}
