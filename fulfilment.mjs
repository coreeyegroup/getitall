/**
 * fulfilment.mjs · Fulfilment and visit records, city service levels, and the operations control tower.
 *
 * Why: up to 0.10.x the only record of a delivery or visit was the combined state column on the order or booking
 *   (gap G-03). Nobody could see when a distributor accepted or packed an order, whether it was dispatched by the time
 *   promised, which professional went on which visit of a booking, or whether they arrived on time. Those are the
 *   blueprint's first "unseen core" question: does the promised delivery or visit actually happen?
 * Purpose: keep one fulfilment row per paid product order (promise times fixed at payment, acceptance, packing) and
 *   one visit row per service visit (provider, times, outcome), and list everything at risk per city.
 * Responsibilities: city service levels (with defaults); accept_order and pack_order; recording delivery proof;
 *   syncing visit rows from the booking workflow; startup backfill after a rollback; control tower read model.
 * Must never: change an order's or booking's legacy state, money, stock or payments (product-pilot.mjs and
 *   service-pilot.mjs own those and call this module inside their own transaction); change promise times after
 *   payment; delete or rewrite fulfilment_event rows.
 * Dependencies: store helpers. Consumers: store.mjs, product-pilot.mjs, service-pilot.mjs, settings.mjs, app.mjs.
 * Position: domain module "fulfilment".
 */

export const SERVICE_LEVEL_DEFAULTS = { accept_minutes: 120, dispatch_hours: 24, assign_lead_minutes: 120, arrival_grace_minutes: 15 }
const LIMITS = { accept_minutes: [5, 1440], dispatch_hours: [1, 168], assign_lead_minutes: [15, 2880], arrival_grace_minutes: [0, 120] }
const minute = 60000

// Legacy booking state -> visit state. held/expired never had a visit.
const visitOf = {
  pending_assignment: 'unassigned', assigned: 'assigned', accepted: 'accepted', arrived: 'in_progress',
  completed: 'done', no_show: 'no_show', cancelled: 'cancelled', refunded: 'cancelled', late_refunded: 'cancelled',
}

export function createFulfilment({ get, all, run, fail, now, has }) {
  function serviceLevel(city) {
    const row = get('SELECT * FROM city_service_level WHERE city_id=?', city)
    return row ? { ...SERVICE_LEVEL_DEFAULTS, ...Object.fromEntries(Object.keys(SERVICE_LEVEL_DEFAULTS).map(key => [key, row[key]])) }
      : { ...SERVICE_LEVEL_DEFAULTS }
  }
  // Called by settings.mjs inside its audited command.
  function setServiceLevel(actor, city, fields) {
    if (!get('SELECT 1 FROM city WHERE id=?', city ?? '')) fail(404, 'City not found.')
    const values = {}
    for (const [key, [min, max]] of Object.entries(LIMITS)) {
      const value = Number(fields[key])
      if (!/^\d+$/.test(fields[key] ?? '') || value < min || value > max) fail(400, `${key.replaceAll('_', ' ')}: a whole number from ${min} to ${max}.`)
      values[key] = value
    }
    run(`INSERT INTO city_service_level VALUES (?,?,?,?,?,?,?) ON CONFLICT(city_id) DO UPDATE SET
      accept_minutes=excluded.accept_minutes, dispatch_hours=excluded.dispatch_hours, assign_lead_minutes=excluded.assign_lead_minutes,
      arrival_grace_minutes=excluded.arrival_grace_minutes, changed_by=excluded.changed_by, changed_ms=excluded.changed_ms`,
    city, values.accept_minutes, values.dispatch_hours, values.assign_lead_minutes, values.arrival_grace_minutes, actor, now())
    return values
  }

  const event = (order, actor, action, detail = '') =>
    run('INSERT INTO fulfilment_event(order_id,actor_id,action,detail,created_ms) VALUES (?,?,?,?,?)', order, actor, action, detail, now())

  // Open the fulfilment of a paid order. paidMs is the capture time (from the payment record when backfilling).
  function ensureOrder(order, paidMs = now()) {
    if (!['paid', 'delivered'].includes(order.state) || get('SELECT 1 FROM product_fulfilment WHERE order_id=?', order.id)) return
    const level = serviceLevel(order.city_id)
    run('INSERT INTO product_fulfilment(order_id,city_id,paid_ms,accept_by_ms,dispatch_by_ms) VALUES (?,?,?,?,?)', order.id, order.city_id,
      paidMs, paidMs + level.accept_minutes * minute, paidMs + level.dispatch_hours * 60 * minute)
  }

  // Distributor steps. Shipping without an explicit acceptance counts as acceptance (shipping is the stronger promise).
  function orderAction(actor, order, action, fields = {}) {
    ensureOrder(order)
    const row = get('SELECT * FROM product_fulfilment WHERE order_id=?', order.id)
    if (!row || order.state !== 'paid') fail(409, 'Only a paid order awaiting delivery can be accepted or packed.')
    if (action === 'accept_order') {
      if (row.accepted_ms) fail(409, 'The order is already accepted.')
      run('UPDATE product_fulfilment SET accepted_by=?,accepted_ms=? WHERE order_id=?', actor, now(), order.id)
      event(order.id, actor, 'accepted', now() > row.accept_by_ms ? 'late' : '')
    } else if (action === 'pack_order') {
      if (row.packed_ms) fail(409, 'The order is already packed.')
      if (!row.accepted_ms) run('UPDATE product_fulfilment SET accepted_by=?,accepted_ms=? WHERE order_id=?', actor, now(), order.id)
      run('UPDATE product_fulfilment SET packed_by=?,packed_ms=? WHERE order_id=?', actor, now(), order.id)
      event(order.id, actor, 'packed')
    } else if (action === 'shipped') {
      if (!row.accepted_ms) {
        run('UPDATE product_fulfilment SET accepted_by=?,accepted_ms=? WHERE order_id=?', actor, now(), order.id)
        event(order.id, actor, 'accepted', 'on shipment')
      }
      event(order.id, actor, 'shipped', JSON.stringify({ tracking: fields.tracking, late: now() > row.dispatch_by_ms }))
    } else if (action === 'delivered') {
      const proof = (fields.proof ?? '').trim().slice(0, 120)
      event(order.id, actor, 'delivered', JSON.stringify({ shipment: fields.shipment, proof }))
    } else fail(400, 'Unknown fulfilment action.')
  }

  function orderView(orderId) {
    const row = get('SELECT * FROM product_fulfilment WHERE order_id=?', orderId)
    if (!row) return null
    const shippedLate = all("SELECT detail FROM fulfilment_event WHERE order_id=? AND action='shipped'", orderId)
      .some(item => JSON.parse(item.detail).late)
    return {
      ...row,
      accept_late: (row.accepted_ms ?? now()) > row.accept_by_ms,
      // Shipments are the record of dispatch (an older release may have shipped without a fulfilment event).
      dispatch_late: shippedLate || (!get(`SELECT 1 FROM product_shipment s JOIN product_line l ON l.id=s.line_id WHERE l.order_id=?`, orderId)
        && now() > row.dispatch_by_ms),
      events: all('SELECT action,detail,actor_id,created_ms FROM fulfilment_event WHERE order_id=? ORDER BY id', orderId),
    }
  }

  // Bring the visit row of the booking's current visit in line with the booking workflow.
  function syncVisit(bookingId) {
    const b = get(`SELECT b.*, s.start_ms, s.end_ms, s.provider_id AS slot_provider FROM service_booking b
      JOIN service_slot s ON s.listing_id=b.slot_id WHERE b.id=?`, bookingId)
    const state = b && visitOf[b.state]
    if (!state) return
    const current = get('SELECT * FROM service_visit WHERE booking_id=? AND visit=?', b.id, b.visit)
    if (current?.state === state && current.start_ms === b.start_ms && current.provider_id === (b.assigned_to ?? null)) return
    if (!current && state === 'cancelled') return
    // A refund after the work happened (or after a no-show) is money, not a visit outcome: keep the visit's history.
    if (state === 'cancelled' && ['done', 'no_show'].includes(current?.state)) return
    const at = now()
    // Keep an earlier timestamp for a step already reached; a reschedule (new start time) starts the steps again.
    const keep = current && current.start_ms === b.start_ms ? current : {}
    const when = (key, states) => states.includes(state) ? keep[key] ?? at : null
    run(`INSERT INTO service_visit VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(booking_id,visit) DO UPDATE SET
      provider_id=excluded.provider_id, start_ms=excluded.start_ms, end_ms=excluded.end_ms, state=excluded.state,
      assigned_ms=excluded.assigned_ms, accepted_ms=excluded.accepted_ms, arrived_ms=excluded.arrived_ms, finished_ms=excluded.finished_ms`,
    b.id, b.visit, b.assigned_to ?? null, b.start_ms, b.end_ms, state,
    when('assigned_ms', ['assigned', 'accepted', 'in_progress', 'done']), when('accepted_ms', ['accepted', 'in_progress', 'done']),
    when('arrived_ms', ['in_progress', 'done']), when('finished_ms', ['done', 'no_show', 'cancelled']))
  }

  function visitView(booking) {
    const grace = serviceLevel(booking.city_id).arrival_grace_minutes * minute
    return all('SELECT * FROM service_visit WHERE booking_id=? ORDER BY visit', booking.id).map(row => ({
      ...row,
      late: Boolean(row.arrived_ms ? row.arrived_ms > row.start_ms + grace
        : ['unassigned', 'assigned', 'accepted'].includes(row.state) && now() > row.start_ms + grace),
    }))
  }

  // After a rollback an older release may have paid, shipped or moved records without touching these tables.
  function backfill() {
    for (const order of all(`SELECT o.* FROM product_order o WHERE o.state IN ('paid','delivered')
      AND NOT EXISTS (SELECT 1 FROM product_fulfilment f WHERE f.order_id=o.id)`)) {
      const paid = get("SELECT updated_ms FROM payment WHERE subject_kind='product_order' AND subject_id=? AND purpose='charge'", order.id)
      ensureOrder(order, paid?.updated_ms ?? now())
    }
    for (const row of all("SELECT id FROM service_booking WHERE state NOT IN ('held','expired')")) syncVisit(row.id)
  }

  // Control tower: what is late or about to be, per city the operator runs, oldest first.
  function atRisk(actor) {
    const cities = all("SELECT c.id, c.name FROM city c JOIN grant_scope g ON g.city_id=c.id AND g.role='operator' WHERE g.actor_id=? ORDER BY c.name", actor)
    if (!cities.length) fail(403, 'City operations access required.')
    const at = now()
    return cities.map(city => {
      const level = serviceLevel(city.id)
      const orders = all(`SELECT o.id, o.org_id, f.accept_by_ms, f.dispatch_by_ms, f.accepted_ms, f.packed_ms,
        (SELECT name FROM product_line l WHERE l.order_id=o.id ORDER BY l.rowid LIMIT 1) AS item FROM product_fulfilment f
        JOIN product_order o ON o.id=f.order_id WHERE f.city_id=? AND o.state='paid' AND (
          (f.accepted_ms IS NULL AND f.accept_by_ms<?) OR f.dispatch_by_ms<?)
        AND (SELECT coalesce(sum(s.quantity),0) FROM product_shipment s JOIN product_line l ON l.id=s.line_id WHERE l.order_id=o.id)
          < (SELECT sum(quantity) FROM product_line WHERE order_id=o.id)`, city.id, at, at)
        .map(row => {
          const late = row.dispatch_by_ms < at
          return { kind: 'order', id: row.id, title: row.item, org: row.org_id, href: '/product-orders/' + row.id,
            problem: late ? 'not dispatched by the promised time' : 'not accepted in time',
            next: late ? 'Distributor ships, or operations contacts the distributor' : 'Distributor accepts the order',
            overdue_minutes: Math.floor((at - (late ? row.dispatch_by_ms : row.accept_by_ms)) / minute) }
        })
      const visits = all(`SELECT v.*, l.name FROM service_visit v JOIN service_booking b ON b.id=v.booking_id
        JOIN service_slot s ON s.listing_id=b.slot_id JOIN listing l ON l.id=s.listing_id
        WHERE b.city_id=? AND b.visit=v.visit AND (
          (v.state='unassigned' AND v.start_ms<?) OR (v.state IN ('assigned','accepted') AND v.start_ms<?)
          OR (v.state='in_progress' AND v.end_ms<?))`,
      city.id, at + level.assign_lead_minutes * minute, at - level.arrival_grace_minutes * minute, at - 60 * minute)
        .map(row => {
          const kind = row.state === 'unassigned' ? 'unassigned' : row.state === 'in_progress' ? 'overrunning' : 'not_arrived'
          const due = kind === 'unassigned' ? row.start_ms - level.assign_lead_minutes * minute
            : kind === 'not_arrived' ? row.start_ms + level.arrival_grace_minutes * minute : row.end_ms + 60 * minute
          return { kind: 'visit', id: row.booking_id, title: `${row.name} · visit ${row.visit}`, href: '/service-bookings/' + row.booking_id,
            problem: { unassigned: 'no professional assigned yet', not_arrived: 'professional has not arrived', overrunning: 'visit running long' }[kind],
            next: { unassigned: 'Operations assigns a professional', not_arrived: 'Operations calls the professional or reassigns', overrunning: 'Operations checks in with the professional' }[kind],
            overdue_minutes: Math.floor((at - due) / minute) }
        })
      return { ...city, level, items: [...orders, ...visits].sort((a, b) => b.overdue_minutes - a.overdue_minutes) }
    })
  }

  return { serviceLevel, setServiceLevel, ensureOrder, orderAction, orderView, syncVisit, visitView, backfill, atRisk }
}
