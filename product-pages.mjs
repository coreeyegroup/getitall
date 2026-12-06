/**
 * product-pages.mjs · HTML for the product cart, seller workspace and product order pages.
 *
 * Purpose: Render forms that post idempotent product commands, including catalogue (product and variant) forms.
 * Must never: decide permissions (it only hides controls; product-pilot.mjs enforces).
 * Dependencies: helpers from app.mjs. Consumers: app.mjs.
 */
import { randomUUID } from 'node:crypto'

const words = key => key.replaceAll('_', ' ')

export function productPages({ escape, form, money, date }) {
  const command = (session, action, label, controls, fields = {}) =>
    form('/product-action', session, controls, label, { action, commandId: randomUUID(), ...fields })
  const input = (label, field, value = '', attributes = '') =>
    `<label>${label}<input name="${field}" value="${escape(value)}" required ${attributes}></label>`
  const text = (label, field) => input(label, field, '', 'maxlength="200"')
  const quantity = (value = 1, max = 20) => input('Quantity', 'quantity', value, `type="number" min="1" max="${max}"`)
  const select = (label, name, choices, selected) => `<label>${label}<select name="${name}">${choices.map(([value, caption]) =>
    `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(caption)}</option>`).join('')}</select></label>`

  function cart(session, record) {
    if (!record.rows.length) return '<p>Your cart is empty.</p><p><a href="/products">Shop products</a></p>'
    const first = record.rows[0]
    const body = record.rows.map(row => `<li><h2><a href="/listing/${escape(row.id)}">${escape(row.name)}</a></h2>
      <p>${money(row.price, row.currency)} each · ${row.quantity} in cart</p>
      ${row.price !== row.current_price ? `<p>Current price: ${money(row.current_price, row.currency)}. Update quantity to accept it.</p>` : ''}
      ${command(session, 'cart_item', 'Update quantity', quantity(row.quantity), { listing: row.id })}
      ${command(session, 'cart_item', 'Remove item', '', { listing: row.id, quantity: '0' })}</li>`).join('')
    return `<ul class="cards">${body}</ul><p><strong>Total ${money(record.total, first.currency)}</strong></p>
      ${command(session, 'hold_cart', 'Reserve stock for 10 minutes',
        select('Delivery zone', 'zone', [['','Select delivery zone'], [first.zone, first.zone]]), { quote: record.quote, key: randomUUID() })}
      <p><a href="/products">Continue shopping</a></p>`
  }

  function workspace(session, record) {
    const orders = record.orders.map(order => `<li><a href="/product-orders/${escape(order.id)}">${escape(order.item)} · ${escape(order.id.slice(0,8))}</a>
      · ${escape(words(order.state))} · ${money(order.amount, order.currency)}${order.open_cases ? ` · ${order.open_cases} open cases` : ''}
      ${order.payout_state ? ` · Payout ${escape(words(order.payout_state))}` : ''}</li>`).join('')
    const reviews = record.reviews.map(review => {
      const fields = { city: review.city_id, org: review.org_id }
      const apply = review.can_sell && ['draft','declined'].includes(review.state)
        ? '<p>Before approval, complete <a href="/partner">business verification</a> (PAN, GST, bank account, documents).</p>' +
          command(session, 'apply_seller', 'Submit seller application', text('Synthetic seller profile', 'note'), fields) : ''
      const approve = review.can_review && review.state === 'submitted'
        ? command(session, 'review_seller', 'Review application',
          select('Decision', 'decision', [['approved','Approve seller'], ['declined','Decline seller']]), fields) : ''
      const categories = (record.categories ?? []).map(item => [item.id, item.path])
      const products = (record.products ?? []).filter(item => item.org_id === review.org_id)
      const list = review.can_sell && review.state === 'approved'
        ? command(session, 'list_product', 'Publish single product', text('Product name', 'name') + text('Description', 'note') +
          select('Category', 'category', categories, 'general-products') +
          input('Price in paise', 'price', '', 'type="number" min="1"') + input('Opening stock', 'units', '0', 'type="number" min="0"'), fields) : ''
      const master = review.can_sell && review.state === 'approved'
        ? command(session, 'create_product', 'Create product with variants', text('Product name', 'name') + text('Description', 'note') +
          `<label>Brand (optional)<input name="brand" maxlength="60"></label>` + select('Category', 'category', categories), fields) : ''
      const variant = review.can_sell && review.state === 'approved' && products.length
        ? command(session, 'add_variant', 'Publish variant (SKU)', select('Product', 'product', products.map(item => [item.id, item.name])) +
          input('SKU code', 'code', '', 'maxlength="64" pattern="[A-Za-z0-9._-]+"') +
          `<label>Options, for example Colour=Black; Size=M<input name="options" maxlength="200"></label>` +
          input('Price in paise', 'price', '', 'type="number" min="1"') + input('Opening stock', 'units', '0', 'type="number" min="0"'), fields) : ''
      return `<li><h2>${escape(review.seller)}</h2><p>${escape(review.city_id)} · ${escape(words(review.state))}</p>
        ${review.note ? `<p>${escape(review.note)}</p>` : ''}${apply}${approve}${list}${master}${variant}</li>`
    }).join('')
    const stock = record.inventory.map(item => `<li><h2>${escape(item.name)}</h2><p>Available stock: ${item.units}</p>
      ${command(session, 'edit_product', 'Save listing and stock',
        input('Stock adjustment', 'units', '0', 'type="number"') + input('Price in paise', 'price', item.price, 'type="number" min="1"') +
        select('Visibility', 'published', [['1','Published'],['0','Hidden']], String(item.published)),
        { city: item.city_id, org: item.org_id, listing: item.id })}</li>`).join('')
    const catalogue = (record.products ?? []).map(item => `<li><h2>${escape(item.name)}</h2><p>${escape(item.category)}${item.brand ? ' · ' + escape(item.brand) : ''}</p>
      <ul>${item.skus.map(sku => `<li>${escape(sku.code)}${sku.options !== '{}' ? ' · ' + escape(Object.values(JSON.parse(sku.options)).join(' / ')) : ''}
        ${sku.listing_id ? ` · ${escape(sku.city_id)} · ${money(sku.price, sku.currency)} · stock ${sku.units}${sku.published ? '' : ' · hidden'}` : ' · not offered'}</li>`).join('')}</ul></li>`).join('')
    // Supplier SKUs this distributor is authorised to stock and has not offered yet in that city (DEC-11).
    const offerable = (record.offerable ?? []).map(item => `<li><h2>${escape(item.name)} · ${escape(item.label)}</h2>
      <p>${escape(item.supplier)}${item.brand ? ' · ' + escape(item.brand) : ''} · SKU ${escape(item.code)} · ${escape(item.city_id)} · as ${escape(item.org_id)}</p>
      ${command(session, 'offer_sku', 'Offer in my city', input('Your price in paise', 'price', '', 'type="number" min="1"') +
        input('Opening stock', 'units', '0', 'type="number" min="0"'), { city: item.city_id, org: item.org_id, sku: item.sku_id })}</li>`).join('')
    return `<section><h2>Product orders</h2>${orders ? '<ul>' + orders + '</ul>' : '<p>No product orders in your scope.</p>'}</section>
      ${reviews ? '<section><h2>Seller approvals and publishing</h2><ul class="cards">' + reviews + '</ul></section>' : ''}
      ${offerable ? '<section><h2>Supplier products available to offer</h2><ul class="cards">' + offerable + '</ul></section>' : ''}
      ${catalogue ? '<section><h2>Catalogue</h2><ul class="cards">' + catalogue + '</ul></section>' : ''}
      ${stock ? '<section><h2>Inventory</h2><ul class="cards">' + stock + '</ul></section>' : ''}`
  }

  // Distributor steps and promise times (DEC-14).
  function fulfilmentPanel({ fulfilment: f, roles, order }, act) {
    if (!f) return ''
    const at = (label, value, late) => `<li>${label}: ${value ? date(value) : 'not yet'}${late ? ' · <strong>late</strong>' : ''}</li>`
    const steps = roles.seller && order.state === 'paid' ? [
      !f.accepted_ms ? act('accept_order', 'Accept order') : '',
      !f.packed_ms ? act('pack_order', 'Mark packed') : '',
    ].join('') : ''
    return `<section><h2>Fulfilment</h2><ul>${at('Accept by', f.accept_by_ms)}${at('Accepted', f.accepted_ms, f.accepted_ms && f.accept_late)}
      ${at('Packed', f.packed_ms)}${at('Dispatch by', f.dispatch_by_ms, f.dispatch_late)}</ul>${steps}</section>`
  }

  function orderPage(session, record) {
    const { order, roles, lines, payout, journal, reports, cases, timeline } = record
    const act = (action, label, controls = '', fields = {}) => command(session, action, label, controls, { order: order.id, ...fields })
    const active = ['paid','delivered'].includes(order.state)
    const items = lines.map(line => {
      const shipped = line.shipments.reduce((sum, item) => sum + item.quantity, 0)
      const delivered = line.shipments.filter(item => item.state === 'delivered').reduce((sum,item) => sum + item.quantity, 0)
      const returnable = delivered - line.returns.filter(item => item.state !== 'declined').reduce((sum,item) => sum + item.quantity, 0)
      const fields = { line: line.id }
      const shipments = line.shipments.map(item => `<li>${escape(item.tracking)} · ${item.quantity} · ${escape(words(item.state))}
        ${roles.seller && item.state === 'shipped' ? act('deliver_product', 'Confirm delivered',
          '<label>Proof of delivery (optional, for example who received it)<input name="proof" maxlength="120"></label>', { ...fields, reference: item.id }) : ''}</li>`).join('')
      const returns = line.returns.map(item => `<li>${item.quantity} · ${escape(words(item.state))} · ${escape(item.reason)}
        ${roles.seller && item.state === 'requested' ? act('inspect_return', 'Record inspection',
          select('Inspection outcome', 'decision', [['restock','Received and restockable'],['damaged','Received and damaged'],['decline','Decline return']]),
          { ...fields, reference: item.id }) : ''}
        ${roles.finance && item.state === 'received' ? act('refund_return', 'Confirm simulated line refund', '', { ...fields, reference: item.id }) : ''}</li>`).join('')
      return `<li><h2>${escape(line.name)}</h2><p>${line.quantity} ordered · ${shipped} shipped · ${delivered} delivered</p>
        ${roles.seller && active && shipped < line.quantity ? act('ship_product', 'Record shipment',
          quantity(1, line.quantity - shipped) + text('Synthetic tracking reference', 'reference') +
          ((line.locations ?? []).length > 1 ? select('Ship from', 'location', line.locations.map(item => [item.id, `${item.name} (${item.on_hand} on hand)`])) : ''), fields) : ''}
        ${shipments ? '<h3>Shipments</h3><ul>' + shipments + '</ul>' : ''}
        ${roles.customer && active && !payout && returnable > 0 ? act('request_return', 'Request line return',
          quantity(1, returnable) + text('Return reason', 'note'), fields) : ''}
        ${returns ? '<h3>Returns</h3><ul>' + returns + '</ul>' : ''}</li>`
    }).join('')
    const capture = roles.operator && ['held','expired','cancelled','payment_failed'].includes(order.state)
      ? act('capture_payment', 'Simulate payment notification', '',
        { reference: randomUUID(), amount: order.amount, currency: order.currency }) : ''
    const failPayment = roles.operator && order.state === 'held'
      ? act('fail_payment', 'Simulate payment failure', '',
        { reference: randomUUID(), amount: order.amount, currency: order.currency }) : ''
    const support = cases.map(item => `<li>${escape(item.reason)} · ${escape(words(item.state))}
      ${roles.operator && item.state === 'open' ? act('resolve_case', 'Resolve case', text('Resolution', 'note'), { reference: item.id }) : ''}</li>`).join('')
    let finance = ''
    if (roles.finance) {
      if (!payout && order.state === 'delivered') finance = act('prepare_settlement', 'Prepare sandbox payout')
      if (payout?.state === 'proposed' && session.actor_id !== payout.maker) finance = act('approve_settlement', 'Approve sandbox payout')
      if (payout && ['submitted','mismatch'].includes(payout.state)) finance = act('match_settlement', 'Compare sandbox report',
        input('Reported payout reference', 'reference') + input('Reported amount in paise', 'amount', '', 'type="number" min="1"') +
        input('Reported currency', 'currency', order.currency))
      if (payout && session.actor_id !== payout.maker && ['submitted','mismatch','reconciled'].includes(payout.state)) {
        finance += act('reverse_settlement', 'Record simulated reversal', input('Reversed payout reference', 'reference'))
      }
    }
    const deposit = payout?.provider_ref
      ? `<p>Expected report: ${escape(payout.provider_ref)} · ${money(payout.amount, order.currency)} (${payout.amount} paise)</p>` : ''
    const reportHistory = reports.map(item => `<li>${escape(item.reference)} · ${item.amount} paise ·
      ${escape(item.currency)} · ${item.matched ? 'Matched' : 'Mismatch'}</li>`).join('')
    const ledger = journal.map(item => `<li>${escape(item.operation)} · ${escape(item.debit)} → ${escape(item.credit)}
      · ${money(item.amount, order.currency)}</li>`).join('')
    return `<p><strong>${escape(words(order.state))}</strong> · ${money(order.amount, order.currency)} · ${escape(order.zone)}</p>
      ${order.state === 'held' ? `<p>Hold expires ${date(order.hold_until)}. A city operator can confirm the simulated payment.</p>` : ''}
      ${roles.customer && order.state === 'held' ? act('cancel_hold', 'Cancel unpaid hold') : ''}${capture}${failPayment}
      ${fulfilmentPanel(record, act)}
      <ul class="cards">${items}</ul>
      ${payout || finance || ledger ? `<section><h2>Settlement</h2>${payout ? `<p>${escape(words(payout.state))}</p>` : ''}
        ${deposit}${finance}${reportHistory ? '<h3>Reports checked</h3><ul>' + reportHistory + '</ul>' : ''}${ledger ? '<ul>' + ledger + '</ul>' : ''}</section>` : ''}
      ${support || roles.customer ? `<section><h2>Order support</h2>${support ? '<ul>' + support + '</ul>' : ''}
        ${roles.customer ? act('open_case', 'Open support case', text('Issue', 'note')) : ''}</section>` : ''}
      <section><h2>Timeline</h2><ol>${timeline.map(item => `<li>${escape(words(item.action))}</li>`).join('')}</ol></section>`
  }

  return {
    cart, workspace, orderPage,
    addProduct: (session, listing) => command(session, 'cart_item', 'Add to product cart', quantity(), { listing }),
  }
}
