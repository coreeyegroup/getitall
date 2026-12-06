/**
 * payments.mjs · Payment aggregate: one record per charge, with its own state machine.
 *
 * Why: up to 0.8.0 a product order or service booking carried payment, fulfilment and visit progress in one state
 *   column (for example "paid", "late_refunded", "delivered"). Money truth was mixed with logistics, so a partial
 *   refund or a second charge (service extras) had no state of its own (gap G-03).
 * Purpose: keep the money side separate. Every charge is a payment row (subject, purpose, amount, captured,
 *   refunded, state) and every change appends a payment_event in the caller's transaction.
 * Responsibilities: open a payment, record its provider (chosen by gateways.mjs), move it through PAYMENT_MACHINE, apply full or partial refunds, backfill
 *   payments for records written before 0.9.0, and reconcile payments an older release left behind after a rollback.
 * Must never: move a payment along a transition the machine does not list; refund more than was captured; open its
 *   own transaction (callers already hold one); use floating point for money (integers in minor units only).
 * Dependencies: lifecycle.mjs (legacy state inference). Consumers: store.mjs, product-pilot.mjs, service-pilot.mjs.
 * Position: domain module "payments"; the only writer of payment and payment_event.
 */
import { randomUUID } from 'node:crypto'
import { inferProductPayment, inferServicePayment, inferSalePayment } from './lifecycle.mjs'

// initiated: a hold or booking waits for money. failed/voided: no money arrived (yet). A capture may still arrive
// after failed or voided (late provider event); the caller then refunds it in the same transaction.
export const PAYMENT_MACHINE = Object.freeze({
  initiated: ['captured', 'failed', 'voided'],
  failed: ['captured'],
  voided: ['captured'],
  captured: ['partially_refunded', 'refunded'],
  partially_refunded: ['partially_refunded', 'refunded'],
  refunded: [],
})

export function createPayments({ get, all, run, fail, now }) {
  const find = (kind, id, purpose = 'charge') =>
    get('SELECT * FROM payment WHERE subject_kind=? AND subject_id=? AND purpose=?', kind, id, purpose)
  const event = (payment, from, to, amount, { reference = null, actor = null, source = 'command' } = {}) => run(
    'INSERT INTO payment_event(payment_id,from_state,to_state,amount,reference,actor_id,source,created_ms) VALUES (?,?,?,?,?,?,?,?)',
    payment.id, from, to, amount, reference, actor, source, now())

  function open({ kind, id, purpose = 'charge', city, amount, currency, actor = null, source = 'command' }) {
    if (!Number.isSafeInteger(amount) || amount <= 0) fail(400, 'Payment amount must be a positive whole number of minor units.')
    const existing = find(kind, id, purpose)
    if (existing) return existing
    const payment = { id: randomUUID() }
    run(`INSERT INTO payment(id,subject_kind,subject_id,purpose,city_id,amount,currency,provider,state,created_ms,updated_ms)
      VALUES (?,?,?,?,?,?,?,'simulator','initiated',?,?)`, payment.id, kind, id, purpose, city, amount, currency, now(), now())
    event(payment, null, 'initiated', 0, { actor, source })
    return find(kind, id, purpose)
  }

  function move(payment, to, options = {}) {
    if (!PAYMENT_MACHINE[payment.state]?.includes(to)) {
      fail(409, `Payment cannot move from ${payment.state} to ${to}.`)
    }
    let { captured, refunded } = payment
    if (to === 'captured') captured = payment.amount
    if (to === 'refunded' || to === 'partially_refunded') refunded += options.amount
    run('UPDATE payment SET state=?,captured=?,refunded=?,updated_ms=? WHERE id=?', to, captured, refunded, now(), payment.id)
    event(payment, payment.state, to, to === 'captured' ? captured : options.amount ?? 0, options)
    return { ...payment, state: to, captured, refunded }
  }

  function transition(kind, id, to, options = {}) {
    let payment = find(kind, id, options.purpose)
    if (!payment && backfill()) payment = find(kind, id, options.purpose)
    if (!payment) fail(409, 'No payment is recorded for this transaction.')
    return move(payment, to, options)
  }

  function refund(kind, id, amount, options = {}) {
    let payment = find(kind, id, options.purpose)
    if (!payment && backfill()) payment = find(kind, id, options.purpose)
    if (!payment) fail(409, 'No payment is recorded for this transaction.')
    const remaining = payment.captured - payment.refunded
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > remaining) fail(409, 'Refund exceeds the captured amount.')
    return move(payment, amount === remaining ? 'refunded' : 'partially_refunded', { ...options, amount })
  }

  // Refund whatever remains on every captured payment of a subject (charge and extras).
  function refundAll(kind, id, options = {}) {
    if (!find(kind, id)) backfill()
    for (const payment of all("SELECT * FROM payment WHERE subject_kind=? AND subject_id=? AND state IN ('captured','partially_refunded')", kind, id)) {
      move(payment, 'refunded', { ...options, amount: payment.captured - payment.refunded })
    }
  }

  // Create payment rows for records that have none: data from before 0.9.0, or written by an older release after a
  // rollback. The state is inferred from the legacy columns and marked source=backfill.
  function insertInferred(kind, id, purpose, city, amount, currency, inferred) {
    const payment = { id: randomUUID() }
    run(`INSERT INTO payment(id,subject_kind,subject_id,purpose,city_id,amount,currency,provider,state,captured,refunded,created_ms,updated_ms)
      VALUES (?,?,?,?,?,?,?,'simulator',?,?,?,?,?)`, payment.id, kind, id, purpose, city, amount, currency,
    inferred.state, inferred.captured, inferred.refunded, now(), now())
    event(payment, null, inferred.state, inferred.captured, { source: 'backfill' })
  }

  function backfill() {
    let created = 0
    for (const order of all(`SELECT o.*, (SELECT coalesce(sum(r.amount),0) FROM product_return r JOIN product_line l ON l.id=r.line_id
        WHERE l.order_id=o.id AND r.state='refunded') AS returned
      FROM product_order o WHERE NOT EXISTS (SELECT 1 FROM payment p WHERE p.subject_kind='product_order' AND p.subject_id=o.id)`)) {
      insertInferred('product_order', order.id, 'charge', order.city_id, order.amount, order.currency, inferProductPayment(order, order.returned))
      created += 1
    }
    for (const booking of all(`SELECT * FROM service_booking b
      WHERE NOT EXISTS (SELECT 1 FROM payment p WHERE p.subject_kind='service_booking' AND p.subject_id=b.id AND p.purpose='charge')`)) {
      insertInferred('service_booking', booking.id, 'charge', booking.city_id, booking.amount, booking.currency, inferServicePayment(booking))
      created += 1
    }
    for (const extra of all(`SELECT e.*, b.city_id, b.currency, b.state AS booking_state FROM service_extra e
      JOIN service_booking b ON b.id=e.booking_id WHERE e.state='paid' AND NOT EXISTS (
        SELECT 1 FROM payment p WHERE p.subject_kind='service_booking' AND p.subject_id=e.booking_id AND p.purpose='extra:' || e.id)`)) {
      const refunded = extra.booking_state === 'refunded'
      insertInferred('service_booking', extra.booking_id, 'extra:' + extra.id, extra.city_id, extra.amount, extra.currency,
        { state: refunded ? 'refunded' : 'captured', captured: extra.amount, refunded: refunded ? extra.amount : 0 })
      created += 1
    }
    for (const sale of all(`SELECT * FROM sale s
      WHERE NOT EXISTS (SELECT 1 FROM payment p WHERE p.subject_kind='sale' AND p.subject_id=s.id)`)) {
      insertInferred('sale', sale.id, 'charge', sale.city_id, sale.amount, sale.currency, inferSalePayment(sale))
      created += 1
    }
    return created
  }

  // An older release (after a rollback) keeps moving orders and bookings but never touches payment rows. In Stage 1
  // the legacy state column is the workflow owner (DEC-6), so at startup every payment that disagrees with what its
  // subject's legacy state implies is brought in line, with a source=backfill event recording the step.
  function reconcile() {
    let corrected = 0
    const align = (payment, inferred) => {
      if (payment.state === inferred.state && payment.captured === inferred.captured && payment.refunded === inferred.refunded) return
      run('UPDATE payment SET state=?,captured=?,refunded=?,updated_ms=? WHERE id=?',
        inferred.state, inferred.captured, inferred.refunded, now(), payment.id)
      const moved = Math.abs(inferred.captured - payment.captured) + Math.abs(inferred.refunded - payment.refunded)
      event(payment, payment.state, inferred.state, moved, { source: 'backfill' })
      corrected += 1
    }
    for (const row of all(`SELECT p.*, o.state AS legacy_state, o.amount AS legacy_amount,
        (SELECT coalesce(sum(r.amount),0) FROM product_return r JOIN product_line l ON l.id=r.line_id
          WHERE l.order_id=o.id AND r.state='refunded') AS returned
      FROM payment p JOIN product_order o ON o.id=p.subject_id WHERE p.subject_kind='product_order' AND p.purpose='charge'`)) {
      align(row, inferProductPayment({ state: row.legacy_state, amount: row.legacy_amount }, row.returned))
    }
    for (const row of all(`SELECT p.*, b.state AS legacy_state, b.amount AS legacy_amount
      FROM payment p JOIN service_booking b ON b.id=p.subject_id WHERE p.subject_kind='service_booking' AND p.purpose='charge'`)) {
      align(row, inferServicePayment({ state: row.legacy_state, amount: row.legacy_amount }))
    }
    for (const row of all(`SELECT p.*, b.state AS legacy_state, e.state AS extra_state
      FROM payment p JOIN service_booking b ON b.id=p.subject_id
      JOIN service_extra e ON p.purpose='extra:' || e.id WHERE p.subject_kind='service_booking'`)) {
      if (row.extra_state !== 'paid') continue
      const refunded = row.legacy_state === 'refunded'
      align(row, { state: refunded ? 'refunded' : 'captured', captured: row.amount, refunded: refunded ? row.amount : 0 })
    }
    for (const row of all(`SELECT p.*, s.state AS legacy_state, s.amount AS legacy_amount
      FROM payment p JOIN sale s ON s.id=p.subject_id WHERE p.subject_kind='sale' AND p.purpose='charge'`)) {
      align(row, inferSalePayment({ state: row.legacy_state, amount: row.legacy_amount }))
    }
    return corrected
  }

  // gateways.mjs records which provider carries a payment (stage 4). The money state itself never changes here.
  function assignProvider(paymentId, provider) {
    const payment = get('SELECT * FROM payment WHERE id=?', paymentId)
    if (!payment || payment.provider === provider) return
    run('UPDATE payment SET provider=?, updated_ms=? WHERE id=?', provider, now(), paymentId)
  }

  const visible = row => ({
    purpose: row.purpose, amount: row.amount, currency: row.currency, provider: row.provider, state: row.state,
    captured: row.captured, refunded: row.refunded,
  })

  return {
    open, transition, refund, refundAll, backfill, reconcile, find, assignProvider,
    list: (kind, id) => all('SELECT * FROM payment WHERE subject_kind=? AND subject_id=? ORDER BY created_ms, rowid', kind, id).map(visible),
    events: (kind, id) => all(`SELECT p.purpose, e.from_state, e.to_state, e.amount, e.reference, e.source, e.created_ms
      FROM payment_event e JOIN payment p ON p.id=e.payment_id WHERE p.subject_kind=? AND p.subject_id=? ORDER BY e.id`, kind, id),
  }
}
