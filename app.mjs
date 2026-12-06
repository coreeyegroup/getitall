/**
 * app.mjs · HTTP server, routing and page rendering for the sandbox.
 *
 * Purpose: Turn browser, JSON API and mobile requests into calls on store modules; enforce loopback origin, CSRF, sessions, security headers and request size limits.
 * Must never: write SQL itself, trust a client-supplied actor or role, or expose stack traces to clients.
 * Dependencies: store.mjs and the *-pages.mjs renderers. Consumers: ops/getitall.service (via the release start script), tests.
 */
import { createServer } from 'node:http'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createStore, DomainError } from './store.mjs'
import { productPages } from './product-pages.mjs'
import { servicePages } from './service-pages.mjs'
import { dashboardPages, dashboardTitles } from './dashboard-pages.mjs'
import { commissionPages } from './commission-pages.mjs'
import { settingsPages } from './settings-pages.mjs'
import { partnerPages } from './partner-pages.mjs'
import { taxPages, DOCUMENT_TITLES } from './tax-pages.mjs'
import { inventoryPages } from './inventory-pages.mjs'
import { gatewayPages } from './gateway-pages.mjs'
import { MAX_DOCUMENT_BYTES } from './partners.mjs'
import { createAccountControl } from './account-control.mjs'
import { createAccessGateway } from './access-gateway.mjs'

const version = readFileSync(new URL('./VERSION', import.meta.url), 'utf8').trim()
const css = readFileSync(new URL('./style.css', import.meta.url), 'utf8')
const htmlType = 'text/html; charset=utf-8'
const jsonType = 'application/json; charset=utf-8'
const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character])
const money = (minor, currency) => new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(minor / 100)
const date = (value, timezone = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: timezone,
}).format(new Date(value))
const labels = {
  paid: 'Payment simulated', packed: 'Packed', shipped: 'Shipped', assigned: 'Assigned',
  accepted: 'Accepted', arrived: 'Arrived', completed: 'Completed', refunded: 'Refunded',
  refund_requested: 'Refund requested', paid_out: 'Payout simulated', reconciled: 'Reconciled',
  pack: 'Mark packed', ship: 'Mark shipped', deliver: 'Confirm delivery',
  assign: 'Assign professional', accept: 'Accept booking', decline: 'Decline assignment',
  arrive: 'Record arrival', complete: 'Complete job', cancel: 'Cancel and refund',
  request_refund: 'Request a refund', approve_refund: 'Approve full refund',
  payout: 'Simulate payout', reconcile: 'Compare payout with sandbox report',
  reconciliation_mismatch: 'Payout report mismatch',
}

function page(path, session, title, body) {
  const navigation = [['/', 'Home'], ['/products', 'Shop'], ['/services', 'Book services'],
    ...(session ? [['/activity', 'Activity'], ['/dashboard', 'Dashboard']] : [['/sign-in', 'Sign in']])]
  const nav = navigation.map(([url, label]) => `<a href="${url}"${path === url ? ' aria-current="page"' : ''}>${label}</a>`).join('')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)} | Get It All</title>
<link rel="stylesheet" href="/style.css"></head><body><a class="skip" href="#main">Skip to content</a>
<header><div class="wrap"><a class="brand" href="/">Get It All</a><nav aria-label="Main navigation">${nav}</nav></div></header>
<main id="main" class="wrap"><p class="status">Sandbox · Simulated transactions${session ? ' · ' + escape(session.name) : ''}</p>
<h1>${escape(title)}</h1>${body}</main><footer class="wrap">By Core Eye Group</footer></body></html>`
}

function form(target, session, controls, label, fields = {}) {
  const hidden = Object.entries({ ...fields, ...(session ? { csrf: session.csrf } : {}) })
    .map(([key, value]) => `<input type="hidden" name="${escape(key)}" value="${escape(value)}">`).join('')
  return `<form method="post" action="${target}">${hidden}${controls}<button>${label}</button></form>`
}

async function readBody(request, api, limit = 8192) {
  const type = request.headers['content-type']?.split(';')[0]?.trim()
  if (type !== (api ? 'application/json' : 'application/x-www-form-urlencoded')) {
    throw new DomainError(415, 'Unsupported request format.')
  }
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) throw new DomainError(413, 'Request too large.')
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  if (!api) return Object.fromEntries(new URLSearchParams(raw))
  try {
    const fields = JSON.parse(raw)
    if (!fields || Array.isArray(fields) || typeof fields !== 'object') throw new Error('Invalid fields')
    return fields
  } catch {
    throw new DomainError(400, 'Expected a JSON object.')
  }
}

function checkOrigin(request) {
  const { origin, host } = request.headers
  const allowed = typeof host === 'string' && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?$/.test(host)
  if (!allowed || (origin && origin !== `http://${host}`) || request.headers['sec-fetch-site'] === 'cross-site') {
    throw new DomainError(403, 'Open the loopback sandbox directly or through its SSH tunnel.')
  }
}

function hasAccessCode(input, configured) {
  if (!configured || configured.length < 24 || typeof input !== 'string') return false
  const supplied = Buffer.from(input)
  const expected = Buffer.from(configured)
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

function transactionList(rows) {
  if (!rows.length) return '<p>No transactions yet.</p>'
  return `<ul class="cards">${rows.map(row => `<li><h2><a href="/activity/${row.id}">${escape(row.description)}</a></h2>
    <p>${escape(row.zone)} · ${escape(labels[row.state])}</p><p>${money(row.amount, row.currency)}</p></li>`).join('')}</ul>`
}

const productView = productPages({ escape, form, money, date })
const serviceView = servicePages({ escape, form, money, date })
const dashboardView = dashboardPages({ escape, form, money, date })
const commissionView = commissionPages({ escape, form, date })
const settingsView = settingsPages({ escape, form, money, date })
const partnerView = partnerPages({ escape, form, date })
const taxView = taxPages({ escape, form, money, date })
const inventoryView = inventoryPages({ escape, form, date })
const gatewayView = gatewayPages({ escape, form, money, date })
const words = key => String(key ?? '').replaceAll('_', ' ')
// Order or booking, fulfilment or visit, and payment are separate answers (DEC-6).
function statusPanel(status, payments, currency) {
  if (!status) return ''
  const parts = Object.entries(status).filter(([, value]) => value && value !== 'not_applicable')
    .map(([key, value]) => `<span>${escape(words(key))}: <strong>${escape(words(value))}</strong></span>`).join(' · ')
  const charges = (payments ?? []).map(item => `<li>${escape(item.purpose === 'charge' ? 'Charge' : 'Extra')} · ${money(item.amount, item.currency ?? currency)}
    · ${escape(words(item.state))}${item.refunded ? ' · refunded ' + money(item.refunded, item.currency ?? currency) : ''}</li>`).join('')
  return `<p class="status-panel">${parts}</p>${charges ? '<details><summary>Payments</summary><ul>' + charges + '</ul></details>' : ''}`
}
// Operations control tower (DEC-14): what is late or about to be, worst first, with the next action.
function controlTower(cities) {
  return cities.map(city => `<section><h2>${escape(city.name)}</h2>
    <p>Promises: accept within ${city.level.accept_minutes} min · dispatch within ${city.level.dispatch_hours} h ·
    assign ${city.level.assign_lead_minutes} min before a visit · arrive within ${city.level.arrival_grace_minutes} min of the start.</p>
    ${city.items.length ? '<ul class="cards">' + city.items.map(item => `<li><h3><a href="${escape(item.href)}">${escape(item.title)}</a></h3>
      <p><strong>${escape(item.problem)}</strong> · ${item.overdue_minutes >= 0 ? item.overdue_minutes + ' min overdue' : 'due in ' + -item.overdue_minutes + ' min'}</p>
      <p>Next: ${escape(item.next)}</p></li>`).join('') + '</ul>' : '<p>Nothing at risk right now.</p>'}</section>`).join('')
}
const mobileReads = new Set(['/health', '/sign-in', '/session', '/activity', '/cart', '/products', '/services'])
const mobileWrites = new Set(['/sign-in', '/sign-out', '/product-action', '/service-action', '/checkout', '/action'])
const mobileActions = {
  '/product-action': new Set(['cart_item', 'hold_cart', 'cancel_hold', 'request_return', 'open_case']),
  '/service-action': new Set(['reserve', 'cancel_hold', 'reschedule', 'support', 'safety', 'decide_extra', 'accept_rework_slot']),
  '/action': new Set(['cancel', 'request_refund']),
}

export function createApp(revision = 'development', options = {}) {
  const mode = options.accessMode ?? 'demo'
  if (!['demo','account'].includes(mode)) throw new Error('GETITALL_ACCESS_MODE must be demo or account.')
  const named = mode === 'account'
  const admin = createAccessGateway(options.adminAccess ?? {}, named)
  const configuredMinimum = options.minPasswordLength ?? '6'
  const minPasswordLength = Number(configuredMinimum)
  if (named && (!/^\d{1,3}$/.test(configuredMinimum) || minPasswordLength < 6 || minPasswordLength > 128)) {
    throw new Error('GETITALL_PASSWORD_MIN_LENGTH must be a whole number from 6 to 128.')
  }
  if (named && (!/^[a-f0-9]{64}$/.test(options.sessionKey ?? '') || options.sessionKey === options.accessCode)) {
    throw new Error('Named-account mode requires an independent 64-character hex GETITALL_SESSION_KEY.')
  }
  const demo = typeof options.accessCode === 'string' && options.accessCode.length >= 24
  const accessEnabled = named || demo
  const store = createStore(options.dbPath ?? ':memory:', named ? options.sessionKey : demo ? options.accessCode : randomUUID(), options.now, minPasswordLength,
    options.documentDir)
  store.accounts.setMode(mode)
  const authentication = named ? store.accounts : store
  const signInAttempts = new Map()
  const mobileCustomer = actor => {
    const roles = store.roles(actor)
    return roles.length === 1 && roles[0] === 'customer'
  }
  // Screens that are not tied to a city dashboard: supplier workspace, platform settings, commission rules.
  const roleLinks = actor => {
    const links = [
      ...(store.suppliers.organisations(actor).length ? [['/supplier', 'Supplier workspace']] : []),
      ...(store.settings.isAdmin(actor) ? [['/settings', 'Platform settings']] : []),
      ...(store.roles(actor).includes('finance') ? [['/commission', 'Commission rules']] : []),
      ...(store.roles(actor).includes('operator') ? [['/operations', 'Control tower'], ['/partner-review', 'Partner verification']] : []),
      ...(store.partners.memberOrgs(actor).length ? [['/partner', 'Business verification']] : []),
      ...(store.roles(actor).some(role => ['seller', 'operator'].includes(role)) ? [['/inventory', 'Stock and locations']] : []),
      ...(store.settings.isAdmin(actor) || store.roles(actor).some(role => ['operator', 'finance'].includes(role)) ? [['/payments-setup', 'Payment providers']] : []),
      ['/tax', 'Invoices and statements'],
    ]
    return links.length ? `<div class="links">${links.map(([href, label]) => `<a href="${href}">${label}</a>`).join('')}</div>` : ''
  }
  const app = createServer(async (request, response) => {
    const requestId = randomUUID()
    response.setHeader('X-Request-Id', requestId)
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
    // same-origin, not no-referrer: with no-referrer, browsers send "Origin: null" on form posts (Fetch standard), which
    // checkOrigin must reject, so browser sign-in through the SSH tunnel failed. same-origin still sends nothing to
    // other sites.
    response.setHeader('Referrer-Policy', 'same-origin')
    response.setHeader('X-Robots-Tag', 'noindex, nofollow')
    response.setHeader('Cache-Control', 'no-store')
    const send = (status, type, content) => {
      response.writeHead(status, { 'Content-Type': type })
      response.end(request.method === 'HEAD' ? undefined : content)
    }
    const json = (status, data) => send(status, jsonType, JSON.stringify(data))
    const redirect = location => { response.writeHead(303, { Location: location }); response.end() }
    const url = request.url.startsWith('/') && !request.url.startsWith('//')
      ? URL.parse('http://localhost' + request.url) : null
    if (!url) return json(400, { error: 'Invalid request target.', requestId })
    const path = url.pathname
    const api = path.startsWith('/api/v1/')
    const mobile = path.startsWith('/api/v1/mobile/')
    const route = mobile ? path.slice('/api/v1/mobile'.length) : api ? path.slice(7) : path
    const channel = mobile ? 'mobile' : 'web'
    const hosted = Boolean(admin && request.headers.host === admin.host)
    const cookieName = hosted ? '__Host-getitall_admin' : 'getitall_session'
    const cookieFlags = 'HttpOnly; SameSite=Strict; Path=/' + (hosted ? '; Secure' : '')
    const cookie = request.headers.cookie?.match(hosted
      ? /(?:^|;\s*)__Host-getitall_admin=([a-f0-9]{64})(?:;|$)/
      : /(?:^|;\s*)getitall_session=([a-f0-9]{64})(?:;|$)/)?.[1]
    const token = mobile ? request.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1] : cookie
    let identity, scope
    const eligible = candidate => (!mobile || mobileCustomer(candidate)) &&
      (!hosted || store.accounts.accessActor(identity.email) === candidate)
    const readSession = () => {
      const current = accessEnabled && token ? authentication.session(token, channel, scope) : undefined
      return current && eligible(current.actor_id) ? current : undefined
    }
    let session
    const render = (status, title, body) => send(status, htmlType, page(path, session, title, body))
    try {
      if (hosted) {
        if (api || path === '/health') throw new DomainError(404, 'Endpoint not found.')
        if (request.method === 'POST' && request.headers.origin !== admin.origin) {
          throw new DomainError(403, 'Open the admin dashboard directly and retry the action.')
        }
        identity = await admin.authenticate(request.headers['cf-access-jwt-assertion'])
        if (identity.unavailable) throw new DomainError(503, 'Cloudflare Access verification is temporarily unavailable.')
        if (!identity.email || !store.accounts.accessActor(identity.email)) {
          throw new DomainError(403, 'This dashboard requires an approved Cloudflare Access account.')
        }
        scope = [identity.subject, identity.email]
        if (path === '/' && ['GET','HEAD'].includes(request.method)) return redirect('/dashboard/admin')
      } else {
        checkOrigin(request)
      }
      const proxied = ['forwarded','x-forwarded-host','x-forwarded-for','x-forwarded-proto']
        .some(header => request.headers[header] !== undefined)
      if (named && !hosted && proxied && (!['GET','HEAD'].includes(request.method) ||
          !/^(?:\/|\/products|\/services|\/style\.css|\/listing\/[a-z0-9-]{1,50})$/.test(path))) {
        throw new DomainError(404, 'Private operations require direct sandbox access.')
      }
      // Provider webhooks (stage 4): no session or CSRF; the provider's signature on the raw body is the check
      // (gateways.mjs). Direct (loopback) access only in the sandbox, like every other private route.
      const webhook = api && !mobile && route.match(/^\/payment-webhook\/([a-z_]{1,32})$/)?.[1]
      if (webhook) {
        if (request.method !== 'POST') throw new DomainError(405, 'Method not allowed.')
        const chunks = []
        let size = 0
        for await (const chunk of request) {
          size += chunk.length
          if (size > 65536) throw new DomainError(413, 'Request too large.')
          chunks.push(chunk)
        }
        const outcome = store.gateways.receive(webhook, Buffer.concat(chunks).toString('utf8'), request.headers)
        return json(outcome.status, outcome.body)
      }
      session = readSession()
      let actor = session?.actor_id
      const details = route.match(/^\/activity\/([a-f0-9-]{36})$/)?.[1]
      const productId = route.match(/^\/product-orders\/([a-f0-9-]{36})$/)?.[1]
      const serviceId = route.match(/^\/service-bookings\/([a-f0-9-]{36})$/)?.[1]
      const dashboard = route.match(/^\/dashboard\/(admin|distributor|provider|customer)$/)?.[1]
      const offerId = route.match(/^\/listing\/([a-z0-9-]{1,50})$/)?.[1]
      const packageId = route.match(/^\/service-package\/([a-z0-9-]{1,50})$/)?.[1]
      const documentId = route.match(/^\/partner-document\/([a-f0-9-]{36})$/)?.[1]
      const taxDocumentId = route.match(/^\/tax-document\/([a-f0-9-]{36})$/)?.[1]
      const statementId = route.match(/^\/payout-statement\/([a-f0-9-]{36})$/)?.[1]
      if (mobile) {
        if (request.method === 'POST' && !mobileWrites.has(route) ||
            ['GET','HEAD'].includes(request.method) && !(mobileReads.has(route) || details || productId || serviceId || offerId)) {
          throw new DomainError(404, 'Mobile endpoint not found.')
        }
        if (route !== '/health' && route !== '/sign-in' && !session) throw new DomainError(401, 'Sign in to continue.')
        if (request.method === 'GET' || request.method === 'HEAD') {
          if (route === '/session') return json(200, { contract: 1, actor: session.actor_id, name: session.name })
          if (route === '/activity') {
            store.product.expire()
            store.service.expire()
            return json(200, { items: store.mobileActivity(actor) })
          }
        }
      }

      if (request.method === 'POST') {
        const signIn = route === '/sign-in'
        const allowed = ['/sign-in', '/sign-out', '/checkout', '/city', '/action', '/product-action', '/service-action', '/rollout-action', '/commission-action',
          '/settings-action', '/supplier-action', '/partner-action', '/partner-document', '/inventory-action', '/payments-action'].includes(route)
        if (!allowed) {
          response.setHeader('Allow', 'GET, HEAD')
          throw new DomainError(405, 'Method not allowed.')
        }
        // Partner documents arrive as multipart/form-data (the only route that takes files), up to 3 MB.
        if (route === '/partner-document') {
          session = readSession()
          if (!session) throw new DomainError(401, 'Sign in to continue.')
          const type = request.headers['content-type'] ?? ''
          if (!/^multipart\/form-data;\s*boundary=/i.test(type)) throw new DomainError(415, 'Unsupported request format.')
          const chunks = []
          let size = 0
          for await (const chunk of request) {
            size += chunk.length
            if (size > MAX_DOCUMENT_BYTES + 65536) throw new DomainError(413, 'Files can be up to 3 MB.')
            chunks.push(chunk)
          }
          let data
          try {
            data = await new Response(Buffer.concat(chunks), { headers: { 'content-type': type } }).formData()
          } catch {
            throw new DomainError(400, 'The upload could not be read.')
          }
          const value = name => typeof data.get(name) === 'string' ? data.get(name) : undefined
          if (session.csrf !== (api ? request.headers['x-csrf-token'] : value('csrf'))) throw new DomainError(403, 'Refresh the page and retry the action.')
          const file = data.get('file')
          if (!(file instanceof Blob) || !file.size) throw new DomainError(400, 'Choose a file to upload.')
          const location = store.partners.addDocument(session.actor_id, { commandId: value('commandId'), org: value('org'), kind: value('kind') },
            { name: file.name, bytes: Buffer.from(await file.arrayBuffer()) })
          return api ? json(200, { location }) : redirect(location)
        }
        // Provider reports pasted for reconciliation can be larger than an ordinary form.
        const fields = await readBody(request, api, route === '/payments-action' ? 131072 : 8192)
        if (signIn) {
          if (!accessEnabled) throw new DomainError(503, 'Sandbox sign-in is disabled. Configure the local access code.')
          const now = Date.now()
          const bucket = hosted ? store.accounts.accessActor(identity.email) : request.socket.remoteAddress
          let window = signInAttempts.get(bucket)
          if (!window || now >= window.until) {
            window = { attempts: 0, until: now + 60000 }
            signInAttempts.set(bucket, window)
          }
          if (window.attempts >= 10) throw new DomainError(429, 'Too many attempts. Try again in a minute.')
          let profile, next
          try {
            if (named) {
              const signedIn = await authentication.signIn(fields.login,fields.password,channel,eligible,scope)
              next = signedIn.token
            } else {
              if (typeof fields.actor !== 'string' || !hasAccessCode(fields.code, options.accessCode) || !eligible(fields.actor)) {
                throw new DomainError(401, 'Sandbox sign-in failed.')
              }
              next = store.signIn(fields.actor,channel)
            }
            profile = authentication.session(next,channel,scope)
            if (!profile) throw new DomainError(401, 'Sign-in failed.')
          } catch (error) {
            if (error.status === 401) window.attempts += 1
            throw error
          }
          if (token) authentication.signOut(token,channel,scope)
          if (mobile) return json(200, { contract:1,actor:profile.actor_id,name:profile.name,token:next,csrf:profile.csrf })
          response.setHeader('Set-Cookie', `${cookieName}=${next}; ${cookieFlags}; Max-Age=28800`)
          return api ? json(200, { actor:profile.actor_id,csrf:profile.csrf }) : redirect(hosted ? '/dashboard/admin' : '/dashboard')
        }

        session = readSession()
        actor = session?.actor_id
        if (!session) throw new DomainError(401, 'Sign in to continue.')
        if (session.csrf !== (api ? request.headers['x-csrf-token'] : fields.csrf)) {
          throw new DomainError(403, 'Refresh the page and retry the action.')
        }
        for (const value of Object.values(fields)) {
          if (typeof value !== 'string') throw new DomainError(400, 'All command fields must be strings.')
        }
        if (mobile && mobileActions[route] && !mobileActions[route].has(fields.action)) {
          throw new DomainError(403, 'Action unavailable to mobile customers.')
        }
        if (route === '/sign-out') {
          authentication.signOut(token, channel, scope)
          if (mobile) return json(200, { signedOut: true })
          response.setHeader('Set-Cookie', `${cookieName}=; ${cookieFlags}; Max-Age=0`)
          return api ? json(200, { signedOut: true }) : redirect(hosted ? '/sign-in' : '/')
        }
        if (route === '/service-action') {
          const location = store.service.command(actor, fields)
          return api ? json(200, { location }) : redirect(location)
        }
        if (route === '/commission-action') {
          const location = store.commission.command(actor, fields)
          return api ? json(200, { location }) : redirect(location)
        }
        if (route === '/payments-action') {
          const location = store.gateways.command(actor, fields)
          return api ? json(200, { location }) : redirect(location)
        }
        if (route === '/inventory-action') {
          const location = store.inventory.command(actor, fields)
          return api ? json(200, { location }) : redirect(location)
        }
        if (route === '/partner-action') {
          const location = store.partners.command(actor, fields)
          return api ? json(200, { location }) : redirect(location)
        }
        if (route === '/settings-action' || route === '/supplier-action') {
          const location = (route === '/settings-action' ? store.settings : store.suppliers).command(actor, fields)
          return api ? json(200, { location }) : redirect(location)
        }
        if (route === '/product-action') {
          const location = store.product.command(actor, fields)
          return api ? json(200, { location }) : redirect(location)
        }
        if (route === '/checkout') {
          store.product.expire()
          store.service.expire()
          if (mobile && store.listing(fields.listing ?? '')?.kind !== 'service') {
            throw new DomainError(409, 'Use the product cart for product checkout.')
          }
          const id = store.checkout(actor, fields)
          return api ? json(200, { id }) : redirect('/activity/' + id)
        }
        if (route === '/rollout-action') {
          store.rollout.command(actor, fields)
          const location = '/dashboard/admin?city=' + encodeURIComponent(fields.city)
          return api ? json(200, { location }) : redirect(location)
        }
        if (route === '/city') {
          store.setCity(actor, fields.city ?? '', fields.enabled)
          return api ? json(200, { city: fields.city, enabled: fields.enabled === '1' }) : redirect(fields.dashboard === '1' ? '/dashboard/admin' : '/workspace')
        }
        if (!/^[a-f0-9-]{36}$/.test(fields.id)) throw new DomainError(400, 'Invalid transaction reference.')
        const matched = store.transition(actor, fields.id, fields.action, fields)
        if (!matched) throw new DomainError(409, 'Payout report does not match. The transaction remains open.')
        return api ? json(200, { id: fields.id }) : redirect('/activity/' + fields.id)
      }

      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.setHeader('Allow', 'GET, HEAD')
        throw new DomainError(405, 'Method not allowed.')
      }
      if (dashboard || route === '/dashboard') {
        if (!actor) throw new DomainError(401, 'Sign in to continue.')
        const choices = store.dashboard.choices(actor)
        if (!dashboard) {
          if (api) return json(200, { choices, supplier: store.suppliers.organisations(actor).length > 0, settings: store.settings.isAdmin(actor) })
          const links = roleLinks(actor)
          const supplier = store.suppliers.organisations(actor).length > 0
          const settings = store.settings.isAdmin(actor)
          if (choices.length === 1 && !supplier && !settings) return redirect('/dashboard/' + choices[0])
          if (!choices.length && supplier && !settings) return redirect('/supplier')
          return render(200, 'Choose dashboard', (choices.length ? dashboardView.chooser(choices) : links ? '' :
            '<p>This account has no dashboard scope.</p>') + links + form('/sign-out',session,'','Sign out'))
        }
        store.product.expire()
        store.service.expire()
        const record = store.dashboard.read(actor,dashboard,url.searchParams.get('city') ?? '')
        return api ? json(200,record) : render(200,dashboardTitles[dashboard],roleLinks(actor) + dashboardView.render(session,record,choices))
      }
      if (route === '/commission') {
        if (!actor) throw new DomainError(401, 'Sign in to continue.')
        const record = store.commission.view(actor)
        if (api) return json(200, record)
        const choices = { organizations: store.organizations(),
          categories: ['product', 'service'].flatMap(kind => store.catalogue.categories(kind).map(item => ({ ...item, kind }))) }
        return render(200, 'Commission rules', commissionView.render(session, record, choices))
      }
      if (route === '/settings') {
        if (!actor) throw new DomainError(401, 'Sign in to continue.')
        const record = store.settings.view(actor)
        return api ? json(200, record) : render(200, 'Platform settings', settingsView.settings(session, record))
      }
      if (packageId) {
        store.service.expire()
        const pkg = store.service.servicePackage(packageId)
        if (!pkg) throw new DomainError(404, 'Service package unavailable.')
        return api ? json(200, pkg) : render(200, pkg.name, serviceView.packagePage(session, pkg))
      }
      if (route === '/operations') {
        if (!actor) throw new DomainError(401, 'Sign in to continue.')
        store.product.expire()
        store.service.expire()
        const cities = store.fulfilment.atRisk(actor)
        return api ? json(200, { cities }) : render(200, 'Control tower', controlTower(cities))
      }
      if (route === '/payments-setup') {
        if (!session) throw new DomainError(401, 'Sign in to continue.')
        const record = store.gateways.view(actor)
        return api ? json(200, record) : render(200, 'Payment providers', gatewayView.view(session, record))
      }
      if (route === '/inventory') {
        if (!actor) throw new DomainError(401, 'Sign in to continue.')
        store.product.expire()
        const record = store.inventory.view(actor)
        return api ? json(200, record) : render(200, 'Stock and locations', inventoryView.view(session, record))
      }
      if (route === '/tax' || taxDocumentId || statementId) {
        if (!actor) throw new DomainError(401, 'Sign in to continue.')
        if (taxDocumentId) {
          const doc = store.taxes.document(actor, taxDocumentId)
          return api ? json(200, doc) : render(200, DOCUMENT_TITLES[doc.kind] + ' ' + doc.number, taxView.document(doc))
        }
        if (statementId) {
          const row = store.taxes.statement(actor, statementId)
          return api ? json(200, row) : render(200, 'Payout statement ' + row.number, taxView.statement(row))
        }
        const record = store.taxes.overview(actor)
        return api ? json(200, record) : render(200, 'Invoices and statements', taxView.overview(record))
      }
      if (route === '/partner' || route === '/partner-review') {
        if (!actor) throw new DomainError(401, 'Sign in to continue.')
        if (route === '/partner') {
          const record = store.partners.workspace(actor)
          return api ? json(200, record) : render(200, 'Business verification', partnerView.workspace(session, record))
        }
        if (!store.roles(actor).includes('operator')) throw new DomainError(403, 'City operations access required.')
        const record = store.partners.reviewQueue(actor)
        return api ? json(200, record) : render(200, 'Partner verification', partnerView.review(session, record))
      }
      if (documentId) {
        if (!actor) throw new DomainError(401, 'Sign in to continue.')
        const found = store.partners.document(actor, documentId)
        const extension = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' }[found.media_type]
        response.writeHead(200, { 'Content-Type': found.media_type, 'Content-Length': found.content.length,
          'Content-Disposition': `attachment; filename="${found.kind}-${found.id.slice(0, 8)}.${extension}"` })
        return response.end(request.method === 'HEAD' ? undefined : found.content)
      }
      if (route === '/supplier') {
        if (!actor) throw new DomainError(401, 'Sign in to continue.')
        const record = store.suppliers.workspace(actor)
        return api ? json(200, record) : render(200, 'Supplier workspace', settingsView.supplier(session, record))
      }
      if (api && route === '/categories') {
        return json(200, { product: store.catalogue.categories('product'), service: store.catalogue.categories('service') })
      }
      if (serviceId || route === '/service-desk') {
        if (!actor) throw new DomainError(401, 'Sign in to continue.')
        store.service.expire()
        if (serviceId) {
          const record = { ...store.service.details(actor, serviceId), documents: store.taxes.forSubject(actor, 'service_booking', serviceId) }
          const link = record.booking.customer_id === actor
            ? `<p><a href="getitall-sandbox://return?kind=service&amp;id=${serviceId}">Open in sandbox app</a></p>` : ''
          return api ? json(200, record) : render(200, record.current.name, link + statusPanel(record.status, record.payments, record.booking.currency) +
            serviceView.bookingPage(session, record) + taxView.subjectLinks(record.documents))
        }
        const record = store.service.desk(actor)
        return api ? json(200, record) : render(200, 'Service workspace', serviceView.desk(session, record))
      }
      if (productId || route === '/cart' || route === '/product-desk') {
        if (!actor) throw new DomainError(401, 'Sign in to continue.')
        store.product.expire()
        if (productId) {
          const record = { ...store.product.details(actor, productId), documents: store.taxes.forSubject(actor, 'product_order', productId) }
          const link = record.order.customer_id === actor
            ? `<p><a href="getitall-sandbox://return?kind=product&amp;id=${productId}">Open in sandbox app</a></p>` : ''
          return api ? json(200, record) : render(200, 'Product order', link + statusPanel(record.status, record.payments, record.order.currency) +
            productView.orderPage(session, record) + taxView.subjectLinks(record.documents))
        }
        if (route === '/cart') {
          const record = store.product.cart(actor)
          return api ? json(200, record) : render(200, 'Product cart', productView.cart(session, record))
        }
        const record = store.product.workspace(actor)
        return api ? json(200, record) : render(200, 'Product workspace', productView.workspace(session, record))
      }
      if (route === '/health') {
        store.db.prepare('SELECT 1 FROM city LIMIT 1').get()
        return json(200, { project: 'getitall', status: 'ok', mode: 'sandbox', version, revision })
      }
      if (path === '/style.css') return send(200, 'text/css; charset=utf-8', css)
      if (path === '/') return render(200, 'Shop products. Book local services.',
        '<p class="intro">Find products and home services in your city. Try a purchase or booking with simulated payment.</p>' +
        '<div class="links"><a href="/products">Browse products</a><a href="/services">Browse services</a></div>')
      if (route === '/sign-in') {
        const enabled = accessEnabled
        if (named) {
          if (api) return json(200,{ enabled:true,accessMode:'account',minPasswordLength,actors:[],...(mobile ? { contract:1 } : {}) })
          return render(200,'Sign in',form('/sign-in',null,
            '<label>Login name<input name="login" required autocomplete="username"></label>' +
            '<label>Password<input name="password" type="password" required autocomplete="current-password"></label>',
          'Sign in'))
        }
        if (api) return json(200, { enabled, ...(mobile ? { contract: 1 } : {}),
          actors: enabled ? store.actors().filter(item => !mobile || mobileCustomer(item.id)) : [] })
        const actors = store.actors().map(item => `<option value="${item.id}">${escape(item.name)}</option>`).join('')
        return render(200, 'Sandbox sign-in', enabled
          ? form('/sign-in', null, `<label>Demo account<select name="actor">${actors}</select></label>
            <label>Sandbox access code<input required name="code" type="password" autocomplete="current-password"></label>`, 'Sign in')
          : '<p>Sandbox sign-in is disabled. Ask the sandbox operator to enable access.</p>')
      }
      if (route === '/products' || route === '/services') {
        const kind = route === '/products' ? 'product' : 'service'
        if (kind === 'product') store.product.expire()
        else store.service.expire()
        const cities = store.cities()
        const city = url.searchParams.get('city') || cities.find(item => item.enabled)?.id || cities[0].id
        const selected = cities.find(item => item.id === city)
        if (!selected) throw new DomainError(404, 'City not found.')
        const categories = store.catalogue.categories(kind)
        const category = url.searchParams.get('category') ?? ''
        if (category && !categories.some(item => item.id === category)) throw new DomainError(404, 'Category not found.')
        const query = (url.searchParams.get('q') ?? '').slice(0, 200)
        const rows = store.catalog(city, kind, category, query)
        // Services are browsed as packages with open times (DEC-15); single appointment rows stay reachable through them.
        const packages = kind === 'service' && !mobile ? store.servicePackages(city, category, query) : []
        if (api) return json(200, { city: selected, listings: rows, ...(mobile ? { cities } : { categories, q: query, ...(kind === 'service' ? { packages } : {}) }) })
        const options = cities.map(item => `<option value="${item.id}"${city === item.id ? ' selected' : ''}>${escape(item.name)}</option>`).join('')
        const categoryOptions = [['', 'All categories'], ...categories.map(item => [item.id, '\u2003'.repeat(item.depth) + item.name])]
          .map(([id, name]) => `<option value="${escape(id)}"${category === id ? ' selected' : ''}>${escape(name)}</option>`).join('')
        const pathOf = Object.fromEntries(categories.map(item => [item.id, item.path]))
        const packageCards = packages.map(item => `<li><h2><a href="/service-package/${escape(item.id)}">${escape(item.name)}</a></h2>
          ${pathOf[item.category_id] ? `<p>${escape(pathOf[item.category_id])}</p>` : ''}
          <p>${escape(item.partner)} · ${escape(item.zone)} · ${item.minutes} minutes</p><p><strong>${money(item.price, item.currency)}</strong>
          · next ${date(item.times[0].start_ms, item.timezone)}</p></li>`).join('')
        const cards = packageCards + rows.filter(item => kind === 'product' || !store.service.slot(item.id)).map(item => `<li><h2><a href="/listing/${item.id}">${escape(item.name)}</a></h2>
          ${pathOf[item.category_id] ? `<p>${escape(pathOf[item.category_id])}</p>` : ''}
          <p>${escape(item.partner)} · ${escape(item.zone)}</p><p><strong>${money(item.price, item.currency)}</strong>
          · ${item.available ? (kind === 'product' ? 'In stock' : 'Available') : 'Unavailable'}</p></li>`).join('')
        return render(200, kind === 'product' ? 'Browse products' : 'Browse services',
          `<form method="get" action="${path}"><label>City<select name="city">${options}</select></label>
          <label>Category<select name="category">${categoryOptions}</select></label>
          <label>Search<input name="q" type="search" maxlength="200" value="${escape(query)}" placeholder="Name, brand or category"></label>
          <button>Show listings</button></form>
          ${cards ? '<ul class="cards">' + cards + '</ul>' : `<p>${query ? 'Nothing matches your search in this city.' : 'No listings available in this city.'}</p>`}`)
      }
      if (offerId) {
        store.product.expire()
        store.service.expire()
        const item = store.listing(offerId)
        if (!item) throw new DomainError(404, 'Listing unavailable.')
        const others = item.kind === 'product' ? store.alsoSoldBy(item.id) : []
        if (api) return json(200, mobile ? { ...item, servicePilot: Boolean(store.service.slot(item.id)) } : { ...item, alsoSoldBy: others })
        const details = `<p class="intro">${escape(item.description)}</p><dl><dt>Partner</dt><dd>${escape(item.partner)}</dd>
          <dt>Coverage</dt><dd>${escape(item.zone)}</dd><dt>Total</dt><dd>${money(item.price, item.currency)}</dd>
          ${item.category_id ? `<dt>Category</dt><dd>${escape(store.catalogue.categories(item.kind).find(entry => entry.id === item.category_id)?.path ?? '')}</dd>` : ''}
          ${item.slot_start ? `<dt>Appointment</dt><dd>${date(item.slot_start, item.timezone)} to ${date(item.slot_end, item.timezone)}</dd>` : ''}</dl>`
        const siblings = item.kind === 'product' ? store.catalogue.variants(item.id).filter(entry => entry.published) : []
        const variantLinks = siblings.length > 1 ? `<nav aria-label="Variants" class="links">${siblings.map(entry => entry.listing_id === item.id
          ? `<strong>${escape(entry.label)}</strong>` : `<a href="/listing/${escape(entry.listing_id)}">${escape(entry.label)}</a>`).join('')}</nav>` : ''
        const checkout = item.kind === 'product' ? productView.addProduct(session, item.id) :
          store.service.slot(item.id) ? serviceView.reserve(session, item) : form('/checkout', session,
          `<label>Confirm your zone<select name="zone" required><option value="">Choose a zone</option><option>${escape(item.zone)}</option></select></label>`,
          'Book with simulated payment',
          { listing: item.id, expectedPrice: item.price, key: randomUUID() })
        const alsoSold = others.length ? `<section><h2>Also sold by</h2><ul>${others.map(entry => `<li><a href="/listing/${escape(entry.id)}">${escape(entry.partner)}</a>
          · ${money(entry.price, entry.currency)} · ${entry.available ? 'In stock' : 'Out of stock'}</li>`).join('')}</ul></section>` : ''
        return render(200, item.name, details + variantLinks + alsoSold + (!item.available ? '<p>Currently unavailable.</p>'
          : session ? checkout : '<p><a href="/sign-in">Sign in to continue</a></p>'))
      }
      if (details || route === '/activity' || route === '/workspace') {
        if (!actor) throw new DomainError(401, 'Sign in to continue.')
        if (details) {
          const record = store.details(actor, details)
          if (api) return json(200, record)
          const { sale, timeline, actions, journal, report } = record
          const list = timeline.map(entry => `<li>${escape(labels[entry.action] ?? entry.action)} · ${date(entry.recorded_at.replace(' ', 'T') + 'Z')}</li>`).join('')
          const commands = actions.map(action => {
            let control = ''
            if (action === 'assign') {
              const people = store.eligibleProviders(sale).map(person => `<option value="${escape(person.id)}">${escape(person.name)}</option>`).join('')
              control = `<label>Professional<select required name="assignee"><option value="">Choose a professional</option>${people}</select></label>`
            }
            if (action === 'complete' || action === 'deliver') {
              control = '<label>Synthetic completion evidence<input required name="note" minlength="3" maxlength="250"></label>'
            }
            return form('/action', session, control, labels[action], { id: sale.id, action })
          }).join('')
          const ledger = journal.map(line => `<li>${escape(line.action)} · ${escape(line.debit)} → ${escape(line.credit)} · ${money(line.minor, sale.currency)}</li>`).join('')
          return render(200, sale.description, `<p><strong>${escape(sale.state === 'paid' && sale.kind === 'service' ? 'Awaiting assignment' : labels[sale.state])}</strong>
            · ${money(sale.amount, sale.currency)} · ${escape(sale.zone)}</p>
            ${sale.completion_note ? `<p>Completion evidence: ${escape(sale.completion_note)}</p>` : ''}
            <section><h2>Timeline</h2><ol>${list}</ol></section>
            ${commands ? '<section><h2>Available actions</h2>' + commands + '</section>' : ''}
            ${ledger ? '<section><h2>Sandbox journal</h2><ul>' + ledger + '</ul>' +
              (report ? `<p>Sandbox report · ${escape(report.provider_ref)} · ${money(report.amount, sale.currency)}</p>` : '') + '</section>' : ''}`)
        }
        const rows = store.transactions(actor, route === '/activity')
        const cities = route === '/workspace' ? store.cityScope(actor).filter(city => !store.rollout.settings(city.id)) : []
        const roles = store.roles(actor)
        const cityHistory = route === '/workspace' ? store.cityHistory(actor) : []
        if (api) return json(200, { transactions: rows.map(({ request_key, ...row }) => row), cities, roles, cityHistory })
        const cityControls = cities.map(city => form('/city', session, `<p>${escape(city.name)} · ${city.enabled ? 'Open' : 'Paused'}</p>`,
          city.enabled ? 'Pause new transactions' : 'Open sandbox intake', { city: city.id, enabled: city.enabled ? '0' : '1' })).join('')
        const history = cityHistory.map(entry => `<li>${escape(entry.city)} ·
          ${entry.action === 'city_enabled' ? 'Opened' : 'Paused'} · ${date(entry.recorded_at.replace(' ', 'T') + 'Z')}</li>`).join('')
        const workspaceTitles = { customer: 'Customer workspace', operator: 'City operations', finance: 'Finance workspace',
          seller: 'Seller fulfillment', provider: 'Service jobs' }
        const title = route === '/activity' ? 'Activity' : roles.length === 1 ? workspaceTitles[roles[0]] : 'Workspace'
        return render(200, title, '<div class="links"><a href="/product-desk">Product workspace</a><a href="/cart">Product cart</a><a href="/service-desk">Service workspace</a>' +
          '</div>' + roleLinks(actor) +
          transactionList(rows) +
          (cityControls ? '<section><h2>City intake</h2>' + cityControls + '</section>' : '') +
          (history ? '<section><h2>City history</h2><ol>' + history + '</ol></section>' : '') +
          (route === '/workspace' ? form('/sign-out', session, '', 'Sign out') : ''))
      }
      throw new DomainError(404, 'Page not found.')
    } catch (error) {
      const status = error instanceof DomainError ? error.status : 500
      if (status === 500) console.error(JSON.stringify({ requestId, event: 'request_failed', code: error.code ?? 'internal' }))
      const message = status === 500 ? 'The sandbox could not complete this request.' : error.message
      if (api) return json(status, { error: message, requestId })
      return render(status, message, status === 401 ? '<p><a href="/sign-in">Open sign-in</a></p>'
        : '<p><a href="/">Back to home</a> · <a href="/activity">Activity</a></p>')
    }
  })
  const holdSweep = setInterval(() => {
    try {
      store.product.expire()
      store.service.expire()
    } catch (error) {
      console.error(JSON.stringify({ event: 'hold_sweep_failed', code: error.code ?? 'internal' }))
    }
  }, 60000)
  holdSweep.unref()
  let control
  if (named && options.controlSocket) {
    app.once('listening',() => {
      control = createAccountControl(authentication)
      control.on('error',() => {
        console.error('Unable to open the private account control socket.')
        app.close()
        process.exitCode = 1
      })
      control.listen(options.controlSocket,() => chmodSync(options.controlSocket,0o600))
    })
  }
  app.on('close', () => {
    clearInterval(holdSweep)
    if (control?.listening) control.close()
    store.db.close()
  })
  return app
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.GETITALL_PORT ?? '18981')
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid GETITALL_PORT')
  let revision = 'development'
  try {
    revision = readFileSync(new URL('./REVISION', import.meta.url), 'utf8').trim()
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const directory = process.env.STATE_DIRECTORY || '.marketplace'
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const runtime = process.env.RUNTIME_DIRECTORY || directory
  const app = createApp(revision, {
    dbPath:join(directory,'sandbox.sqlite'), documentDir:join(directory,'documents'), accessCode:process.env.GETITALL_ACCESS_CODE,
    accessMode:process.env.GETITALL_ACCESS_MODE, sessionKey:process.env.GETITALL_SESSION_KEY,
    minPasswordLength:process.env.GETITALL_PASSWORD_MIN_LENGTH,
    controlSocket:join(runtime,'identity.sock'),
    adminAccess:{
      host:process.env.GETITALL_ADMIN_HOST, issuer:process.env.GETITALL_ACCESS_ISSUER,
      audience:process.env.GETITALL_ACCESS_AUD,
    },
  })
  app.listen(port,'127.0.0.1')
  process.once('SIGTERM',() => app.close())
}
