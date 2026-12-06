/**
 * inventory.mjs · Stock locations and the stock ledger: on hand per location, reserved, available, and why each
 *   number changed.
 *
 * Why: up to 0.13.0 stock was one number per listing (G-13). A distributor with a shop and a store room could not say
 *   where units were, receive stock, count it, move it, or see why the number changed; a wrong number was invisible
 *   until an order could not be packed.
 * Purpose: keep listing.units (the sellable number every release uses) and explain it with an append-only ledger per
 *   location (DEC-22): on hand − reserved = available, checked after every product command and at start; any change
 *   no command explains is recorded as a visible "reconcile" movement, never hidden.
 * Responsibilities: locations (add, activate, deactivate when empty); receive, count, transfer; choosing and checking
 *   the location a shipment leaves from; syncing shipments, restocked returns, legacy sales and listing edits into the
 *   ledger once each; read models for distributors and city operators.
 * Must never: let on hand at a location go below zero through a command; change listing.units on a transfer; edit or
 *   delete a movement; count an event twice; touch order, payment or shipment state (the pilots own them).
 * Dependencies: store helpers. Consumers: store.mjs, product-pilot.mjs (shipping location, sync after commands), app.mjs.
 * Position: domain module "inventory".
 */
import { createHash, randomUUID } from 'node:crypto'

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function createInventory({ get, all, run, transaction, fail, now, has }) {
  const text = (value, what, max) => {
    const result = String(value ?? '').trim().replace(/\s+/g, ' ')
    if (!result || result.length > max) fail(400, `${what}: 1–${max} characters.`)
    return result
  }
  const whole = (value, min, max, what) => {
    const result = Number(value)
    if (!/^-?\d+$/.test(String(value ?? '')) || !Number.isSafeInteger(result) || result < min || result > max) fail(400, `${what}: a whole number from ${min} to ${max}.`)
    return result
  }
  const move = (location, listing, delta, reason, { reference = null, note = '', actor = null } = {}) => {
    if (delta) run('INSERT INTO stock_movement(location_id,listing_id,delta,reason,reference,note,actor_id,created_ms) VALUES (?,?,?,?,?,?,?,?)',
      location, listing, delta, reason, reference, note, actor, now())
  }
  const onHand = (listing, location) => get('SELECT coalesce(sum(delta),0) AS n FROM stock_movement WHERE listing_id=? AND location_id=?', listing, location).n
  const totalOnHand = listing => get('SELECT coalesce(sum(delta),0) AS n FROM stock_movement WHERE listing_id=?', listing).n

  // Units promised to customers but not yet shipped: held or paid pilot orders, and paid or packed legacy sales.
  const reserved = listing => get(`SELECT
      coalesce((SELECT sum(l.quantity - coalesce((SELECT sum(s.quantity) FROM product_shipment s WHERE s.line_id=l.id),0))
        FROM product_line l JOIN product_order o ON o.id=l.order_id WHERE l.listing_id=?1 AND o.state IN ('held','paid')),0)
      + (SELECT count(*) FROM sale WHERE listing_id=?1 AND kind='product' AND state IN ('paid','packed')) AS n`, listing).n

  function defaultLocation(org, city, create = true) {
    const found = get('SELECT * FROM stock_location WHERE org_id=? AND city_id=? AND active=1 ORDER BY created_ms, rowid LIMIT 1', org, city)
    if (found || !create) return found
    const id = randomUUID()
    run("INSERT INTO stock_location VALUES (?,?,?,'Main store','',1,NULL,?)", id, org, city, now())
    locationEvent(id, 'added', null)
    return get('SELECT * FROM stock_location WHERE id=?', id)
  }
  const locationOf = id => get('SELECT * FROM stock_location WHERE id=?', id ?? '')
  const seen = (kind, reference) => Boolean(get('SELECT 1 FROM stock_applied WHERE kind=? AND reference=?', kind, reference))
  const apply = (kind, reference) => run('INSERT OR IGNORE INTO stock_applied VALUES (?,?)', kind, reference)

  // Events that change units on hand and happened outside this module (shipments, restocked returns, legacy sales).
  function events(listingId) {
    return [
      ...all(`SELECT 'shipment' AS kind, s.id AS reference, -s.quantity AS delta, sl.location_id FROM product_shipment s
        JOIN product_line l ON l.id=s.line_id LEFT JOIN shipment_location sl ON sl.shipment_id=s.id WHERE l.listing_id=?`, listingId),
      // A restocked return goes back to the active location the line first shipped from (else the default).
      ...all(`SELECT 'return_restock' AS kind, r.id AS reference, r.quantity AS delta,
        (SELECT sl.location_id FROM product_shipment s JOIN shipment_location sl ON sl.shipment_id=s.id
          JOIN stock_location k ON k.id=sl.location_id AND k.active=1 WHERE s.line_id=l.id ORDER BY s.rowid LIMIT 1) AS location_id
        FROM product_return r
        JOIN product_line l ON l.id=r.line_id WHERE l.listing_id=? AND r.disposition='restock' AND r.state IN ('received','refunded')`, listingId),
      ...all(`SELECT 'legacy_shipment' AS kind, s.id AS reference, -1 AS delta, NULL AS location_id FROM sale s
        WHERE s.listing_id=? AND s.kind='product' AND EXISTS (SELECT 1 FROM audit a WHERE a.sale_id=s.id AND a.action='ship')`, listingId),
    ]
  }

  // Bring one listing's ledger up to date. `cause` names why listing.units changed when a command knows it
  // (a seller's stock edit); anything else left over is a visible reconcile movement.
  function sync(listingId, cause = null) {
    const listing = get("SELECT * FROM listing WHERE id=? AND kind='product'", listingId)
    if (!listing) return
    const home = defaultLocation(listing.org_id, listing.city_id)
    const pending = events(listingId).filter(event => !seen(event.kind, event.reference))
    if (!get('SELECT 1 FROM stock_movement WHERE listing_id=?', listingId)) {
      // First time: what exists now is the opening balance, and every earlier event is already in it.
      for (const event of pending) apply(event.kind, event.reference)
      move(home.id, listingId, listing.units + reserved(listingId), 'opening', { reference: 'opening:' + listingId })
      return
    }
    for (const event of pending) {
      // An outflow with no recorded location (a legacy sale shipped) leaves from a location that holds the units.
      const where = event.location_id ?? (event.delta < 0 ? stocked(listing, -event.delta)?.id ?? home.id : home.id)
      move(where, listingId, event.delta, event.kind, { reference: event.reference })
      apply(event.kind, event.reference)
    }
    let difference = listing.units - (totalOnHand(listingId) - reserved(listingId))
    const reason = cause ? 'adjust' : 'reconcile'
    const options = { actor: cause?.actor ?? null, note: cause?.note ?? '' }
    // A decrease comes out of locations that hold the units (oldest first), so no location goes below zero while
    // stock exists elsewhere; whatever is left lands on the default location, visibly negative.
    if (difference < 0) {
      for (const location of all('SELECT id FROM stock_location WHERE org_id=? AND city_id=? ORDER BY active DESC, created_ms, rowid', listing.org_id, listing.city_id)) {
        const take = Math.min(-difference, Math.max(0, onHand(listingId, location.id)))
        if (take) move(location.id, listingId, -take, reason, options)
        difference += take
        if (!difference) break
      }
    }
    if (difference) move(home.id, listingId, difference, reason, options)
  }

  const syncOrg = (org, cause = null) => {
    for (const { id } of all("SELECT id FROM listing WHERE kind='product' AND org_id=?", org)) sync(id, cause)
  }
  const syncOrder = orderId => {
    for (const { listing_id: id } of all('SELECT listing_id FROM product_line WHERE order_id=?', orderId)) sync(id)
  }
  const backfill = () => {
    for (const { id } of all("SELECT id FROM listing WHERE kind='product'")) sync(id)
  }

  const stocked = (listing, quantity) => all('SELECT * FROM stock_location WHERE org_id=? AND city_id=? AND active=1 ORDER BY created_ms, rowid', listing.org_id, listing.city_id)
    .find(item => onHand(listing.id, item.id) >= quantity)

  // Called by the product pilot before it records a shipment: which location the units leave from.
  function shipFrom(listingId, quantity, requested) {
    const listing = get('SELECT * FROM listing WHERE id=?', listingId)
    sync(listingId)
    let location
    if (requested) {
      location = locationOf(requested)
      if (!location || location.org_id !== listing.org_id || location.city_id !== listing.city_id || !location.active) fail(400, 'Choose an active location of this business in this city.')
    } else {
      location = stocked(listing, quantity) ?? defaultLocation(listing.org_id, listing.city_id)
    }
    if (onHand(listingId, location.id) < quantity) fail(409, `Only ${onHand(listingId, location.id)} on hand at ${location.name}. Receive or transfer stock first.`)
    return location.id
  }
  const locationEvent = (locationId, action, actor) =>
    run('INSERT INTO stock_location_event(location_id,action,actor_id,created_ms) VALUES (?,?,?,?)', locationId, action, actor, now())
  const recordShipment = (shipmentId, locationId) => run('INSERT INTO shipment_location VALUES (?,?)', shipmentId, locationId)

  const seller = (actor, org, city) => { if (!has(actor, 'seller', city, org)) fail(403, 'Distributor access for this city is required.') }
  function stockOf(actor, fields) {
    const location = locationOf(fields.location)
    if (!location) fail(404, 'Location not found.')
    seller(actor, location.org_id, location.city_id)
    const listing = get("SELECT * FROM listing WHERE id=? AND kind='product'", fields.listing ?? '')
    if (!listing || listing.org_id !== location.org_id || listing.city_id !== location.city_id) fail(400, 'Choose a product of this business in this city.')
    sync(listing.id)
    return { location, listing }
  }

  const actions = {
    add_location(actor, fields) {
      if (!get('SELECT 1 FROM city WHERE id=?', fields.city ?? '')) fail(404, 'City not found.')
      seller(actor, fields.org, fields.city)
      const name = text(fields.name, 'Location name', 80)
      if (get('SELECT 1 FROM stock_location WHERE org_id=? AND city_id=? AND name=?', fields.org, fields.city, name)) fail(409, 'A location with that name already exists.')
      const id = randomUUID()
      run('INSERT INTO stock_location VALUES (?,?,?,?,?,1,?,?)', id, fields.org, fields.city, name, text(fields.address, 'Address', 300), actor, now())
      locationEvent(id, 'added', actor)
    },
    set_location(actor, fields) {
      const location = locationOf(fields.location)
      if (!location) fail(404, 'Location not found.')
      seller(actor, location.org_id, location.city_id)
      const active = fields.active === '1' ? 1 : fields.active === '0' ? 0 : fail(400, 'Choose active or inactive.')
      if (location.active === active) fail(409, 'The location already has that status.')
      if (!active) {
        if (get('SELECT 1 FROM stock_movement WHERE location_id=? GROUP BY listing_id HAVING sum(delta)<>0', location.id)) fail(409, 'Move or count out the stock at this location first.')
        if (get('SELECT count(*) AS n FROM stock_location WHERE org_id=? AND city_id=? AND active=1', location.org_id, location.city_id).n <= 1) fail(409, 'Keep at least one active location.')
      }
      run('UPDATE stock_location SET active=? WHERE id=?', active, location.id)
      locationEvent(location.id, active ? 'reactivated' : 'deactivated', actor)
    },
    receive(actor, fields) {
      const { location, listing } = stockOf(actor, fields)
      if (!location.active) fail(409, `${location.name} is inactive. Reactivate it or receive at another location.`)
      const quantity = whole(fields.quantity, 1, 10000, 'Quantity')
      if (listing.units + quantity > 10000) fail(409, 'Available stock would exceed 10,000 units.')
      run('UPDATE listing SET units=units+? WHERE id=?', quantity, listing.id)
      move(location.id, listing.id, quantity, 'receive', { actor, note: String(fields.note ?? '').trim().slice(0, 200) })
    },
    count(actor, fields) {
      const { location, listing } = stockOf(actor, fields)
      const counted = whole(fields.counted, 0, 100000, 'Counted units')
      const delta = counted - onHand(listing.id, location.id)
      if (!delta) fail(409, 'The count matches what is on hand.')
      // An inactive location can be counted down (to empty it), never up: stock there cannot ship.
      if (delta > 0 && !location.active) fail(409, `${location.name} is inactive. Reactivate it before adding stock.`)
      // Units promised to paid orders stay promised: a count can lower what is for sale, not what is owed.
      if (listing.units + delta < 0) fail(409, `This count leaves less than the ${reserved(listing.id)} units already promised to customers. Ship, cancel or transfer first.`)
      if (listing.units + delta > 10000) fail(409, 'Available stock would exceed 10,000 units.')
      run('UPDATE listing SET units=units+? WHERE id=?', delta, listing.id)
      move(location.id, listing.id, delta, 'count', { actor, note: String(fields.note ?? '').trim().slice(0, 200) })
    },
    transfer(actor, fields) {
      const { location, listing } = stockOf(actor, fields)
      const target = locationOf(fields.to)
      if (!target || target.id === location.id || target.org_id !== location.org_id || target.city_id !== location.city_id || !target.active) {
        fail(400, 'Choose another active location of this business in this city.')
      }
      const quantity = whole(fields.quantity, 1, 100000, 'Quantity')
      if (onHand(listing.id, location.id) < quantity) fail(409, `Only ${onHand(listing.id, location.id)} on hand at ${location.name}.`)
      const reference = randomUUID()
      move(location.id, listing.id, -quantity, 'transfer_out', { reference, actor })
      move(target.id, listing.id, quantity, 'transfer_in', { reference, actor })
    },
  }

  function command(actor, { commandId, csrf, ...fields }) {
    if (!actor) fail(401, 'Sign in to continue.')
    if (!idPattern.test(commandId ?? '')) fail(400, 'Inventory command reference is invalid.')
    const hash = createHash('sha256').update(JSON.stringify(Object.entries(fields).sort())).digest('hex')
    return transaction(() => {
      const previous = get('SELECT hash, location FROM inventory_command WHERE actor_id=? AND id=?', actor, commandId)
      if (previous) {
        if (previous.hash !== hash) fail(409, 'Inventory command reference has already been used.')
        return previous.location
      }
      if (!Object.hasOwn(actions, fields.action ?? '')) fail(400, 'Unknown inventory action.')
      actions[fields.action](actor, fields)
      const location = '/inventory'
      run('INSERT INTO inventory_command VALUES (?,?,?,?)', actor, commandId, hash, location)
      return location
    })
  }

  // Distributors see their own stock; city operators see every distributor in their city (read-only).
  function view(actor) {
    const scopes = all(`SELECT DISTINCT g.org_id, g.city_id, o.name AS org, c.name AS city, g.role='seller' AS editable FROM grant_scope g
      JOIN organization o ON o.id=g.org_id JOIN city c ON c.id=g.city_id WHERE g.actor_id=? AND g.role='seller'
      UNION SELECT DISTINCT l.org_id, l.city_id, o.name, c.name, 0 FROM listing l JOIN organization o ON o.id=l.org_id JOIN city c ON c.id=l.city_id
        JOIN grant_scope g ON g.actor_id=? AND g.role='operator' AND g.city_id=l.city_id
      WHERE l.kind='product' AND NOT EXISTS (SELECT 1 FROM grant_scope s WHERE s.actor_id=? AND s.role='seller' AND s.org_id=l.org_id AND s.city_id=l.city_id)
      ORDER BY 4, 3`, actor, actor, actor)
    return { scopes: scopes.map(scope => {
      const locations = all('SELECT * FROM stock_location WHERE org_id=? AND city_id=? ORDER BY created_ms, rowid', scope.org_id, scope.city_id)
      const listings = all("SELECT id, name, units FROM listing WHERE kind='product' AND org_id=? AND city_id=? ORDER BY name", scope.org_id, scope.city_id)
        .map(listing => {
          const held = reserved(listing.id)
          const total = totalOnHand(listing.id)
          return { ...listing, reserved: held, on_hand: total, available: listing.units, difference: total - held - listing.units,
            by_location: Object.fromEntries(locations.map(location => [location.id, onHand(listing.id, location.id)])) }
        })
      const ids = locations.map(location => location.id)
      const movements = ids.length ? all(`SELECT m.*, l.name AS listing, s.name AS location FROM stock_movement m JOIN listing l ON l.id=m.listing_id
        JOIN stock_location s ON s.id=m.location_id WHERE m.location_id IN (${ids.map(() => '?').join(',')}) ORDER BY m.id DESC LIMIT 30`, ...ids) : []
      return { ...scope, editable: Boolean(scope.editable), locations, listings, movements,
        unexplained: movements.filter(item => item.reason === 'reconcile') }
    }) }
  }

  return { sync, syncOrg, syncOrder, backfill, shipFrom, recordShipment, command, view, reserved, onHand }
}
