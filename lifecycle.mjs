/**
 * lifecycle.mjs · Separate order, fulfilment, booking, visit and payment views of a transaction.
 *
 * Why: product_order.state and service_booking.state (0.8.0) each mix three questions: is the commitment alive, has
 *   money moved, and where is the delivery or visit. Customers, operators and finance need each answer on its own
 *   (DEC-6, gap G-03).
 * Purpose: pure functions that (a) project the legacy combined state into separate order/booking, fulfilment/visit
 *   statuses, and (b) infer a payment state for records that have no payment row yet.
 * Must never: touch the database, read the clock, or decide a transition. The combined state column remains the
 *   workflow driver (kept for older releases); fulfilment and visit records add detail from 0.11.0; payments.mjs owns payment state. These functions only read.
 * Dependencies: none. Consumers: payments.mjs (backfill), store.mjs (details responses), lifecycle.test.mjs.
 * Position: domain layer, pure.
 */

const orderStatus = {
  held: 'awaiting_payment', paid: 'confirmed', delivered: 'completed', expired: 'expired',
  cancelled: 'cancelled', payment_failed: 'cancelled', late_refunded: 'cancelled',
}

// fulfilment: the product_fulfilment row (0.11.0), when there is one, adds acceptance and packing before shipment.
export function productOrderStatus(order, lines = [], fulfilment = null) {
  const status = { order: orderStatus[order.state] ?? 'unknown', fulfilment: 'not_applicable' }
  if (!['paid', 'delivered'].includes(order.state)) return status
  let total = 0, shipped = 0, delivered = 0
  for (const line of lines) {
    total += line.quantity
    for (const shipment of line.shipments ?? []) {
      shipped += shipment.quantity
      if (shipment.state === 'delivered') delivered += shipment.quantity
    }
  }
  status.fulfilment = total && delivered === total ? 'delivered' : delivered ? 'partially_delivered'
    : total && shipped === total ? 'shipped' : shipped ? 'partially_shipped'
    : !fulfilment ? 'awaiting_shipment' : fulfilment.packed_ms ? 'packed' : fulfilment.accepted_ms ? 'accepted' : 'awaiting_acceptance'
  return status
}

const bookingStatus = {
  held: 'tentative', expired: 'expired', cancelled: 'cancelled', late_refunded: 'cancelled',
  pending_assignment: 'confirmed', assigned: 'confirmed', accepted: 'confirmed', arrived: 'confirmed',
  completed: 'completed', no_show: 'missed', refunded: 'closed',
}
const visitStatus = {
  pending_assignment: 'unassigned', assigned: 'assigned', accepted: 'accepted', arrived: 'in_progress',
  completed: 'done', no_show: 'no_show',
}

// From 0.11.0 the visit record (service_visit) answers the visit question when it exists (DEC-16).
export function serviceBookingStatus(booking, visit = null) {
  const fromBooking = visitStatus[booking.state] ?? 'not_applicable'
  return { booking: bookingStatus[booking.state] ?? 'unknown', visit: visit && fromBooking !== 'not_applicable' ? visit.state : fromBooking }
}

const none = { captured: 0, refunded: 0 }

export function inferProductPayment(order, returned = 0) {
  if (order.state === 'held') return { state: 'initiated', ...none }
  if (order.state === 'expired' || order.state === 'cancelled') return { state: 'voided', ...none }
  if (order.state === 'payment_failed') return { state: 'failed', ...none }
  if (order.state === 'late_refunded') return { state: 'refunded', captured: order.amount, refunded: order.amount }
  const refunded = Math.min(returned, order.amount)
  return { state: refunded === 0 ? 'captured' : refunded === order.amount ? 'refunded' : 'partially_refunded', captured: order.amount, refunded }
}

export function inferServicePayment(booking) {
  if (booking.state === 'held') return { state: 'initiated', ...none }
  if (booking.state === 'expired' || booking.state === 'cancelled') return { state: 'voided', ...none }
  if (booking.state === 'late_refunded' || booking.state === 'refunded') {
    return { state: 'refunded', captured: booking.amount, refunded: booking.amount }
  }
  return { state: 'captured', captured: booking.amount, refunded: 0 }
}

export function inferSalePayment(sale) {
  return sale.state === 'refunded'
    ? { state: 'refunded', captured: sale.amount, refunded: sale.amount }
    : { state: 'captured', captured: sale.amount, refunded: 0 }
}
