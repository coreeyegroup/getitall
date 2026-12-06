/**
 * service-pilot.mjs · Service bookings: provider review, packages and slots, holds, payment simulation, dispatch, visits, extras, issues and settlement.
 *
 * Purpose: Own service_* tables (except service_category) and service listing rows; call catalogue, commission and payments inside each idempotent command transaction.
 * Must never: write payment state directly, resend a visit after a safety hold without trust review, or pay out without a second finance actor;
 *   approve a business for the first time before partners.requireVerified passes, or pay out while partners.payoutHold applies (DEC-17, DEC-18).
 * Dependencies: catalogue.mjs, commission.mjs, payments.mjs, lifecycle.mjs. Consumers: store.mjs, app.mjs.
 */
import { createHash, randomUUID } from 'node:crypto'
import { feeFor } from './commission.mjs'
import { serviceBookingStatus } from './lifecycle.mjs'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const moving = ['pending_assignment', 'assigned', 'accepted']

export function createServicePilot({ get, all, run, transaction, has, fail, now, intake, catalogue, commission, payments, availability, fulfilment, partners, taxes, gateways }) {
  const pay = (b, to, options) => payments.transition('service_booking', b.id, to, options)
  const text = (value, max = 240) => {
    const result = value?.trim()
    if (!result || result.length > max) fail(400, `Enter 1–${max} characters.`)
    return result
  }
  const integer = (value, min, max) => {
    const result = Number(value)
    if (!/^\d+$/.test(value ?? '') || !Number.isSafeInteger(result) || result < min || result > max) fail(400, `Enter a whole number from ${min} to ${max}.`)
    return result
  }
  const slotQuery = `SELECT s.*,l.name,l.units,l.city_id,l.org_id,l.price,c.zone,c.currency,c.enabled,o.approved,
    r.state AS review,a.name AS professional FROM service_slot s JOIN listing l ON l.id=s.listing_id
    JOIN city c ON c.id=l.city_id JOIN organization o ON o.id=l.org_id JOIN actor a ON a.id=s.provider_id
    LEFT JOIN service_provider_review r ON r.actor_id=s.provider_id AND r.city_id=l.city_id AND r.org_id=l.org_id`
  const slot = id => get(slotQuery + ' WHERE s.listing_id=?', id ?? '')
  const who = (actor, b) => ({
    customer: actor === b.customer_id && has(actor, 'customer', b.city_id),
    operator: has(actor, 'operator', b.city_id),
    provider: actor === b.assigned_to && has(actor, 'provider', b.city_id, b.org_id),
    trust: Boolean(get(`SELECT 1 FROM service_trust_scope WHERE actor_id=? AND city_id=?
      AND EXISTS(SELECT 1 FROM service_issue WHERE booking_id=? AND kind='safety')`, actor, b.city_id, b.id)),
    finance: has(actor, 'finance', b.city_id),
  })
  const addEvent = (actor, id, action, detail = '', restricted = 0) => run(
    'INSERT INTO service_event(booking_id,actor_id,action,detail,private,created) VALUES (?,?,?,?,?,?)',
    id, actor, action, detail, restricted, now())
  const post = (b, operation, debit, credit, amount, line = 1) => {
    if (amount) run('INSERT INTO service_journal VALUES (?,?,?,?,?,?)', b.id, operation, line, debit, credit, amount)
  }
  const state = (b, value, provider = b.assigned_to) =>
    run('UPDATE service_booking SET state=?,assigned_to=? WHERE id=?', value, provider, b.id)
  const release = b => run('UPDATE listing SET units=1 WHERE id=?', b.slot_id)
  const payout = b => get('SELECT * FROM service_payout WHERE booking_id=?', b.id)
  const safetyOpen = b => get("SELECT 1 FROM service_issue WHERE booking_id=? AND state='open' AND kind='safety'", b.id)
  const unsettledIssue = b => get("SELECT 1 FROM service_issue WHERE booking_id=? AND state='open'", b.id)
  const pendingExtras = b => get("SELECT 1 FROM service_extra WHERE booking_id=? AND state IN ('offered','accepted')", b.id)
  const captured = b => b.amount + get("SELECT coalesce(sum(amount),0) AS total FROM service_extra WHERE booking_id=? AND state='paid'", b.id).total
  const visitActive = b => ['pending_assignment','assigned','accepted','arrived'].includes(b.state)
  const incident = (actor, b, kind, note) =>
    run("INSERT INTO service_issue VALUES (?,?,?,?,?,'open')", randomUUID(), b.id, actor, kind, note)

  function expire() {
    if (!get("SELECT 1 FROM service_booking WHERE state='held' AND hold_until<=?", now())) return
    transaction(() => {
      for (const b of all("SELECT * FROM service_booking WHERE state='held' AND hold_until<=? ORDER BY hold_until LIMIT 100", now())) {
        release(b)
        state(b, 'expired')
        pay(b, 'voided', { source: 'sweep' })
        addEvent(null, b.id, 'hold_expired')
      }
    })
  }

  function takeSlot(s, customer, except = '') {
    if ((!s.enabled && !except) || !s.approved || s.review !== 'approved' || !s.active || s.start_ms <= now()) {
      fail(409, 'This appointment is unavailable.')
    }
    if (!has(s.provider_id, 'provider', s.city_id, s.org_id)) fail(409, 'The provider no longer has city access.')
    const customerConflict = get(`SELECT 1 FROM service_booking b JOIN service_slot s ON s.listing_id=b.slot_id
      WHERE b.customer_id=? AND b.id<>? AND b.state IN ('held','pending_assignment','assigned','accepted','arrived')
        AND s.start_ms<? AND s.end_ms>?`, customer, except, s.end_ms, s.start_ms)
    const olderBooking = get(`SELECT 1 FROM sale WHERE kind='service' AND customer_id=? AND state IN ('paid','assigned','accepted','arrived')
      AND unixepoch(slot_start)*1000<? AND unixepoch(slot_end)*1000>?`, customer, s.end_ms, s.start_ms)
    if (customerConflict || olderBooking) fail(409, 'You already have an overlapping appointment.')
    const legacy = get(`SELECT 1 FROM sale WHERE kind='service' AND assignee=? AND state IN ('assigned','accepted','arrived')
      AND unixepoch(slot_start)*1000<? AND unixepoch(slot_end)*1000>?`, s.provider_id, s.end_ms, s.start_ms)
    if (legacy || !run('UPDATE listing SET units=0 WHERE id=? AND units=1', s.listing_id).changes) fail(409, 'The slot has already been taken.')
  }

  function profile(actor, action, fields) {
    const { city, org } = fields
    if (!city || !org) fail(400, 'City and provider organization are required.')
    const person = action === 'review_provider' ? fields.provider ?? '' : actor
    if (action === 'review_provider' ? !has(actor, 'operator', city) : !has(actor, 'provider', city, org)) fail(403, 'City provider or reviewer access required.')
    const review = get('SELECT * FROM service_provider_review WHERE actor_id=? AND city_id=? AND org_id=?', person, city, org)
    if (!review) fail(404, 'Provider profile not found.')
    if (action === 'apply_provider') {
      if (!['draft','declined'].includes(review.state)) fail(409, 'Provider application is already active.')
      run("UPDATE service_provider_review SET state='submitted',note=? WHERE actor_id=? AND city_id=? AND org_id=?", text(fields.note), person, city, org)
    } else if (action === 'review_provider') {
      if (actor === person) fail(403, 'A reviewer cannot approve their own provider profile.')
      if (review.state !== 'submitted' || !['approved','declined'].includes(fields.decision)) fail(409, 'Provider review is not available.')
      // DEC-17: the first approval that makes the business visible waits for partner verification.
      if (fields.decision === 'approved' && !get('SELECT approved FROM organization WHERE id=?', org).approved) partners.requireVerified(org)
      run('UPDATE service_provider_review SET state=? WHERE actor_id=? AND city_id=? AND org_id=?', fields.decision, person, city, org)
      // As with seller approval: an approved professional makes their organisation visible (organisations created in
      // platform settings start unapproved, DEC-12).
      if (fields.decision === 'approved') run('UPDATE organization SET approved=1 WHERE id=?', org)
    } else {
      if (review.state !== 'approved') fail(403, 'Provider approval is required to publish.')
      if (action === 'publish_package') {
        const id = randomUUID()
        const categoryId = fields.category ? catalogue.requireCategory(fields.category, 'service') : 'general-services'
        run('INSERT INTO service_package VALUES (?,?,?,?,?,?,?)', id, city, org, text(fields.name, 80), text(fields.note),
          integer(fields.price, 1, 100000000), integer(fields.minutes, 15, 480))
        run("INSERT INTO service_category VALUES ('package',?,?)", id, categoryId)
      } else if (action === 'publish_window') {
        availability.publish(actor, { city, org, start: fields.start, end: fields.end })
      } else if (action === 'withdraw_window') {
        availability.withdraw(actor, fields)
      } else if (action === 'withdraw_slot') {
        const s = slot(fields.slot)
        if (!s || s.provider_id !== actor || s.city_id !== city || s.org_id !== org) fail(404, 'Slot not found.')
        if (!s.units || !s.active) fail(409, 'Only an unused active slot may be withdrawn.')
        run('UPDATE service_slot SET active=0 WHERE listing_id=?', s.listing_id)
      } else {
        const offer = get('SELECT * FROM service_package WHERE id=? AND city_id=? AND org_id=?', fields.package ?? '', city, org)
        if (!offer) fail(404, 'Service package not found in provider scope.')
        if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(fields.start ?? '')) fail(400, 'Enter a Bengaluru or Mysuru local appointment time.')
        const start = Date.parse(fields.start + ':00+05:30')
        if (!Number.isFinite(start) || new Date(start + 19800000).toISOString().slice(0,16) !== fields.start ||
          start <= now() || start > now() + 90 * 86400000) fail(400, 'Enter a valid future time within 90 days.')
        const end = start + offer.minutes * 60000
        if (get('SELECT 1 FROM service_slot WHERE provider_id=? AND active=1 AND start_ms<? AND end_ms>?', actor, end, start)) {
          fail(409, 'This provider already has overlapping availability.')
        }
        const id = randomUUID()
        run("INSERT INTO listing VALUES (?,'service',?,?,?,?,?,1,0,?,?)", id, city, org, offer.name, offer.description,
          offer.price, new Date(start).toISOString(), new Date(end).toISOString())
        run('INSERT INTO service_slot(listing_id,package_id,provider_id,start_ms,end_ms) VALUES (?,?,?,?,?)', id, offer.id, actor, start, end)
      }
    }
    addEvent(actor, null, action, JSON.stringify({ city, org, person }))
    return '/service-desk'
  }

  function reserve(actor, fields) {
    const s = slot(fields.slot)
    if (!s || !has(actor, 'customer', s.city_id)) fail(404, 'Service appointment not found.')
    intake(actor, s.city_id, 'service')
    if (fields.zone !== s.zone || integer(fields.amount, 1, 100000000) !== s.price) fail(409, 'Price or service zone changed.')
    takeSlot(s, actor)
    const id = randomUUID()
    const rate = commission.forListing({ id: s.listing_id, kind: 'service', city_id: s.city_id, org_id: s.org_id })
    run("INSERT INTO service_booking VALUES (?,?,?,?,?,?,?,?,?,'held',NULL,1)",
      id, actor, s.city_id, s.org_id, s.listing_id, s.zone, s.currency, s.price, now() + 10 * 60000)
    commission.snapshot('service_booking', id, rate)
    payments.open({ kind: 'service_booking', id, city: s.city_id, amount: s.price, currency: s.currency, actor })
    gateways.start('service_booking', id, { city: s.city_id, category: catalogue.categoryOfPackage(s.package_id) })
    addEvent(actor, id, 'appointment_held')
    return '/service-bookings/' + id
  }

  function capture(actor, b, action, f) {
    if (!uuid.test(f.reference ?? '')) fail(400, 'A payment event UUID is required.')
    const extra = f.extra && get('SELECT * FROM service_extra WHERE id=? AND booking_id=?', f.extra, b.id)
    if (f.extra && !extra) fail(404, 'Extra not found.')
    const amount = integer(f.amount, 1, 100000000)
    if (amount !== (extra?.amount ?? b.amount) || f.currency !== b.currency) fail(409, 'Payment amount or currency differs.')
    const prior = get('SELECT * FROM service_capture WHERE reference=?', f.reference)
    if (prior) {
      if (prior.booking_id !== b.id || prior.extra_id !== (extra?.id ?? null)) fail(409, 'This payment reference is already in use.')
      return
    }
    let outcome = 'captured'
    if (extra) {
      if (extra.state !== 'accepted' || b.state !== 'arrived') fail(409, 'The customer must approve this extra during the visit.')
      run("UPDATE service_extra SET state='paid' WHERE id=?", extra.id)
      post(b, 'extra:' + extra.id, 'simulated_clearing', 'customer_funds', amount)
      payments.open({ kind: 'service_booking', id: b.id, purpose: 'extra:' + extra.id, city: b.city_id, amount, currency: b.currency, actor })
      payments.transition('service_booking', b.id, 'captured', { purpose: 'extra:' + extra.id, actor, reference: f.reference })
    } else {
      if (!['held','expired','cancelled'].includes(b.state)) fail(409, 'This appointment already has a payment outcome.')
      post(b, 'capture', 'simulated_clearing', 'customer_funds', amount)
      pay(b, 'captured', { actor, reference: f.reference })
      if (b.state === 'held' && b.hold_until > now()) {
        state(b, 'pending_assignment')
        gateways.afterCapture('service_booking', b.id, { recipient: 'org:' + b.org_id, share: amount - feeFor(amount, 1, commission.rateOf('service_booking', b.id)) })
      }
      else {
        if (b.state === 'held') release(b)
        state(b, 'late_refunded')
        post(b, 'late_refund', 'customer_funds', 'simulated_clearing', amount)
        payments.refund('service_booking', b.id, amount, { actor, reference: f.reference })
        incident(actor, b, 'support', 'Late payment refunded by the simulator.')
        outcome = 'late_refunded'
      }
    }
    run('INSERT INTO service_capture VALUES (?,?,?,?,?)', f.reference, b.id, amount, extra?.id ?? null, outcome)
    addEvent(actor, b.id, outcome, f.reference)
  }

  function move(actor, b, action, f) {
    const old = slot(b.slot_id)
    const next = slot(f.slot)
    if (!next || next.listing_id === old.listing_id || next.package_id !== old.package_id ||
        next.city_id !== b.city_id || next.org_id !== b.org_id || next.price !== b.amount) fail(409, 'Choose a compatible appointment.')
    if (action === 'rework') {
      if (!['completed','no_show'].includes(b.state) || payout(b) ||
          !get("SELECT 1 FROM service_issue WHERE booking_id=? AND state='open' AND kind IN ('support','no_show')", b.id)) {
        fail(409, 'An unresolved service case is needed before scheduling rework.')
      }
      const consent = get("SELECT detail FROM service_event WHERE booking_id=? AND action='accept_rework_slot' ORDER BY id DESC LIMIT 1", b.id)
      if (consent?.detail !== JSON.stringify({ slot: next.listing_id, visit: b.visit })) fail(409, 'The customer must choose the replacement slot first.')
    } else {
      if (!moving.includes(b.state) || old.start_ms <= now()) fail(409, 'Active visits and past appointments cannot be moved.')
      if (action === 'reassign' && (old.start_ms !== next.start_ms || old.provider_id === next.provider_id)) {
        fail(409, 'Reassignment must preserve the agreed time and change the provider.')
      }
    }
    takeSlot(next, b.customer_id, b.id)
    if (action !== 'rework') release(b)
    run('UPDATE service_booking SET slot_id=?,visit=visit+?,state=?,assigned_to=? WHERE id=?', next.listing_id,
      action === 'rework' ? 1 : 0, action === 'reassign' ? 'assigned' : 'pending_assignment',
      action === 'reassign' ? next.provider_id : null, b.id)
    addEvent(actor, b.id, action, JSON.stringify({ from: old.listing_id, to: next.listing_id }))
  }

  function lifecycle(actor, b, action, f) {
    const s = slot(b.slot_id)
    const steps = {
      assign: ['pending_assignment', 'assigned'],
      accept: ['assigned', 'accepted'],
      decline: ['assigned', 'pending_assignment'],
      arrive: ['accepted', 'arrived'],
      complete: ['arrived', 'completed'],
    }
    if (action === 'no_show') {
      if (!moving.includes(b.state) || now() < s.end_ms) fail(409, 'Record a no-show after the appointment ends.')
      if (!['customer','provider'].includes(f.decision)) fail(400, 'Select the party that did not attend.')
      state(b, 'no_show')
      incident(actor, b, 'no_show', f.decision + ': ' + text(f.note))
    } else if (action === 'cancel_hold') {
      if (b.state !== 'held') fail(409, 'Only an unpaid hold can be cancelled.')
      release(b)
      state(b, 'cancelled')
      pay(b, 'voided', { actor })
    } else {
      const [from, to] = steps[action]
      if (b.state !== from) fail(409, 'This action is unavailable in the current state.')
      if (['assign','accept'].includes(action) && (s.end_ms <= now() || s.review !== 'approved' ||
          !has(s.provider_id, 'provider', b.city_id, b.org_id))) fail(409, 'The provider is unavailable for this appointment.')
      if (action === 'complete' && pendingExtras(b)) fail(409, 'Resolve outstanding extras before completing the visit.')
      state(b, to, action === 'assign' ? s.provider_id : action === 'decline' ? null : b.assigned_to)
    }
    addEvent(actor, b.id, action, action === 'complete' ? text(f.note) : '', action === 'complete' ? 1 : 0)
  }

  function exceptions(actor, b, action, fields) {
    if (action === 'support' || action === 'safety') {
      if (action === 'safety' && !visitActive(b) && b.state !== 'completed') fail(409, 'A safety incident needs an active or completed visit.')
      incident(actor, b, action, text(fields.note))
    } else if (action === 'accept_rework_slot') {
      const candidate = slot(fields.slot)
      if (!['completed','no_show'].includes(b.state) || payout(b) || !candidate ||
          candidate.package_id !== slot(b.slot_id).package_id || !candidate.units || !candidate.active ||
          candidate.start_ms <= now() || candidate.price !== b.amount) fail(409, 'Choose an available replacement slot.')
      addEvent(actor, b.id, action, JSON.stringify({ slot: candidate.listing_id, visit: b.visit }))
      return
    } else {
      const item = get("SELECT * FROM service_issue WHERE booking_id=? AND id=? AND state='open'", b.id, fields.issue ?? '')
      if (!item) fail(409, 'The issue is no longer open.')
      const roles = who(actor, b)
      if (item.kind === 'safety' ? !roles.trust : !roles.operator) fail(403, 'Resolution requires the assigned review role.')
      run("UPDATE service_issue SET state='resolved' WHERE id=?", item.id)
      addEvent(actor, b.id, action, text(fields.note), item.kind === 'safety' ? 1 : 0)
      return
    }
    addEvent(actor, b.id, action)
  }

  function extras(actor, b, action, fields) {
    if (b.state !== 'arrived') fail(409, 'Extras are only available during an active visit.')
    if (action === 'quote_extra') {
      if (pendingExtras(b)) fail(409, 'Resolve the current extra before offering another.')
      const amount = integer(fields.amount, 1, 100000000)
      if (captured(b) + amount > 100000000) fail(409, 'This extra exceeds the sandbox booking amount limit.')
      run("INSERT INTO service_extra VALUES (?,?,?,?,'offered')", randomUUID(), b.id, text(fields.note), amount)
    } else {
      const item = get("SELECT * FROM service_extra WHERE id=? AND booking_id=? AND state='offered'", fields.extra ?? '', b.id)
      if (!item || !['accepted','declined'].includes(fields.decision)) fail(409, 'This extra can no longer be acted on.')
      run('UPDATE service_extra SET state=? WHERE id=?', fields.decision, item.id)
    }
    addEvent(actor, b.id, action)
  }

  function finance(actor, b, action, f) {
    const p = payout(b)
    if (action === 'refund_service') {
      if (!['completed','no_show'].includes(b.state) || p || !get("SELECT 1 FROM service_issue WHERE booking_id=? AND kind IN ('support','no_show')", b.id)) {
        fail(409, 'Refund requires completed or missed work, a support record and no payout.')
      }
      post(b, 'refund', 'customer_funds', 'simulated_clearing', captured(b))
      state(b, 'refunded')
      payments.refundAll('service_booking', b.id, { actor })
    } else if (action === 'prepare_payout') {
      if (b.state !== 'completed' || p || unsettledIssue(b)) fail(409, 'Complete the work and resolve all cases before preparing a payout.')
      const amount = captured(b)
      const fee = feeFor(amount, 1, commission.rateOf('service_booking', b.id))
      post(b, 'earn', 'customer_funds', 'provider_payable', amount - fee)
      post(b, 'earn', 'customer_funds', 'commission', fee, 2)
      // Statutory amounts are kept back from the payout and owed onward (DEC-25): TCS, TDS, s.9(5) GST.
      const kept = taxes.withholding('service_booking', b.id)
      const withheld = kept.tcs + kept.tds + kept.gst_9_5
      if (withheld >= amount - fee) fail(409, 'Statutory amounts exceed the payable. Finance review required.')
      post(b, 'withholding', 'provider_payable', 'tcs_payable', kept.tcs, 1)
      post(b, 'withholding', 'provider_payable', 'tds_payable', kept.tds, 2)
      post(b, 'withholding', 'provider_payable', 'gst_9_5_payable', kept.gst_9_5, 3)
      run("INSERT INTO service_payout VALUES (?,?,?,NULL,NULL,'prepared')", b.id, amount - fee - withheld, actor)
    } else if (action === 'approve_payout') {
      if (p?.state !== 'prepared' || unsettledIssue(b)) fail(409, 'The payout is unavailable or has an open exception.')
      if (p.maker === actor) fail(403, 'A different finance actor must approve the payout.')
      const hold = partners.payoutHold(b.org_id)
      if (hold) fail(409, hold)
      post(b, 'payout', 'provider_payable', 'simulated_clearing', p.amount)
      const reference = 'service-' + randomUUID()
      run("UPDATE service_payout SET state='submitted',checker=?,reference=? WHERE booking_id=?", actor, reference, b.id)
      gateways.instruct('service_booking', b.id, { recipient: 'org:' + b.org_id, amount: p.amount,
        withheld: taxes.withholding('service_booking', b.id), reference, actor })
    } else if (action === 'reverse_payout') {
      if (!p || !['submitted','mismatch','reconciled'].includes(p.state) || f.reference !== p.reference) fail(409, 'An issued payout reference is required.')
      if (actor === p.maker) fail(403, 'A different finance actor must record the reversal.')
      post(b, 'payout_reversal', 'simulated_clearing', 'provider_payable', p.amount)
      run("UPDATE service_payout SET state='reversed' WHERE booking_id=?", b.id)
      incident(actor, b, 'support', 'Payout reversed. Review liability before reissuing.')
    } else {
      if (!p || !['submitted','mismatch'].includes(p.state)) fail(409, 'No payout is awaiting reconciliation.')
      const amount = integer(f.amount, 1, 1000000000)
      const ref = text(f.reference, 100)
      const currency = text(f.currency, 8)
      const recorded = get("SELECT amount FROM service_journal WHERE booking_id=? AND operation='payout' AND line=1", b.id)
      const match = p.reference === ref && amount === p.amount && amount === recorded?.amount && currency === b.currency
      run('INSERT INTO service_report(booking_id,actor_id,reference,amount,currency,matched) VALUES (?,?,?,?,?,?)',
        b.id, actor, ref, amount, currency, Number(match))
      run('UPDATE service_payout SET state=? WHERE booking_id=?', match ? 'reconciled' : 'mismatch', b.id)
      addEvent(actor, b.id, match ? 'payout_matched' : 'payout_mismatch')
      return
    }
    addEvent(actor, b.id, action)
  }

  const commands = {
    capture_payment: ['operator', capture],
    cancel_hold: ['customer', lifecycle],
    assign: ['operator', lifecycle], accept: ['provider', lifecycle], decline: ['provider', lifecycle],
    arrive: ['provider', lifecycle], complete: ['provider', lifecycle], no_show: ['operator', lifecycle],
    reschedule: ['customer', move], reassign: ['operator', move], rework: ['operator', move],
    support: ['customer', exceptions], safety: [['customer','provider'], exceptions],
    resolve_issue: [['operator','trust'], exceptions], accept_rework_slot: ['customer', exceptions],
    quote_extra: ['provider', extras], decide_extra: ['customer', extras],
    refund_service: ['finance', finance], prepare_payout: ['finance', finance], approve_payout: ['finance', finance],
    reconcile_payout: ['finance', finance], reverse_payout: ['finance', finance],
  }
  function readable(actor, id) {
    const b = get('SELECT * FROM service_booking WHERE id=?', id ?? '')
    if (!b || !Object.values(who(actor, b)).some(Boolean)) fail(404, 'Service booking not found.')
    return b
  }
  function perform(actor, fields) {
    const action = fields.action
    if (['apply_provider','review_provider','publish_package','publish_slot','withdraw_slot','publish_window','withdraw_window'].includes(action)) {
      return profile(actor, action, fields)
    }
    if (action === 'reserve') return reserve(actor, fields)
    // The package page posts one choice: a published slot or a time inside a window.
    if (action === 'reserve_choice') {
      const [kind, value] = String(fields.choice ?? '').split(':')
      if (kind === 'slot') {
        if (slot(value)?.package_id !== fields.package) fail(409, 'Choose one of the offered times.')
        return reserve(actor, { ...fields, slot: value })
      }
      if (kind !== 'time') fail(400, 'Choose one of the offered times.')
      return perform(actor, { ...fields, action: 'reserve_time', start: value })
    }
    // A time chosen inside a provider's window: create the appointment, then the normal hold (DEC-15).
    if (action === 'reserve_time') {
      const pkg = get('SELECT * FROM service_package WHERE id=?', fields.package ?? '')
      if (!pkg || !has(actor, 'customer', pkg.city_id)) fail(404, 'Service package not found.')
      return reserve(actor, { ...fields, slot: availability.materialise(pkg, fields.start) })
    }
    if (!Object.hasOwn(commands, action)) fail(400, 'Unknown service action.')
    const b = readable(actor, fields.booking)
    const roles = who(actor, b)
    const [allowed, execute] = commands[action]
    if (![allowed].flat().some(role => roles[role])) fail(403, 'This action requires a different service role.')
    if (safetyOpen(b) && !['safety','support','resolve_issue'].includes(action)) fail(409, 'Trust must resolve the safety hold before proceeding.')
    execute(actor, b, action, fields)
    return '/service-bookings/' + b.id
  }

  // Bookable packages for the browse page (DEC-15): each with its next open times from windows and published slots.
  function openTimes(pkg) {
    const published = all(slotQuery + " WHERE s.package_id=? AND s.active=1 AND l.units=1 AND s.start_ms>? AND r.state='approved' AND o.approved=1 ORDER BY s.start_ms LIMIT 40",
      pkg.id, now()).map(row => ({ start_ms: row.start_ms, slot: row.listing_id }))
    const generated = availability.times(pkg).filter(start => !published.some(row => row.start_ms === start)).map(start => ({ start_ms: start }))
    return [...published, ...generated].sort((a, b) => a.start_ms - b.start_ms).slice(0, 40)
  }
  const packageSelect = `SELECT p.*, c.zone, c.currency, c.timezone, o.name AS partner FROM service_package p JOIN city c ON c.id=p.city_id
    JOIN organization o ON o.id=p.org_id WHERE c.enabled=1 AND o.approved=1 AND NOT EXISTS (SELECT 1 FROM city_rollout r WHERE r.city_id=p.city_id AND r.services=0)`
  function packages(city) {
    return all(packageSelect + ' AND p.city_id=? ORDER BY p.name', city).map(pkg => ({ ...pkg, category_id: catalogue.categoryOfPackage(pkg.id), times: openTimes(pkg).slice(0, 3) }))
      .filter(pkg => pkg.times.length)
  }
  function servicePackage(id) {
    const pkg = get(packageSelect + ' AND p.id=?', id)
    return pkg && { ...pkg, category_id: catalogue.categoryOfPackage(pkg.id), times: openTimes(pkg) }
  }

  // A provider's verified webhook (gateways.mjs), inside its transaction: the same capture an operator would record.
  function providerCapture(id, fields) {
    const b = get('SELECT * FROM service_booking WHERE id=?', id)
    if (!b) return
    capture(null, b, 'capture_payment', fields)
    fulfilment.syncVisit(id)
    taxes.sync('service_booking', id)
    gateways.sync('service_booking', id)
  }

  return {
    expire, slot, packages, servicePackage, providerCapture,
    command(actor, { commandId, csrf, ...fields }) {
      if (!uuid.test(commandId ?? '')) fail(400, 'A service command UUID is required.')
      const hash = createHash('sha256').update(JSON.stringify(Object.entries(fields).sort())).digest('hex')
      expire()
      return transaction(() => {
        const saved = get('SELECT hash,location FROM service_command WHERE actor_id=? AND id=?', actor, commandId)
        if (saved) {
          if (saved.hash !== hash) fail(409, 'Service command reference was already used.')
          return saved.location
        }
        const location = perform(actor, fields)
        const booking = location.match(/^\/service-bookings\/(.+)$/)?.[1]
        if (booking) {
          fulfilment.syncVisit(booking)
          taxes.sync('service_booking', booking)
          gateways.sync('service_booking', booking)
        }
        run('INSERT INTO service_command VALUES (?,?,?,?)', actor, commandId, hash, location)
        return location
      })
    },
    desk(actor) {
      const reviews = all(`SELECT r.*,a.name,
          EXISTS (SELECT 1 FROM grant_scope WHERE actor_id=? AND role='operator' AND city_id=r.city_id) AS can_review
        FROM service_provider_review r JOIN actor a ON a.id=r.actor_id
        WHERE (r.actor_id=? AND EXISTS (SELECT 1 FROM grant_scope WHERE actor_id=r.actor_id AND role='provider' AND city_id=r.city_id AND org_id=r.org_id))
          OR EXISTS (SELECT 1 FROM grant_scope WHERE actor_id=? AND role='operator' AND city_id=r.city_id)`, actor, actor, actor)
      const packages = all(`SELECT DISTINCT p.* FROM service_package p JOIN grant_scope g ON g.city_id=p.city_id AND g.org_id=p.org_id
        WHERE g.actor_id=? AND g.role='provider' ORDER BY p.name`, actor)
      const slots = all(slotQuery + ' WHERE s.provider_id=? AND s.active=1 AND s.end_ms>? ORDER BY s.start_ms LIMIT 100', actor, now())
      const bookings = all(`SELECT b.id,b.state,b.zone,l.name,s.start_ms,
        EXISTS(SELECT 1 FROM service_issue i WHERE i.booking_id=b.id AND i.state='open' AND i.kind='safety') AS safety_hold
        FROM service_booking b JOIN service_slot s ON s.listing_id=b.slot_id JOIN listing l ON l.id=s.listing_id
        WHERE EXISTS(SELECT 1 FROM grant_scope g WHERE g.actor_id=? AND g.city_id=b.city_id AND
          (g.role IN ('operator','finance') OR (g.role='customer' AND b.customer_id=?)
          OR (g.role='provider' AND g.org_id=b.org_id AND b.assigned_to=?)))
        OR EXISTS(SELECT 1 FROM service_trust_scope t WHERE t.actor_id=? AND t.city_id=b.city_id
          AND EXISTS(SELECT 1 FROM service_issue i WHERE i.booking_id=b.id AND i.kind='safety'))
        ORDER BY safety_hold DESC,b.rowid DESC LIMIT 100`, actor, actor, actor, actor)
      return { reviews, packages, slots, bookings, windows: availability.windows(actor), categories: catalogue.categories('service') }
    },
    details(actor, id) {
      const booking = readable(actor, id)
      const roles = who(actor, booking)
      const current = slot(booking.slot_id)
      const alternatives = roles.customer || roles.operator ?
        all(slotQuery + " WHERE s.package_id=? AND s.active=1 AND l.units=1 AND s.start_ms>? AND r.state='approved' ORDER BY s.start_ms LIMIT 30",
          current.package_id, now()) : []
      const settlement = payout(booking)
      const consent = get("SELECT detail FROM service_event WHERE booking_id=? AND action='accept_rework_slot' ORDER BY id DESC LIMIT 1", id)
      const proposed = consent ? JSON.parse(consent.detail) : null
      const charges = payments.list('service_booking', id)
      const visits = fulfilment.visitView(booking)
      const visit = visits.find(item => item.visit === booking.visit)
      return {
        booking, roles, current, alternatives, visits,
        status: { ...serviceBookingStatus(booking, visit), payment: charges.find(item => item.purpose === 'charge')?.state ?? null },
        payments: roles.customer || roles.operator || roles.finance ? charges : [],
        commission_bps: roles.finance ? commission.rateOf('service_booking', id) : undefined,
        hold: Boolean(safetyOpen(booking)),
        reworkSlot: proposed?.visit === booking.visit ? proposed.slot : null,
        past: current.end_ms <= now(),
        events: all('SELECT action,detail,private,actor_id,created FROM service_event WHERE booking_id=? ORDER BY id', id)
          .map(({ private: limited, actor_id: author, detail, ...item }) => ({
            ...item, detail: !limited || roles.trust || author === actor ? detail : '',
          })),
        issues: all('SELECT * FROM service_issue WHERE booking_id=? ORDER BY rowid', id)
          .filter(item => item.kind !== 'safety' || roles.trust || item.opened_by === actor),
        extras: all('SELECT * FROM service_extra WHERE booking_id=? ORDER BY rowid', id),
        payout: roles.finance ? settlement : settlement && { state: settlement.state },
        journal: roles.finance ? all('SELECT * FROM service_journal WHERE booking_id=? ORDER BY rowid', id) : [],
        reports: roles.finance ? all('SELECT reference,amount,currency,matched FROM service_report WHERE booking_id=? ORDER BY id', id) : [],
      }
    },
  }
}
