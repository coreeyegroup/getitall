/**
 * product-pilot.mjs · Product orders: seller review, listings and stock, cart, held checkout, payment simulation, shipments, returns, settlement.
 *
 * Purpose: Own product_* tables and product listing price/stock; call catalogue, commission and payments inside each idempotent command transaction.
 * Must never: write payment state directly (payments.mjs owns it), change a committed line's commission, or release a payout without a second finance actor;
 *   approve a business for the first time before partners.requireVerified passes, or pay out while partners.payoutHold applies (DEC-17, DEC-18).
 * Dependencies: catalogue.mjs, commission.mjs, payments.mjs, lifecycle.mjs. Consumers: store.mjs, app.mjs.
 */
import { createHash, randomUUID } from 'node:crypto'
import { feeFor } from './commission.mjs'
import { productOrderStatus } from './lifecycle.mjs'

const holdDuration = 10 * 60 * 1000
const cartKey = rows => createHash('sha256').update(JSON.stringify(rows.map(row => [row.id, row.quantity, row.price]))).digest('hex')
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/

export function createProductPilot({ get, all, run, transaction, has, fail, now, intake, catalogue, commission, payments, fulfilment, partners, taxes, inventory, gateways }) {
  // Fee for units of a committed line, at the rate fixed when the cart was reserved (DEC-5).
  const lineFee = (line, quantity) => feeFor(line.price, quantity, commission.rateOf('product_line', line.id))
  const pay = (order, to, options) => payments.transition('product_order', order.id, to, options)
  const event = (actor, city, order, action, detail = '') => run(
    'INSERT INTO product_event(order_id,city_id,actor_id,action,detail) VALUES (?,?,?,?,?)', order, city, actor, action, detail)
  const audit = (actor, order, action, detail) => event(actor, order.city_id, order.id, action, detail)
  const post = (order, operation, debit, credit, amount, line = 1) => {
    if (amount) run('INSERT INTO product_journal VALUES (?,?,?,?,?,?)', order.id, operation, line, debit, credit, amount)
  }
  const openCase = (order, reason) => run("INSERT INTO product_case VALUES (?,?,?,'open')", randomUUID(), order.id, reason)
  const checkedText = (value, max = 200) => {
    const text = value?.trim()
    if (!text || text.length > max) fail(400, `Enter text of 1–${max} characters.`)
    return text
  }
  const number = (value, minimum, maximum) => {
    const count = Number(value)
    if (!/^-?\d+$/.test(value ?? '') || !Number.isSafeInteger(count) || count < minimum || count > maximum) {
      fail(400, `Enter a whole number from ${minimum} to ${maximum}.`)
    }
    return count
  }
  const lines = order => all('SELECT * FROM product_line WHERE order_id=? ORDER BY rowid', order.id)
  const totals = (table, line, condition = '') => get(
    `SELECT coalesce(sum(quantity),0) AS total FROM ${table} WHERE line_id=? ${condition}`, line).total
  const sameSeller = (actor, order) => has(actor, 'seller', order.city_id, order.org_id)
  const customer = (actor, order) => actor === order.customer_id && has(actor, 'customer', order.city_id)
  const operating = (actor, order) => has(actor, 'operator', order.city_id)
  const financial = (actor, order) => has(actor, 'finance', order.city_id)
  const releaseStock = order => {
    for (const line of lines(order)) run('UPDATE listing SET units=units+? WHERE id=?', line.quantity, line.listing_id)
  }
  function expire() {
    if (!get("SELECT 1 FROM product_order WHERE state='held' AND hold_until<=? LIMIT 1", now())) return
    transaction(() => {
      for (const order of all("SELECT * FROM product_order WHERE state='held' AND hold_until<=? ORDER BY hold_until LIMIT 100", now())) {
        releaseStock(order)
        run("UPDATE product_order SET state='expired' WHERE id=?", order.id)
        pay(order, 'voided', { source: 'sweep' })
        audit(null, order, 'hold_expired', 'Inventory released')
      }
    })
  }

  function readOrder(actor, id) {
    if (!idPattern.test(id ?? '')) fail(404, 'Product order not found.')
    const order = get('SELECT * FROM product_order WHERE id=?', id)
    if (!order || ![customer, sameSeller, operating, financial].some(check => check(actor, order))) {
      fail(404, 'Product order not found.')
    }
    return order
  }

  function currentCart(actor) {
    const rows = all(`SELECT l.id,l.name,l.city_id,l.org_id,l.price AS current_price,l.units,l.published,
      c.quantity,c.price,city.currency,city.zone,city.enabled,org.approved,
      r.state AS seller_state
      FROM product_cart c JOIN listing l ON l.id=c.listing_id JOIN city ON city.id=l.city_id
      JOIN organization org ON org.id=l.org_id
      LEFT JOIN seller_review r ON r.city_id=l.city_id AND r.org_id=l.org_id
      WHERE c.customer_id=? ORDER BY l.id`, actor)
    return { rows, quote: cartKey(rows), total: rows.reduce((sum, row) => sum + row.quantity * row.price, 0) }
  }

  function sellerAction(actor, action, fields) {
    const { city, org } = fields
    const review = get('SELECT * FROM seller_review WHERE city_id=? AND org_id=?', city ?? '', org ?? '')
    if (!review) fail(404, 'Seller application not found.')
    if (action === 'review_seller') {
      if (!has(actor, 'operator', city)) fail(403, 'City operations access required.')
      if (review.state !== 'submitted' || !['approved', 'declined'].includes(fields.decision)) fail(409, 'Invalid seller review decision.')
      // DEC-17: the first approval that makes the business visible waits for partner verification.
      if (fields.decision === 'approved' && !get('SELECT approved FROM organization WHERE id=?', org).approved) partners.requireVerified(org)
      run('UPDATE seller_review SET state=? WHERE city_id=? AND org_id=?', fields.decision, city, org)
      if (fields.decision === 'approved') run('UPDATE organization SET approved=1 WHERE id=?', org)
      event(actor, city, null, 'seller_' + fields.decision, org)
      return
    }
    if (!has(actor, 'seller', city, org)) fail(403, 'Seller scope required.')
    if (action === 'apply_seller') {
      if (!['draft', 'declined'].includes(review.state)) fail(409, 'Application is already submitted or approved.')
      run("UPDATE seller_review SET state='submitted',note=? WHERE city_id=? AND org_id=?", checkedText(fields.note), city, org)
      event(actor, city, null, 'seller_application', org)
      return
    }
    if (review.state !== 'approved') fail(403, 'Seller review must be approved before managing listings.')
    if (action === 'list_product') {
      const id = randomUUID()
      const categoryId = fields.category ? catalogue.requireCategory(fields.category, 'product') : 'general-products'
      run("INSERT INTO listing VALUES (?,'product',?,?,?,?,?,?,1,NULL,NULL)", id, city, org,
        checkedText(fields.name, 80), checkedText(fields.note), number(fields.price, 1, 100000000), number(fields.units, 0, 10000))
      catalogue.attachSingleListing(id, categoryId)
      event(actor, city, null, 'product_listed', id)
      return
    }
    const listing = get("SELECT * FROM listing WHERE id=? AND city_id=? AND org_id=? AND kind='product'", fields.listing ?? '', city, org)
    if (!listing) fail(404, 'Product listing not found.')
    const delta = number(fields.units, -10000, 10000)
    const price = number(fields.price, 1, 100000000)
    if (!['0', '1'].includes(fields.published)) fail(400, 'Choose listing visibility.')
    if (listing.units + delta < 0 || listing.units + delta > 10000) fail(409, 'Stock adjustment exceeds available stock limits.')
    run('UPDATE listing SET units=units+?,price=?,published=? WHERE id=?', delta, price, Number(fields.published), listing.id)
    event(actor, city, null, 'inventory_adjusted', JSON.stringify({ listing: listing.id, delta, oldPrice: listing.price, price }))
  }

  function cartAction(actor, fields) {
    const listing = get(`SELECT l.*, city.enabled, org.approved, review.state AS review
      FROM listing l JOIN city ON city.id=l.city_id JOIN organization org ON org.id=l.org_id
      LEFT JOIN seller_review review ON review.city_id=l.city_id AND review.org_id=l.org_id
      WHERE l.id=? AND l.kind='product'`, fields.listing ?? '')
    if (!listing || !has(actor, 'customer', listing.city_id)) fail(404, 'Product listing not found.')
    const quantity = number(fields.quantity, 0, 20)
    if (quantity === 0) {
      run('DELETE FROM product_cart WHERE customer_id=? AND listing_id=?', actor, listing.id)
      return
    }
    intake(actor, listing.city_id, 'product')
    if (!listing.published || !listing.enabled || !listing.approved || listing.review !== 'approved' || listing.units < quantity) {
      fail(409, 'Requested quantity is unavailable.')
    }
    const cart = currentCart(actor)
    if (cart.rows.some(row => row.org_id !== listing.org_id || row.city_id !== listing.city_id)) {
      fail(409, 'Finish or clear the current cart before shopping with another seller or city.')
    }
    if (!cart.rows.some(row => row.id === listing.id) && cart.rows.length >= 10) fail(409, 'Cart has ten different products.')
    run(`INSERT INTO product_cart VALUES (?,?,?,?) ON CONFLICT(customer_id,listing_id)
      DO UPDATE SET quantity=excluded.quantity,price=excluded.price`,
    actor, listing.id, quantity, listing.price)
  }

  function holdCart(actor, fields) {
    if (!idPattern.test(fields.key ?? '') || !/^[a-f0-9]{64}$/.test(fields.quote ?? '')) fail(400, 'Checkout reference is invalid.')
    const existing = get('SELECT * FROM product_order WHERE customer_id=? AND request_key=?', actor, fields.key)
    if (existing) {
      if (!customer(actor, existing)) fail(403, 'City customer access required.')
      if (existing.request_hash !== fields.quote || existing.zone !== fields.zone) fail(409, 'Checkout reference has already been used.')
      return existing.id
    }
    const { rows, quote, total } = currentCart(actor)
    if (!rows.length || quote !== fields.quote) fail(409, 'Cart changed. Review it before checkout.')
    const first = rows[0]
    intake(actor, first.city_id, 'product')
    if (fields.zone !== first.zone) fail(409, 'The cart is outside your selected delivery zone.')
    for (const row of rows) {
      if (!has(actor, 'customer', row.city_id)) fail(403, 'City customer access required.')
      if (row.org_id !== first.org_id || row.city_id !== first.city_id || !row.enabled || !row.published || !row.approved ||
          row.seller_state !== 'approved' || row.price !== row.current_price) fail(409, 'Price, seller, or coverage changed. Review the cart.')
      if (!run('UPDATE listing SET units=units-? WHERE id=? AND units>=?', row.quantity, row.id, row.quantity).changes) {
        fail(409, 'Stock changed. Review the cart.')
      }
    }
    const id = randomUUID()
    const rates = rows.map(row => commission.forListing({ id: row.id, kind: 'product', city_id: row.city_id, org_id: row.org_id }))
    const fee = rows.reduce((sum, row, index) => sum + feeFor(row.price, row.quantity, rates[index].rate_bps), 0)
    run("INSERT INTO product_order VALUES (?,?,?,?,?,?,?,?,?,'held',?,?)",
      id, actor, first.city_id, first.org_id, first.zone, first.currency, now() + holdDuration, fields.key, quote, total, fee)
    rows.forEach((row, index) => {
      const line = randomUUID()
      run('INSERT INTO product_line VALUES (?,?,?,?,?,?)', line, id, row.id, row.name, row.price, row.quantity)
      commission.snapshot('product_line', line, rates[index])
    })
    // One invoice model per order (DEC-26), fixed now so the customer's invoice matches what they checked out.
    taxes.orderModel(id, first.city_id, rows.map(row => catalogue.categoryOfListing(row.id)))
    payments.open({ kind: 'product_order', id, city: first.city_id, amount: total, currency: first.currency, actor })
    // The provider is chosen by city and the first line's category (one seller per cart, DEC-9).
    gateways.start('product_order', id, { city: first.city_id, category: catalogue.categoryOfListing(first.id) })
    run('DELETE FROM product_cart WHERE customer_id=?', actor)
    event(actor, first.city_id, id, 'stock_held', 'Payment due within ten minutes')
    return id
  }

  function simulatePayment(actor, order, action, fields) {
    if (!idPattern.test(fields.reference ?? '')) fail(400, 'Payment event reference is invalid.')
    const amount = number(fields.amount, 1, 20000000000)
    if (order.amount !== amount || order.currency !== fields.currency) fail(409, 'Payment amount or currency does not match the order.')
    const previous = get('SELECT * FROM product_payment_event WHERE event_id=?', fields.reference)
    const failed = action === 'fail_payment'
    if (previous) {
      if (previous.order_id !== order.id || (previous.outcome === 'payment_failed') !== failed) {
        fail(409, 'Payment event reference has already been used.')
      }
      return
    }
    if (failed) {
      if (order.state !== 'held' || order.hold_until <= now()) fail(409, 'Payment failure is only applicable to an active hold.')
      releaseStock(order)
      run("INSERT INTO product_payment_event VALUES (?,?,?,?,'payment_failed')", fields.reference, order.id, amount, order.currency)
      pay(order, 'failed', { actor, reference: fields.reference })
      run("UPDATE product_order SET state='payment_failed' WHERE id=?", order.id)
      audit(actor, order, 'payment_failed', fields.reference)
      return
    }
    if (!['held', 'expired', 'cancelled', 'payment_failed'].includes(order.state)) fail(409, 'A capture has already been recorded.')
    const late = order.state !== 'held' || order.hold_until <= now()
    if (late && order.state === 'held') releaseStock(order)
    post(order, 'capture', 'simulated_clearing', 'customer_funds', amount)
    pay(order, 'captured', { actor, reference: fields.reference })
    if (late) payments.refund('product_order', order.id, amount, { actor, reference: fields.reference })
    if (late) {
      post(order, 'late_refund', 'customer_funds', 'simulated_clearing', amount)
      openCase(order, 'Late payment automatically refunded in simulator')
    }
    const outcome = late ? 'late_refunded' : 'paid'
    run('INSERT INTO product_payment_event VALUES (?,?,?,?,?)', fields.reference, order.id, amount, order.currency, outcome)
    run('UPDATE product_order SET state=? WHERE id=?', outcome, order.id)
    if (!late) {
      fulfilment.ensureOrder({ ...order, state: 'paid' })
      gateways.afterCapture('product_order', order.id, { recipient: 'org:' + order.org_id, share: order.amount - order.fee })
    }
    audit(actor, order, late ? 'late_payment_refunded' : 'payment_captured', fields.reference)
  }

  function lineFor(order, id) {
    const line = get('SELECT * FROM product_line WHERE id=? AND order_id=?', id ?? '', order.id)
    if (!line) fail(404, 'Order line not found.')
    return line
  }

  function shipmentAction(actor, order, action, fields) {
    if (order.state !== 'paid') fail(409, 'The order must be paid and awaiting delivery.')
    const line = lineFor(order, fields.line)
    if (action === 'ship_product') {
      const quantity = number(fields.quantity, 1, line.quantity)
      const tracking = checkedText(fields.reference, 80)
      if (totals('product_shipment', line.id) + quantity > line.quantity) fail(409, 'Quantity exceeds unshipped units.')
      if (get('SELECT 1 FROM product_shipment WHERE tracking=?', tracking)) fail(409, 'Tracking reference already in use.')
      // The units leave a stock location that holds them (DEC-22); the seller may name one.
      const from = inventory.shipFrom(line.listing_id, quantity, fields.location)
      const shipment = randomUUID()
      run("INSERT INTO product_shipment VALUES (?,?,?,?,'shipped')", shipment, line.id, quantity, tracking)
      inventory.recordShipment(shipment, from)
      fulfilment.orderAction(actor, order, 'shipped', { tracking })
      audit(actor, order, 'product_shipped', tracking)
      return
    }
    const shipment = get("SELECT * FROM product_shipment WHERE id=? AND line_id=? AND state='shipped'", fields.reference ?? '', line.id)
    if (!shipment) fail(409, 'This shipment is unavailable for delivery confirmation.')
    run("UPDATE product_shipment SET state='delivered' WHERE id=?", shipment.id)
    fulfilment.orderAction(actor, order, 'delivered', { shipment: shipment.id, proof: fields.proof })
    const fee = lineFee(line, shipment.quantity)
    post(order, 'delivery:' + shipment.id, 'customer_funds', 'seller_payable', line.price * shipment.quantity - fee)
    post(order, 'delivery:' + shipment.id, 'customer_funds', 'commission', fee, 2)
    if (lines(order).every(item => totals('product_shipment', item.id, "AND state='delivered'") === item.quantity)) {
      run("UPDATE product_order SET state='delivered' WHERE id=?", order.id)
    }
    audit(actor, order, 'delivery_confirmed', shipment.tracking)
  }

  function returnAction(actor, order, action, fields) {
    if (!['paid','delivered'].includes(order.state)) fail(409, 'Only delivered units can be returned.')
    if (get('SELECT 1 FROM product_payout WHERE order_id=?', order.id)) fail(409, 'Settlement has started. Open a support case for recovery.')
    const line = lineFor(order, fields.line)
    if (action === 'request_return') {
      const quantity = number(fields.quantity, 1, line.quantity)
      const delivered = totals('product_shipment', line.id, "AND state='delivered'")
      if (totals('product_return', line.id, "AND state<>'declined'") + quantity > delivered) {
        fail(409, 'Quantity exceeds delivered units available for return.')
      }
      const id = randomUUID()
      run("INSERT INTO product_return VALUES (?,?,?,?,?,?,NULL,'requested')", id, line.id, quantity, checkedText(fields.note),
        line.price * quantity, lineFee(line, quantity))
      audit(actor, order, action, id)
      return
    }
    const item = get('SELECT * FROM product_return WHERE id=? AND line_id=?', fields.reference ?? '', line.id)
    if (!item) fail(404, 'Return not found.')
    if (action === 'refund_return') {
      if (item.state !== 'received') fail(409, 'Only a received return can be refunded.')
      post(order, 'return:' + item.id, 'seller_payable', 'simulated_clearing', item.amount - item.fee)
      post(order, 'return:' + item.id, 'commission', 'simulated_clearing', item.fee, 2)
      run("UPDATE product_return SET state='refunded' WHERE id=?", item.id)
      payments.refund('product_order', order.id, item.amount, { actor, reference: item.id })
    } else {
      if (item.state !== 'requested' || !['restock', 'damaged', 'decline'].includes(fields.decision)) fail(409, 'Return inspection is unavailable.')
      if (fields.decision === 'decline') run("UPDATE product_return SET state='declined' WHERE id=?", item.id)
      else {
        run("UPDATE product_return SET state='received',disposition=? WHERE id=?", fields.decision, item.id)
        if (fields.decision === 'restock') run('UPDATE listing SET units=units+? WHERE id=?', item.quantity, line.listing_id)
      }
    }
    audit(actor, order, action, item.id)
  }

  function payoutAction(actor, order, action, fields) {
    const payout = get('SELECT * FROM product_payout WHERE order_id=?', order.id)
    if (action === 'prepare_settlement') {
      if (order.state !== 'delivered' || payout) fail(409, 'Order delivery or settlement state prevents payout preparation.')
      if (get(`SELECT 1 FROM product_return r JOIN product_line l ON l.id=r.line_id
        WHERE l.order_id=? AND r.state IN ('requested','received')`, order.id) ||
        get("SELECT 1 FROM product_case WHERE order_id=? AND state='open'", order.id)) fail(409, 'Resolve open returns and support cases before settlement.')
      const amount = get(`SELECT coalesce(sum(CASE WHEN credit='seller_payable' THEN amount ELSE -amount END),0) AS net
        FROM product_journal WHERE order_id=? AND (credit='seller_payable' OR debit='seller_payable')`, order.id).net
      if (amount <= 0) fail(409, 'No remaining payable to settle.')
      // Statutory amounts are kept back from the payout and owed onward (DEC-25): TCS, TDS, s.9(5) GST.
      const kept = taxes.withholding('product_order', order.id)
      const withheld = kept.tcs + kept.tds + kept.gst_9_5
      if (withheld >= amount) fail(409, 'Statutory amounts exceed the payable. Finance review required.')
      post(order, 'withholding', 'seller_payable', 'tcs_payable', kept.tcs, 1)
      post(order, 'withholding', 'seller_payable', 'tds_payable', kept.tds, 2)
      post(order, 'withholding', 'seller_payable', 'gst_9_5_payable', kept.gst_9_5, 3)
      run("INSERT INTO product_payout VALUES (?,?,?,NULL,NULL,'proposed')", order.id, amount - withheld, actor)
    } else if (action === 'approve_settlement') {
      if (payout?.state !== 'proposed') fail(409, 'No payout is awaiting approval.')
      if (payout.maker === actor) fail(403, 'A different finance actor must approve this payout.')
      const hold = partners.payoutHold(order.org_id)
      if (hold) fail(409, hold)
      if (get("SELECT 1 FROM product_case WHERE order_id=? AND state='open'", order.id)) fail(409, 'Resolve open support cases before approving payout.')
      post(order, 'payout', 'seller_payable', 'simulated_clearing', payout.amount)
      const reference = 'demo-' + randomUUID()
      run("UPDATE product_payout SET state='submitted',checker=?,provider_ref=? WHERE order_id=?", actor, reference, order.id)
      gateways.instruct('product_order', order.id, { recipient: 'org:' + order.org_id, amount: payout.amount,
        withheld: taxes.posted('product_order', order.id), reference, actor })
    } else if (action === 'match_settlement') {
      if (!payout || !['submitted','mismatch'].includes(payout.state)) fail(409, 'No submitted payout to reconcile.')
      const reference = checkedText(fields.reference, 100)
      const amount = number(fields.amount, 1, 20000000000)
      const currency = checkedText(fields.currency, 8)
      const ledger = get("SELECT amount FROM product_journal WHERE order_id=? AND operation='payout' AND line=1", order.id)
      const matches = reference === payout.provider_ref && amount === payout.amount && amount === ledger?.amount && currency === order.currency
      run('INSERT INTO product_settlement_report(order_id,checked_by,reference,amount,currency,matched) VALUES (?,?,?,?,?,?)',
        order.id, actor, reference, amount, currency, Number(matches))
      run('UPDATE product_payout SET state=? WHERE order_id=?', matches ? 'reconciled' : 'mismatch', order.id)
      audit(actor, order, matches ? 'payout_matched' : 'payout_mismatch', reference)
      return
    } else {
      if (!payout || !['submitted','mismatch','reconciled'].includes(payout.state) || fields.reference !== payout.provider_ref) {
        fail(409, 'A matching provider payout reference is required for reversal.')
      }
      if (payout.maker === actor) fail(403, 'A different finance actor must confirm a reversal.')
      post(order, 'payout_reversal', 'simulated_clearing', 'seller_payable', payout.amount)
      run("UPDATE product_payout SET state='reversed' WHERE order_id=?", order.id)
      openCase(order, 'Simulated payout reversed. Finance review required.')
    }
    audit(actor, order, action)
  }

  const orderActions = {
    capture_payment: [operating, simulatePayment],
    fail_payment: [operating, simulatePayment],
    accept_order: [sameSeller, (actor, order, action) => fulfilment.orderAction(actor, order, action)],
    pack_order: [sameSeller, (actor, order, action) => fulfilment.orderAction(actor, order, action)],
    ship_product: [sameSeller, shipmentAction],
    deliver_product: [sameSeller, shipmentAction],
    request_return: [customer, returnAction],
    inspect_return: [sameSeller, returnAction],
    refund_return: [financial, returnAction],
    prepare_settlement: [financial, payoutAction],
    approve_settlement: [financial, payoutAction],
    match_settlement: [financial, payoutAction],
    reverse_settlement: [financial, payoutAction],
    open_case: [customer, (actor, order, action, fields) => {
      openCase(order, checkedText(fields.note))
      audit(actor, order, action)
    }],
    resolve_case: [operating, (actor, order, action, fields) => {
      if (!run("UPDATE product_case SET state='resolved' WHERE id=? AND order_id=? AND state='open'", fields.reference ?? '', order.id).changes) {
        fail(409, 'This case is unavailable.')
      }
      audit(actor, order, action, checkedText(fields.note))
    }],
    cancel_hold: [customer, (actor, order) => {
      if (order.state !== 'held') fail(409, 'Only an unpaid active hold can be cancelled.')
      releaseStock(order)
      run("UPDATE product_order SET state='cancelled' WHERE id=?", order.id)
      pay(order, 'voided', { actor })
      audit(actor, order, 'hold_cancelled')
    }],
  }

  function perform(actor, fields) {
    const { action } = fields
    if (['create_product', 'add_variant', 'offer_sku'].includes(action)) {
      catalogue.command(actor, action, fields)
      return '/product-desk'
    }
    if (['apply_seller', 'review_seller', 'list_product', 'edit_product'].includes(action)) {
      sellerAction(actor, action, fields)
      return '/product-desk'
    }
    if (action === 'cart_item') {
      cartAction(actor, fields)
      return '/cart'
    }
    if (action === 'hold_cart') return '/product-orders/' + holdCart(actor, fields)
    if (!Object.hasOwn(orderActions, action)) fail(400, 'Unknown product action.')
    const order = readOrder(actor, fields.order)
    const [allowed, execute] = orderActions[action]
    if (!allowed(actor, order)) fail(403, 'This product action requires a different role.')
    execute(actor, order, action, fields)
    return '/product-orders/' + order.id
  }

  // A provider's verified webhook (gateways.mjs), inside its transaction: the same capture or failure an operator
  // would record, with no person as actor, followed by the same follow-ups as a command.
  function providerPayment(id, fields, failed) {
    const order = get('SELECT * FROM product_order WHERE id=?', id)
    if (!order) return
    simulatePayment(null, order, failed ? 'fail_payment' : 'capture_payment', fields)
    inventory.syncOrder(id)
    taxes.sync('product_order', id)
    gateways.sync('product_order', id)
  }

  return {
    expire,
    cart: currentCart,
    providerCapture: (id, fields) => providerPayment(id, fields, false),
    providerFailure: (id, fields) => {
      const order = get('SELECT * FROM product_order WHERE id=?', id)
      if (order?.state === 'held' && order.hold_until > now()) providerPayment(id, fields, true)
    },
    command(actor, { commandId, csrf, ...fields }) {
      if (!idPattern.test(commandId ?? '')) fail(400, 'Product command reference is invalid.')
      const hash = createHash('sha256').update(JSON.stringify(Object.entries(fields).sort())).digest('hex')
      expire()
      return transaction(() => {
        const previous = get('SELECT request_hash,location FROM product_command WHERE actor_id=? AND id=?', actor, commandId)
        if (previous) {
          if (previous.request_hash !== hash) fail(409, 'Product command reference has already been used.')
          return previous.location
        }
        const location = perform(actor, fields)
        // Tax documents follow the facts this command recorded (shipment, refund, payout), in the same transaction.
        const order = location.match(/^\/product-orders\/(.+)$/)?.[1]
        if (order) {
          inventory.syncOrder(order)
          taxes.sync('product_order', order)
          gateways.sync('product_order', order)
        } else if (fields.action === 'edit_product') inventory.sync(fields.listing, { actor, note: 'Stock changed on the listing' })
        else if (fields.org) inventory.syncOrg(fields.org)
        run('INSERT INTO product_command VALUES (?,?,?,?)', actor, commandId, hash, location)
        return location
      })
    },
    workspace(actor) {
      const reviews = all(`SELECT r.*, o.name AS seller,
        EXISTS (SELECT 1 FROM grant_scope g WHERE g.actor_id=? AND g.city_id=r.city_id AND g.role='operator') AS can_review,
        EXISTS (SELECT 1 FROM grant_scope g WHERE g.actor_id=? AND g.city_id=r.city_id AND g.role='seller' AND g.org_id=r.org_id) AS can_sell FROM seller_review r JOIN organization o ON o.id=r.org_id
        WHERE EXISTS (SELECT 1 FROM grant_scope g WHERE g.actor_id=? AND g.city_id=r.city_id
          AND (g.role='operator' OR (g.role='seller' AND g.org_id=r.org_id))) ORDER BY r.city_id,r.org_id`, actor, actor, actor)
      const inventory = all(`SELECT l.* FROM listing l WHERE l.kind='product' AND EXISTS (SELECT 1 FROM grant_scope g
        WHERE g.actor_id=? AND g.city_id=l.city_id AND g.role='seller' AND g.org_id=l.org_id) ORDER BY l.name`, actor)
      const orders = all(`SELECT o.id,o.state,o.amount,o.currency,o.zone,
        (SELECT l.name FROM product_line l WHERE l.order_id=o.id ORDER BY l.rowid LIMIT 1) AS item,
        (SELECT count(*) FROM product_case c WHERE c.order_id=o.id AND c.state='open') AS open_cases,
        (SELECT p.state FROM product_payout p WHERE p.order_id=o.id) AS payout_state FROM product_order o
        WHERE EXISTS (SELECT 1 FROM grant_scope g WHERE g.actor_id=? AND g.city_id=o.city_id
          AND (g.role IN ('operator','finance') OR (g.role='seller' AND g.org_id=o.org_id)
            OR (g.role='customer' AND o.customer_id=?)))
        ORDER BY o.rowid DESC LIMIT 100`, actor, actor)
      return { reviews, inventory, orders, products: catalogue.sellerProducts(actor), offerable: catalogue.offerable(actor),
        categories: catalogue.categories('product') }
    },
    details(actor, id) {
      const order = readOrder(actor, id)
      const roles = { customer: customer(actor, order), seller: sameSeller(actor, order), operator: operating(actor, order), finance: financial(actor, order) }
      const payout = get('SELECT * FROM product_payout WHERE order_id=?', id)
      const { request_key, request_hash, ...visible } = order
      const detailed = lines(order).map(line => ({
        ...line, shipments: all('SELECT * FROM product_shipment WHERE line_id=? ORDER BY rowid', line.id),
        returns: all('SELECT * FROM product_return WHERE line_id=? ORDER BY rowid', line.id),
        ...(roles.finance || roles.seller ? { commission_bps: commission.rateOf('product_line', line.id) } : {}),
        // Where the seller can ship from: active locations with units on hand (DEC-22).
        ...(roles.seller ? { locations: all("SELECT id, name FROM stock_location WHERE org_id=? AND city_id=? AND active=1 ORDER BY created_ms, rowid", order.org_id, order.city_id)
          .map(location => ({ ...location, on_hand: inventory.onHand(line.listing_id, location.id) })) } : {}),
      }))
      const moneyView = roles.customer || roles.operator || roles.finance
      const charges = payments.list('product_order', id)
      return {
        order: visible, roles,
        fulfilment: fulfilment.orderView(id),
        status: { ...productOrderStatus(order, detailed, fulfilment.orderView(id)), payment: charges.find(item => item.purpose === 'charge')?.state ?? null },
        payments: moneyView ? charges : [],
        lines: detailed,
        payout: roles.finance ? payout : payout && { state: payout.state },
        reports: roles.finance ? all('SELECT reference,amount,currency,matched FROM product_settlement_report WHERE order_id=? ORDER BY id', id) : [],
        journal: roles.finance ? all('SELECT operation,debit,credit,amount FROM product_journal WHERE order_id=? ORDER BY rowid', id) : [],
        timeline: all('SELECT action,created_at FROM product_event WHERE order_id=? ORDER BY id', id),
        cases: roles.customer || roles.operator || roles.finance
          ? all('SELECT * FROM product_case WHERE order_id=? ORDER BY rowid', id) : [],
      }
    },
  }
}
