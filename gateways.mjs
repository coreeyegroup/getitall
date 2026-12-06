/**
 * gateways.mjs · Provider-neutral payments: routing, failover, signed webhooks, split settlement and daily
 *   reconciliation across every payment provider (stage 4, G-07, DEC-23 to DEC-25).
 *
 * Why: the owner's rule is to keep every provider open (DEC-23). Money must keep flowing when one provider is down,
 *   a city or category needs a different one, or terms change, and the books must still prove what each provider
 *   did. payments.mjs stays the single owner of payment state; this module decides which provider carries each
 *   payment and keeps the provider-side record.
 * Purpose: choose providers per city and category (versioned routes, ordered failover); create payment attempts
 *   with safe failover; accept signed, idempotent provider webhooks and hand captures to the pilots; build split
 *   settlement instructions (on hold at capture, or after delivery) with statutory amounts kept back; import provider
 *   reports and record every break; show all of it to admins, operators and finance.
 * Responsibilities: routeFor, start, resolve, receive (webhooks), simulate (sandbox rehearsal), afterCapture,
 *   instruct, sync, backfill (splits for payouts an older release approved), reconcile, sandboxReport, command, view.
 * Failover rule (DEC-24): only a definite refusal moves to the next provider. A timeout or unclear answer leaves the
 *   attempt "unknown" and nothing else is tried until an operator records what the provider says, so a customer can
 *   never be charged twice by two providers.
 * Must never: move payment state itself (payments.mjs does, through the pilots' handlers); fail over from an unknown
 *   attempt; accept an unsigned or wrongly signed webhook; act twice on one provider event; store or show a secret;
 *   enable live mode (sandbox only; live needs the owner's approval and provider credentials outside the repository);
 *   edit an imported report or a reconciliation break; use floating point for money.
 * Dependencies: payment-providers.mjs, payments.mjs, catalogue.mjs, store helpers. Consumers: store.mjs,
 *   product-pilot.mjs and service-pilot.mjs (start, afterCapture, instruct, sync), app.mjs (webhook route and page).
 * Position: domain module "gateways", beside payments.
 */
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { PROVIDERS, providerIds, rupeesToPaise } from './payment-providers.mjs'

const IST = 19800000
const dayOf = ms => new Date(ms + IST).toISOString().slice(0, 10)
const percentOf = (base, bps) => Math.floor((2 * base * bps + 10000) / 20000)
// A provider event id → a stable UUID, so the pilots' own idempotency (capture references) also holds.
const uuidFrom = text => {
  const h = createHash('sha256').update(text).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/

export function createGateways({ get, all, run, transaction, fail, now, has, catalogue, payments, isAdmin, secretKey, env = process.env }) {
  const handlers = {}
  const event = (actor, action, subject, detail = {}) =>
    run('INSERT INTO gateway_event(actor_id,action,subject,detail,created_ms) VALUES (?,?,?,?,?)', actor, action, subject, JSON.stringify(detail), now())

  // Secrets come from the environment; without one, the sandbox derives a per-provider secret from the server key so
  // signed webhooks can be rehearsed. Neither is ever shown or logged.
  const envName = provider => `GETITALL_${provider.toUpperCase()}_WEBHOOK_SECRET`
  const secretFor = provider => env[envName(provider)] || createHmac('sha256', secretKey).update('sandbox-webhook:' + provider).digest('hex')
  const payuKey = () => env.GETITALL_PAYU_SPLIT_KEY || 'sandbox-key'

  const parseRoute = row => row && { ...row, providers: JSON.parse(row.providers) }
  const DEFAULT_ROUTE = Object.freeze({ id: null, city_id: '', category_id: '', providers: ['simulator'], split_mode: 'after_delivery', active: 1 })

  // Most specific scope wins: city + category (deepest category first), category anywhere, city, then everywhere.
  // A scope whose newest row is inactive is skipped, so the next broader scope applies.
  function routeFor(city, category) {
    const categories = category ? catalogue.lineage(category) : []
    const scopes = [...categories.map(item => [city, item]), ...categories.map(item => ['', item]), [city, ''], ['', '']]
    for (const [c, k] of scopes) {
      const row = get('SELECT * FROM payment_route WHERE city_id=? AND category_id=? ORDER BY id DESC LIMIT 1', c, k)
      if (row?.active) return parseRoute(row)
    }
    return DEFAULT_ROUTE
  }
  const health = provider => provider === 'simulator' ? 'up' : get('SELECT state FROM gateway_health WHERE provider=?', provider)?.state ?? 'up'
  const subjectOf = payment => ({ kind: payment.subject_kind, id: payment.subject_id })
  const attemptsOf = paymentId => all('SELECT * FROM payment_attempt WHERE payment_id=? ORDER BY seq', paymentId)
  const setAttempt = (attempt, state, fields = {}) => {
    run('UPDATE payment_attempt SET state=?, provider_ref=coalesce(?,provider_ref), reason=?, updated_ms=? WHERE id=?',
      state, fields.ref ?? null, fields.reason ?? attempt.reason, now(), attempt.id)
    event(fields.actor ?? null, 'attempt_' + state, attempt.payment_id, { attempt: attempt.id, provider: attempt.provider, reason: fields.reason ?? '' })
  }

  // Ask the next provider in the route to create the payment. Sandbox: the provider's health setting decides the
  // answer (up: created; down: definite refusal; timeout: unknown).
  function tryFrom(payment, route, fromIndex, actor = null) {
    const used = attemptsOf(payment.id)
    for (let index = fromIndex; index < route.providers.length; index += 1) {
      const provider = route.providers[index]
      const id = randomUUID()
      const seq = used.length + 1 + (index - fromIndex)
      run('INSERT INTO payment_attempt VALUES (?,?,?,?,?,?,?,?,?,?)', id, payment.id, seq, provider, route.id, 'created', null, '', now(), now())
      const attempt = get('SELECT * FROM payment_attempt WHERE id=?', id)
      const state = health(provider)
      if (state === 'up') {
        setAttempt(attempt, 'created', { ref: PROVIDERS[provider].orderRef(id), actor })
        payments.assignProvider(payment.id, provider)
        return attempt
      }
      if (state === 'timeout') {
        setAttempt(attempt, 'unknown', { reason: 'No answer from the provider. Check its dashboard before trying another.', actor })
        payments.assignProvider(payment.id, provider)
        return attempt
      }
      setAttempt(attempt, 'failed', { reason: 'The provider refused the request (definite). Trying the next provider.', actor })
    }
    event(actor, 'route_exhausted', payment.id, { route: route.id })
    return null
  }

  // Called by the pilots in their transaction, right after payments.open.
  function start(kind, id, { city, category }) {
    const payment = payments.find(kind, id)
    if (!payment || attemptsOf(payment.id).length) return
    const route = routeFor(city, category)
    event(null, 'route_chosen', payment.id, { route: route.id, providers: route.providers, split_mode: route.split_mode })
    tryFrom(payment, route, 0)
  }

  const routeOfPayment = payment => {
    const attempt = attemptsOf(payment.id).at(-1)
    const row = attempt?.route_id ? parseRoute(get('SELECT * FROM payment_route WHERE id=?', attempt.route_id)) : null
    return row ?? DEFAULT_ROUTE
  }

  // ---- Webhooks ----
  // The HTTP route passes the raw body and headers. Returns { status, body } for anything wrong with the request; if the
  // pilot refuses the capture, the error propagates, nothing is recorded, and the provider's retry tries again.
  function receive(provider, raw, headers) {
    const adapter = PROVIDERS[provider]
    if (!adapter || !adapter.parse) return { status: 404, body: { error: 'Unknown provider.' } }
    const verified = (() => {
      try { return adapter.verify(raw, headers, secretFor(provider), payuKey()) } catch { return false }
    })()
    if (!verified) {
      transaction(() => event(null, 'webhook_rejected', provider, { reason: 'signature' }))
      return { status: 401, body: { error: 'Signature does not match.' } }
    }
    let note
    try { note = adapter.parse(raw, headers) } catch { return { status: 400, body: { error: 'Unreadable payload.' } } }
    if (!note.eventId) return { status: 400, body: { error: 'Missing event id.' } }
    return transaction(() => {
      if (get('SELECT 1 FROM payment_webhook WHERE provider=? AND event_id=?', provider, note.eventId)) return { status: 200, body: { outcome: 'duplicate' } }
      const outcome = apply(provider, note)
      run('INSERT INTO payment_webhook VALUES (?,?,?,?,?,?,?,?)', provider, note.eventId, note.type, note.ref || null, note.amount ?? null,
        outcome, createHash('sha256').update(raw).digest('hex'), now())
      event(null, 'webhook_' + outcome, provider, { event: note.eventId, type: note.type, ref: note.ref })
      return { status: 200, body: { outcome } }
    })
  }

  function apply(provider, note) {
    const adapter = PROVIDERS[provider]
    const attempt = get('SELECT * FROM payment_attempt WHERE provider=? AND provider_ref=?', provider, note.ref)
    if (!attempt) return 'unmatched'
    const payment = get('SELECT * FROM payment WHERE id=?', attempt.payment_id)
    const handler = handlers[payment.subject_kind]
    if (note.type === 'captured') {
      if (note.amount !== payment.amount || note.currency !== payment.currency) return 'amount_mismatch'
      if (attempt.state === 'captured') return 'already_captured'
      // Money arrived after the payment was already captured another way (another provider, or by hand): never
      // record it twice. It is surfaced so operations refund it at this provider.
      if (!['initiated', 'failed', 'voided'].includes(payment.state)) {
        event(null, 'second_capture', payment.id, { attempt: attempt.id, provider, amount: note.amount, action: 'refund at the provider' })
        return 'second_capture_needs_refund'
      }
      // Otherwise every capture counts, even after a failure or a closed attempt: the pilots refund a late one
      // (the payment machine allows capture after failed or voided).
      setAttempt(attempt, 'captured', { reason: adapter.bodySigned === false ? 'Sender authenticated; body not signed by this provider. Live use must confirm with its status API.' : '' })
      payments.assignProvider(payment.id, provider)
      handler.capture(payment.subject_id, { amount: note.amount, currency: note.currency, reference: uuidFrom(provider + ':' + note.eventId) })
      return 'captured'
    }
    if (note.type === 'failed') {
      if (!['created', 'unknown'].includes(attempt.state)) return 'attempt_closed'
      setAttempt(attempt, 'failed', { reason: 'The customer\'s payment failed at the provider.' })
      handler.fail?.(payment.subject_id, { amount: payment.amount, currency: payment.currency, reference: uuidFrom(provider + ':' + note.eventId) })
      return 'failed'
    }
    return 'recorded'
  }

  // Sandbox rehearsal: build the provider's own webhook for an open attempt, sign it, and pass it through receive().
  function simulate(actor, fields) {
    const payment = get('SELECT * FROM payment WHERE subject_kind=? AND subject_id=? AND purpose=\'charge\'', fields.kind ?? '', fields.subject ?? '')
    if (!payment) fail(404, 'Payment not found.')
    if (!isAdmin(actor) && !has(actor, 'operator', payment.city_id)) fail(403, 'Only platform admins and the city\'s operators can rehearse webhooks.')
    const attempt = attemptsOf(payment.id).findLast(item => ['created', 'unknown'].includes(item.state))
    if (!attempt) fail(409, 'This payment has no open provider attempt.')
    const adapter = PROVIDERS[attempt.provider]
    if (!adapter.buildWebhook) fail(409, 'The sandbox simulator has no webhooks: record the capture on the order or booking page.')
    const type = fields.type === 'failed' ? 'failed' : 'captured'
    const amount = fields.amount ? rupeesToPaise(fields.amount) : payment.amount
    if (amount === null) fail(400, 'Amount: rupees with up to two decimals.')
    const built = adapter.buildWebhook({ type, ref: attempt.provider_ref, amount, currency: payment.currency, eventId: randomUUID() },
      secretFor(attempt.provider), payuKey())
    return receive(attempt.provider, built.body, built.headers)
  }

  // An operator records what the provider says about an unknown attempt. "not_created" is a definite answer, so the
  // next provider in the route may be tried; "created" keeps this provider.
  function resolve(actor, fields) {
    const attempt = get('SELECT * FROM payment_attempt WHERE id=?', fields.attempt ?? '')
    if (!attempt) fail(404, 'Attempt not found.')
    const payment = get('SELECT * FROM payment WHERE id=?', attempt.payment_id)
    if (!isAdmin(actor) && !has(actor, 'operator', payment.city_id)) fail(403, 'Only platform admins and the city\'s operators can resolve attempts.')
    if (attempt.state !== 'unknown') fail(409, 'Only an attempt with an unknown outcome can be resolved.')
    const reason = String(fields.reason ?? '').trim().slice(0, 200)
    if (!reason) fail(400, 'Say what the provider\'s dashboard or support confirmed.')
    if (fields.outcome === 'created') {
      setAttempt(attempt, 'created', { ref: PROVIDERS[attempt.provider].orderRef(attempt.id), reason, actor })
      return
    }
    if (fields.outcome !== 'not_created') fail(400, 'Choose what the provider confirmed.')
    setAttempt(attempt, 'abandoned', { reason, actor })
    if (payment.state !== 'initiated') return
    const route = routeOfPayment(payment)
    tryFrom(payment, route, route.providers.indexOf(attempt.provider) + 1, actor)
  }

  // ---- Split settlement ----
  const instructionOf = (kind, id) => get('SELECT * FROM settlement_instruction WHERE subject_kind=? AND subject_id=?', kind, id)
  const payload = (provider, fields) => JSON.stringify(PROVIDERS[provider]?.transfer(fields) ?? {})

  // On capture: with an on_capture route, tell the provider now and hold the partner's share until payout approval.
  function afterCapture(kind, id, { recipient, share }) {
    const payment = payments.find(kind, id)
    if (!payment || instructionOf(kind, id)) return
    const route = routeOfPayment(payment)
    if (route.split_mode !== 'on_capture') return
    const ref = attemptsOf(payment.id).find(item => item.state === 'captured')?.provider_ref ?? payment.id
    run('INSERT INTO settlement_instruction VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', randomUUID(), kind, id, payment.provider, 'on_capture', recipient,
      share, 0, 0, 0, null, payload(payment.provider, { ref, recipient, amount: share, currency: payment.currency, mode: 'on_capture' }), 'on_hold', now(), now())
    event(null, 'split_on_hold', kind + ':' + id, { provider: payment.provider, share })
  }

  // At payout approval (maker-checker in the pilots): the final split, net of statutory amounts kept back.
  function instruct(kind, id, { recipient, amount, withheld, reference, actor }) {
    const payment = payments.find(kind, id)
    const provider = payment?.provider ?? 'simulator'
    const ref = payment ? (attemptsOf(payment.id).find(item => item.state === 'captured')?.provider_ref ?? payment.id) : id
    const existing = instructionOf(kind, id)
    const mode = existing?.mode ?? 'after_delivery'
    const body = payload(provider, { ref, recipient, amount, currency: payment?.currency ?? 'INR', mode })
    if (existing) {
      run("UPDATE settlement_instruction SET state='released', amount=?, tcs=?, tds=?, gst_9_5=?, reference=?, payload=?, updated_ms=? WHERE id=?",
        amount, withheld.tcs, withheld.tds, withheld.gst_9_5, reference, body, now(), existing.id)
    } else {
      run('INSERT INTO settlement_instruction VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', randomUUID(), kind, id, provider, mode, recipient, amount,
        withheld.tcs, withheld.tds, withheld.gst_9_5, reference, body, 'released', now(), now())
    }
    event(actor, 'split_released', kind + ':' + id, { provider, amount, tcs: withheld.tcs, tds: withheld.tds, gst_9_5: withheld.gst_9_5 })
  }

  // After every pilot command: a held split whose payment was fully refunded is cancelled.
  function sync(kind, id) {
    const held = instructionOf(kind, id)
    if (held?.state !== 'on_hold') return
    const payment = payments.find(kind, id)
    if (payment && payment.state === 'refunded') {
      run("UPDATE settlement_instruction SET state='cancelled', updated_ms=? WHERE id=?", now(), held.id)
      event(null, 'split_cancelled', kind + ':' + id, { reason: 'refunded before release' })
    }
  }

  // At start (and so after a rollback): a payout an older release approved has no released split yet. Release it
  // from the recorded payout and the amounts its journal kept back, so splits always follow approved payouts.
  function backfill() {
    const kept = (table, key, id) => Object.fromEntries(['tcs', 'tds', 'gst_9_5'].map(head => [head,
      get(`SELECT coalesce(sum(amount),0) AS n FROM ${table} WHERE ${key}=? AND operation='withholding' AND credit=?`, id, head + '_payable').n]))
    const approved = "state IN ('submitted','mismatch','reconciled','reversed')"
    for (const row of all(`SELECT p.order_id AS id, p.amount, p.provider_ref AS reference, o.org_id FROM product_payout p JOIN product_order o ON o.id=p.order_id
        WHERE p.${approved} AND NOT EXISTS (SELECT 1 FROM settlement_instruction s WHERE s.subject_kind='product_order' AND s.subject_id=p.order_id AND s.state<>'on_hold')`)) {
      instruct('product_order', row.id, { recipient: 'org:' + row.org_id, amount: row.amount, withheld: kept('product_journal', 'order_id', row.id), reference: row.reference, actor: null })
    }
    for (const row of all(`SELECT p.booking_id AS id, p.amount, p.reference, b.org_id FROM service_payout p JOIN service_booking b ON b.id=p.booking_id
        WHERE p.${approved} AND NOT EXISTS (SELECT 1 FROM settlement_instruction s WHERE s.subject_kind='service_booking' AND s.subject_id=p.booking_id AND s.state<>'on_hold')`)) {
      instruct('service_booking', row.id, { recipient: 'org:' + row.org_id, amount: row.amount, withheld: kept('service_journal', 'booking_id', row.id), reference: row.reference, actor: null })
    }
    for (const held of all("SELECT subject_kind, subject_id FROM settlement_instruction WHERE state='on_hold'")) sync(held.subject_kind, held.subject_id)
  }

  // ---- Reconciliation ----
  // What we expect a provider's report for one India-time day to contain, grouped by entry and reference.
  function expected(provider, date) {
    const rows = new Map()
    const add = (kind, reference, amount) => {
      const key = kind + '|' + reference
      rows.set(key, { kind, reference, amount: (rows.get(key)?.amount ?? 0) + amount })
    }
    const refOf = payment => get("SELECT provider_ref FROM payment_attempt WHERE payment_id=? AND state='captured'", payment)?.provider_ref ?? payment
    for (const row of all(`SELECT e.*, p.id AS pid FROM payment_event e JOIN payment p ON p.id=e.payment_id WHERE p.provider=?
        AND e.to_state IN ('captured','refunded','partially_refunded') AND e.amount>0`, provider)) {
      if (dayOf(row.created_ms) !== date) continue
      add(row.to_state === 'captured' ? 'capture' : 'refund', refOf(row.pid), row.amount)
    }
    for (const row of all("SELECT * FROM settlement_instruction WHERE provider=? AND state='released'", provider)) {
      if (dayOf(row.updated_ms) === date) add('transfer', row.id, row.amount)
    }
    return rows
  }
  const CSV_HEADER = 'kind,reference,amount,fee,fee_tax'
  // Sandbox: the report a provider would send for that day (2% fee on captures, 18% GST on the fee).
  function sandboxReport(provider, date) {
    const lines = [...expected(provider, date).values()].map(row => {
      const fee = row.kind === 'capture' ? percentOf(row.amount, 200) : 0
      return [row.kind, row.reference, row.amount, fee, percentOf(fee, 1800)].join(',')
    })
    return [CSV_HEADER, ...lines].join('\n')
  }

  function reconcile(actor, fields) {
    if (!isAdmin(actor) && !get("SELECT 1 FROM grant_scope WHERE actor_id=? AND role='finance'", actor)) fail(403, 'Only finance or platform admins can reconcile.')
    const provider = fields.provider
    if (!PROVIDERS[provider]) fail(400, 'Choose a provider.')
    const date = String(fields.date ?? '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(400, 'Report date: YYYY-MM-DD.')
    const text = String(fields.report ?? '').replace(/\r/g, '').trim()
    const [header, ...body] = text.split('\n').filter(line => line.trim())
    if (header?.trim() !== CSV_HEADER) fail(400, `The report must start with the header ${CSV_HEADER}.`)
    if (body.length > 2000) fail(413, 'Up to 2,000 lines per report.')
    const lines = body.map((line, index) => {
      const [kind, reference, amount, fee = '0', tax = '0'] = line.split(',').map(cell => cell.trim())
      const numbers = [amount, fee, tax].map(value => /^\d{1,12}$/.test(value) ? Number(value) : null)
      if (!['capture', 'refund', 'transfer'].includes(kind) || !reference || reference.length > 100 || numbers.includes(null)) {
        fail(400, `Line ${index + 2} is not kind,reference,amount,fee,fee_tax in paise.`)
      }
      return { kind, reference, amount: numbers[0], fee: numbers[1], fee_tax: numbers[2] }
    })
    const id = randomUUID()
    const ours = expected(provider, date)
    const theirs = new Map()
    for (const line of lines) {
      const key = line.kind + '|' + line.reference
      theirs.set(key, { ...line, amount: (theirs.get(key)?.amount ?? 0) + line.amount })
    }
    const breaks = []
    for (const [key, row] of ours) {
      const other = theirs.get(key)
      if (!other) breaks.push(['missing_at_provider', row.kind, row.reference, row.amount, null])
      else if (other.amount !== row.amount) breaks.push(['amount_mismatch', row.kind, row.reference, row.amount, other.amount])
    }
    for (const [key, row] of theirs) if (!ours.has(key)) breaks.push(['unexpected_at_provider', row.kind, row.reference, null, row.amount])
    const fees = lines.reduce((total, line) => total + line.fee, 0)
    const feeTax = lines.reduce((total, line) => total + line.fee_tax, 0)
    run('INSERT INTO provider_report VALUES (?,?,?,?,?,?,?,?,?,?)', id, provider, date, actor, now(), lines.length, fees, feeTax,
      ours.size - breaks.filter(item => item[0] !== 'unexpected_at_provider').length, breaks.length)
    lines.forEach((line, index) => run('INSERT INTO provider_report_line VALUES (?,?,?,?,?,?,?)', id, index + 1, line.kind, line.reference, line.amount, line.fee, line.fee_tax))
    for (const item of breaks) run('INSERT INTO recon_break(report_id,kind,entry,reference,expected,reported) VALUES (?,?,?,?,?,?)', id, ...item)
    event(actor, 'reconcile', provider, { report: id, date, lines: lines.length, breaks: breaks.length })
  }

  // ---- Settings commands ----
  const actions = {
    set_route(actor, fields) {
      if (!isAdmin(actor)) fail(403, 'Only platform admins can change payment routing.')
      const city = String(fields.city ?? '')
      const category = String(fields.category ?? '')
      if (city && !get('SELECT 1 FROM city WHERE id=?', city)) fail(404, 'City not found.')
      if (category && !catalogue.category(category)) fail(404, 'Category not found.')
      const chosen = String(fields.providers ?? '').split(',').map(item => item.trim()).filter(Boolean)
      if (!chosen.length || chosen.length > 6 || new Set(chosen).size !== chosen.length || chosen.some(item => !providerIds.includes(item))) {
        fail(400, 'Providers: one to six different providers, in order, separated by commas.')
      }
      const mode = fields.split_mode
      if (!['after_delivery', 'on_capture'].includes(mode)) fail(400, 'Choose when the partner\'s share is sent to the provider.')
      if (mode === 'on_capture' && chosen.some(item => !PROVIDERS[item].capabilities.split_at_order)) {
        fail(400, 'Splitting at capture needs providers that support it (not the nodal account or the simulator). Use after delivery.')
      }
      const active = fields.active === '0' ? 0 : 1
      const note = String(fields.note ?? '').trim().slice(0, 200)
      const result = run('INSERT INTO payment_route(city_id,category_id,providers,split_mode,active,note,set_by,set_ms) VALUES (?,?,?,?,?,?,?,?)',
        city, category, JSON.stringify(chosen), mode, active, note, actor, now())
      event(actor, 'set_route', `${city || '*'}/${category || '*'}`, { route: Number(result.lastInsertRowid), providers: chosen, split_mode: mode, active })
    },
    set_health(actor, fields) {
      if (!isAdmin(actor)) fail(403, 'Only platform admins can change sandbox provider behaviour.')
      if (!PROVIDERS[fields.provider] || fields.provider === 'simulator') fail(400, 'Choose a provider.')
      if (!['up', 'down', 'timeout'].includes(fields.state)) fail(400, 'Choose up, down or timeout.')
      run('INSERT INTO gateway_health VALUES (?,?,?,?) ON CONFLICT(provider) DO UPDATE SET state=excluded.state, set_by=excluded.set_by, set_ms=excluded.set_ms',
        fields.provider, fields.state, actor, now())
      event(actor, 'set_health', fields.provider, { state: fields.state })
    },
    resolve_attempt: resolve,
    simulate_webhook(actor, fields) {
      const result = simulate(actor, fields)
      if (result.status !== 200) fail(result.status, result.body.error)
      return result.body.outcome
    },
    import_report: reconcile,
  }
  // The webhook rehearsal opens its own transaction (as a real webhook does), so it runs outside the command one.
  function command(actor, { commandId, csrf, ...fields }) {
    if (!actor) fail(401, 'Sign in to continue.')
    if (!idPattern.test(commandId ?? '')) fail(400, 'Payment command reference is invalid.')
    const hash = createHash('sha256').update(JSON.stringify(Object.entries(fields).sort())).digest('hex')
    if (!Object.hasOwn(actions, fields.action ?? '')) fail(400, 'Unknown payment action.')
    const previous = get('SELECT hash, location FROM gateway_command WHERE actor_id=? AND id=?', actor, commandId)
    if (previous) {
      if (previous.hash !== hash) fail(409, 'Payment command reference has already been used.')
      return previous.location
    }
    const location = '/payments-setup'
    if (fields.action === 'simulate_webhook') {
      actions.simulate_webhook(actor, fields)
      transaction(() => run('INSERT OR IGNORE INTO gateway_command VALUES (?,?,?,?)', actor, commandId, hash, location))
      return location
    }
    return transaction(() => {
      actions[fields.action](actor, fields)
      run('INSERT INTO gateway_command VALUES (?,?,?,?)', actor, commandId, hash, location)
      return location
    })
  }

  // ---- Read model ----
  function view(actor) {
    const admin = isAdmin(actor)
    const cities = admin ? all('SELECT id FROM city').map(row => row.id)
      : all("SELECT DISTINCT city_id FROM grant_scope WHERE actor_id=? AND role IN ('operator','finance')", actor).map(row => row.city_id)
    if (!admin && !cities.length) fail(403, 'Payment providers are for platform admins, operators and finance.')
    const finance = admin || Boolean(get("SELECT 1 FROM grant_scope WHERE actor_id=? AND role='finance'", actor))
    const inCities = row => admin || cities.includes(row.city_id)
    const attempts = all(`SELECT a.*, p.subject_kind, p.subject_id, p.city_id, p.amount, p.currency, p.state AS payment_state FROM payment_attempt a
      JOIN payment p ON p.id=a.payment_id ORDER BY a.updated_ms DESC, a.rowid DESC LIMIT 200`).filter(inCities).slice(0, 50)
    return {
      sandbox: true, admin, finance,
      providers: Object.values(PROVIDERS).map(item => ({ id: item.id, name: item.name, kind: item.kind, docs: item.docs, webhook: item.webhook,
        capabilities: item.capabilities, health: health(item.id), secret: item.parse ? (env[envName(item.id)] ? 'from environment' : 'sandbox (derived)') : 'not used',
        secret_variable: item.parse ? envName(item.id) : null })),
      routes: all('SELECT * FROM payment_route WHERE id IN (SELECT max(id) FROM payment_route GROUP BY city_id, category_id) ORDER BY city_id, category_id').map(parseRoute),
      history: admin ? all('SELECT * FROM payment_route ORDER BY id DESC LIMIT 20').map(parseRoute) : [],
      default_route: DEFAULT_ROUTE,
      cities: all('SELECT id, name FROM city ORDER BY id'),
      categories: ['product', 'service'].flatMap(kind => catalogue.categories(kind).map(item => ({ id: item.id, name: item.path ?? item.name, kind }))),
      attempts,
      open: attempts.filter(item => ['created', 'unknown'].includes(item.state) && item.payment_state === 'initiated'),
      webhooks: all('SELECT * FROM payment_webhook ORDER BY received_ms DESC LIMIT 30'),
      instructions: all(`SELECT s.*, coalesce(o.city_id, b.city_id) AS city_id FROM settlement_instruction s
        LEFT JOIN product_order o ON s.subject_kind='product_order' AND o.id=s.subject_id
        LEFT JOIN service_booking b ON s.subject_kind='service_booking' AND b.id=s.subject_id ORDER BY s.updated_ms DESC LIMIT 100`).filter(inCities).slice(0, 30),
      reports: finance ? all('SELECT * FROM provider_report ORDER BY imported_ms DESC LIMIT 20') : [],
      breaks: finance ? all('SELECT b.*, r.provider, r.report_date FROM recon_break b JOIN provider_report r ON r.id=b.report_id ORDER BY b.id DESC LIMIT 50') : [],
      today: dayOf(now()),
      sample: finance ? Object.fromEntries(providerIds.map(id => [id, sandboxReport(id, dayOf(now()))])) : {},
    }
  }

  return {
    register: (kind, handler) => { handlers[kind] = handler },
    routeFor, start, resolve, receive, simulate, afterCapture, instruct, sync, backfill, reconcile, sandboxReport, command, view,
    providers: PROVIDERS,
  }
}
