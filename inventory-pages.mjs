/**
 * inventory-pages.mjs · HTML for stock and locations (/inventory).
 *
 * Why: distributors need to see and change stock per location, and city operators need to see stock problems,
 *   without a database editor (G-13, DEC-22).
 * Purpose: per business and city, a table of products by location (on hand, promised to customers, for sale), forms
 *   to add locations, receive, count and transfer, the recent ledger, and any change no command explained.
 * Must never: decide permissions or compute stock (inventory.mjs does); offer edit forms to read-only viewers.
 * Dependencies: helpers passed in by app.mjs. Consumers: app.mjs.
 * Position: presentation layer.
 */
import { randomUUID } from 'node:crypto'

const REASONS = {
  opening: 'Opening balance', receive: 'Received', count: 'Stock count', transfer_in: 'Transfer in', transfer_out: 'Transfer out',
  shipment: 'Shipped to customer', return_restock: 'Return restocked', legacy_shipment: 'Shipped (older order)',
  adjust: 'Stock edited on the listing', reconcile: 'Unexplained change',
}

export function inventoryPages({ escape, form, date }) {
  function view(session, record) {
    if (!record.scopes.length) return '<p>No distributor stock in your scope.</p>'
    return `<p class="intro">On hand is what is physically at each location. Promised is what paid or held orders still need.
      For sale is what customers can buy now (on hand minus promised). Every change is in the ledger; a change that no
      action explains is listed as unexplained so it can be checked.</p>` + record.scopes.map(scope => {
      const act = (action, label, controls, fields = {}) =>
        form('/inventory-action', session, controls, label, { action, commandId: randomUUID(), ...fields })
      const active = scope.locations.filter(location => location.active)
      const pick = (label, name, list) => `<label>${label}<select name="${name}" required>${list.map(item =>
        `<option value="${escape(item.id)}">${escape(item.name)}</option>`).join('')}</select></label>`
      const head = `<tr><th>Product</th>${scope.locations.map(location => `<th>${escape(location.name)}${location.active ? '' : ' (inactive)'}</th>`).join('')}
        <th>On hand</th><th>Promised</th><th>For sale</th></tr>`
      const rows = scope.listings.map(listing => `<tr><td>${escape(listing.name)}</td>${scope.locations.map(location =>
        `<td>${listing.by_location[location.id]}</td>`).join('')}<td>${listing.on_hand}</td><td>${listing.reserved}</td>
        <td>${listing.available}${listing.difference ? ` <strong>(off by ${listing.difference})</strong>` : ''}</td></tr>`).join('')
      const listings = scope.listings.map(item => ({ id: item.id, name: item.name }))
      const forms = scope.editable && listings.length && active.length ? `
        <h3>Receive stock</h3>${act('receive', 'Receive', pick('Location', 'location', active) + pick('Product', 'listing', listings) +
          '<label>Units<input name="quantity" type="number" min="1" max="10000" required></label><label>Note<input name="note" maxlength="200"></label>')}
        <h3>Record a stock count</h3>${act('count', 'Save count', pick('Location', 'location', active) + pick('Product', 'listing', listings) +
          '<label>Units counted<input name="counted" type="number" min="0" max="100000" required></label><label>Note<input name="note" maxlength="200"></label>')}
        ${active.length > 1 ? `<h3>Transfer between locations</h3>${act('transfer', 'Transfer', pick('From', 'location', active) + pick('To', 'to', active) +
          pick('Product', 'listing', listings) + '<label>Units<input name="quantity" type="number" min="1" max="100000" required></label>')}` : ''}` : ''
      const locationForms = scope.editable ? `<h3>Locations</h3><ul>${scope.locations.map(location => `<li>${escape(location.name)}
        ${location.address ? '· ' + escape(location.address) : ''} · ${location.active ? 'active' : 'inactive'}
        ${act('set_location', location.active ? 'Deactivate' : 'Activate', '', { location: location.id, active: location.active ? '0' : '1' })}</li>`).join('')}</ul>
        ${act('add_location', 'Add location', '<label>Name<input name="name" required maxlength="80"></label><label>Address<input name="address" required maxlength="300"></label>',
          { org: scope.org_id, city: scope.city_id })}` : ''
      const ledger = scope.movements.map(item => `<li>${date(item.created_ms)} · ${escape(item.location)} · ${escape(item.listing)} ·
        ${item.delta > 0 ? '+' : ''}${item.delta} · ${escape(REASONS[item.reason] ?? item.reason)}${item.note ? ' · ' + escape(item.note) : ''}</li>`).join('')
      return `<section><h2>${escape(scope.org)} · ${escape(scope.city)}${scope.editable ? '' : ' (view only)'}</h2>
        ${scope.unexplained.length ? `<p><strong>${scope.unexplained.length} unexplained change(s)</strong> in the recent ledger: check them against a count.</p>` : ''}
        <div class="table"><table><thead>${head}</thead><tbody>${rows || '<tr><td>No products yet.</td></tr>'}</tbody></table></div>
        ${forms}${locationForms}${ledger ? '<h3>Recent ledger</h3><ol>' + ledger + '</ol>' : ''}</section>`
    }).join('')
  }
  return { view }
}
