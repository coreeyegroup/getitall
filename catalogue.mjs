/**
 * catalogue.mjs · Categories, product masters, SKUs (variants) and their city offers.
 *
 * Why: up to 0.8.0 a product was a single listing row: no category, no variants, no SKU code (gap G-01). A seller
 *   selling a lamp in two colours had to publish two unrelated products, and customers could not browse by category.
 * Purpose: give every sellable item a place in a category tree and a SKU under a product master, while the existing
 *   listing row keeps price, stock and visibility so carts, holds and older releases work unchanged (DEC-4, DEC-7).
 * Responsibilities: category tree reads; resolve a listing's category; seller commands create_product and
 *   add_variant; link listings created by list_product or by an older release (backfill).
 * Must never: open its own transaction for commands (product-pilot.mjs wraps them with idempotency); let a seller
 *   act outside an approved city and organization scope; change a listing's price or stock (product-pilot owns that).
 * Dependencies: store-provided get/all/run/has/fail/now. Consumers: store.mjs, product-pilot.mjs, commission.mjs, app.mjs.
 * Position: domain module "catalogue".
 */
import { randomUUID } from 'node:crypto'

const optionText = /^[\p{L}\p{N} ._/&+-]{1,40}$/u
const skuCode = /^[A-Z0-9._-]{1,64}$/

// "Colour=Black; Size=M" -> canonical JSON with sorted keys. Up to three options per SKU.
export function parseOptions(text, fail) {
  const source = (text ?? '').trim()
  if (!source) return '{}'
  const pairs = source.split(';').map(part => part.trim()).filter(Boolean)
  if (pairs.length > 3) fail(400, 'Use at most three options, for example Colour=Black; Size=M.')
  const options = {}
  for (const pair of pairs) {
    const [name, value, ...rest] = pair.split('=').map(part => part.trim())
    if (rest.length || !optionText.test(name ?? '') || !optionText.test(value ?? '') || Object.hasOwn(options, name)) {
      fail(400, 'Write options as Name=Value pairs separated by semicolons.')
    }
    options[name] = value
  }
  return JSON.stringify(Object.fromEntries(Object.entries(options).sort(([a], [b]) => a.localeCompare(b))))
}

export const optionLabel = json => Object.values(JSON.parse(json || '{}')).join(' / ')

export function createCatalogue({ get, all, run, has, fail, now }) {
  const text = (value, max) => {
    const result = value?.trim()
    if (!result || result.length > max) fail(400, `Enter text of 1–${max} characters.`)
    return result
  }
  const integer = (value, min, max) => {
    const result = Number(value)
    if (!/^\d+$/.test(value ?? '') || !Number.isSafeInteger(result) || result < min || result > max) {
      fail(400, `Enter a whole number from ${min} to ${max}.`)
    }
    return result
  }

  const category = id => get('SELECT * FROM category WHERE id=?', id ?? '')
  function categories(kind) {
    const rows = all('SELECT * FROM category WHERE kind=? AND active=1 ORDER BY position, name', kind)
    const byParent = Map.groupBy(rows, row => row.parent_id ?? '')
    const ordered = []
    const walk = (parent, depth, path) => {
      for (const row of byParent.get(parent) ?? []) {
        ordered.push({ id: row.id, name: row.name, parent_id: row.parent_id, depth, path: [...path, row.name].join(' › ') })
        walk(row.id, depth + 1, [...path, row.name])
      }
    }
    walk('', 0, [])
    return ordered
  }
  // The category and its ancestors, nearest first.
  function lineage(id) {
    const chain = []
    for (let current = category(id); current && chain.length < 10; current = category(current.parent_id)) chain.push(current.id)
    return chain
  }
  const descendants = id => all(`WITH RECURSIVE tree(id) AS (SELECT id FROM category WHERE id=?
    UNION SELECT c.id FROM category c JOIN tree t ON c.parent_id=t.id) SELECT id FROM tree`, id).map(row => row.id)

  function categoryOfListing(listingId) {
    return get(`SELECT coalesce(
      (SELECT p.category_id FROM sku_offer o JOIN sku k ON k.id=o.sku_id JOIN catalogue_product p ON p.id=k.product_id WHERE o.listing_id=?1),
      (SELECT c.category_id FROM service_slot s JOIN service_category c ON c.subject='package' AND c.subject_id=s.package_id WHERE s.listing_id=?1),
      (SELECT c.category_id FROM service_category c WHERE c.subject='listing' AND c.subject_id=?1)) AS id`, listingId)?.id ?? null
  }

  function requireCategory(id, kind) {
    const found = category(id)
    if (!found || found.kind !== kind || !found.active) fail(400, `Choose an active ${kind} category.`)
    return found.id
  }

  function sellerScope(actor, city, org) {
    if (!has(actor, 'seller', city ?? '', org ?? '')) fail(403, 'Seller scope required.')
    if (get('SELECT state FROM seller_review WHERE city_id=? AND org_id=?', city, org)?.state !== 'approved') {
      fail(403, 'Seller review must be approved before managing listings.')
    }
  }

  function insertProduct(org, categoryId, name, description, brand = '') {
    const id = randomUUID()
    run("INSERT INTO catalogue_product VALUES (?,?,?,?,?,?,'active',?)", id, org, categoryId, name, description, brand, now())
    return id
  }
  function insertSku(productId, code, options) {
    if (get('SELECT 1 FROM sku WHERE product_id=? AND (code=? OR options=?)', productId, code, options)) {
      fail(409, 'This product already has a SKU with that code or those options.')
    }
    const id = randomUUID()
    run('INSERT INTO sku VALUES (?,?,?,?)', id, productId, code, options)
    return id
  }
  const offer = (listingId, skuId, city) => run('INSERT INTO sku_offer VALUES (?,?,?)', listingId, skuId, city)

  // list_product (one listing, no variants) becomes a product with one default SKU.
  function attachSingleListing(listingId, categoryId) {
    const listing = get("SELECT * FROM listing WHERE id=? AND kind='product'", listingId)
    if (!listing || get('SELECT 1 FROM sku_offer WHERE listing_id=?', listingId)) return
    const product = insertProduct(listing.org_id, categoryId, listing.name, listing.description)
    const code = listingId.toUpperCase().replace(/[^A-Z0-9._-]/g, '-').slice(0, 64)
    offer(listingId, insertSku(product, code, '{}'), listing.city_id)
  }

  const seededProducts = { lamp: 'lighting', 'mysuru-lamp': 'lighting', tools: 'hand-tools' }
  const seededServices = { cleaning: 'cleaning', setup: 'appliances', 'pilot-cleaning': 'cleaning' }
  function backfill() {
    let linked = 0
    for (const row of all("SELECT id FROM listing l WHERE kind='product' AND NOT EXISTS (SELECT 1 FROM sku_offer o WHERE o.listing_id=l.id)")) {
      attachSingleListing(row.id, seededProducts[row.id] ?? 'general-products')
      linked += 1
    }
    for (const row of all("SELECT id FROM service_package p WHERE NOT EXISTS (SELECT 1 FROM service_category c WHERE c.subject='package' AND c.subject_id=p.id)")) {
      run("INSERT INTO service_category VALUES ('package',?,?)", row.id, seededServices[row.id] ?? 'general-services')
      linked += 1
    }
    for (const row of all(`SELECT id FROM listing l WHERE kind='service' AND NOT EXISTS (SELECT 1 FROM service_slot s WHERE s.listing_id=l.id)
      AND NOT EXISTS (SELECT 1 FROM service_category c WHERE c.subject='listing' AND c.subject_id=l.id)`)) {
      run("INSERT INTO service_category VALUES ('listing',?,?)", row.id, seededServices[row.id] ?? 'general-services')
      linked += 1
    }
    return linked
  }

  // Seller commands, run inside product-pilot's idempotent command transaction.
  function command(actor, action, fields) {
    const { city, org } = fields
    sellerScope(actor, city, org)
    if (action === 'create_product') {
      const id = insertProduct(org, requireCategory(fields.category, 'product'), text(fields.name, 80), text(fields.note, 200),
        (fields.brand ?? '').trim().slice(0, 60))
      run('INSERT INTO product_event(order_id,city_id,actor_id,action,detail) VALUES (NULL,?,?,?,?)', city, actor, 'catalogue_product_created', id)
      return id
    }
    // add_variant: a new SKU of an existing product, offered in this city with its own price and stock.
    const product = get("SELECT * FROM catalogue_product WHERE id=? AND org_id=? AND status='active'", fields.product ?? '', org)
    if (!product) fail(404, 'Product not found in your seller scope.')
    const code = (fields.code ?? '').trim().toUpperCase()
    if (!skuCode.test(code)) fail(400, 'SKU code: 1–64 characters of A–Z, 0–9, dot, dash or underscore.')
    const options = parseOptions(fields.options, fail)
    const label = optionLabel(options)
    const listingId = randomUUID()
    run("INSERT INTO listing VALUES (?,'product',?,?,?,?,?,?,1,NULL,NULL)", listingId, city, org,
      (label ? `${product.name} · ${label}` : product.name).slice(0, 120), product.description,
      integer(fields.price, 1, 100000000), integer(fields.units, 0, 10000))
    offer(listingId, insertSku(product.id, code, options), city)
    run('INSERT INTO product_event(order_id,city_id,actor_id,action,detail) VALUES (NULL,?,?,?,?)', city, actor, 'sku_published',
      JSON.stringify({ product: product.id, listing: listingId, code }))
    return listingId
  }

  // Products of a seller scope with their SKUs, for the seller workspace.
  const sellerProducts = actor => all(`SELECT p.*, c.name AS category FROM catalogue_product p JOIN category c ON c.id=p.category_id
    WHERE p.status='active' AND EXISTS (SELECT 1 FROM grant_scope g WHERE g.actor_id=? AND g.role='seller' AND g.org_id=p.org_id)
    ORDER BY p.name`, actor).map(product => ({
    ...product,
    skus: all(`SELECT k.id, k.code, k.options, o.listing_id, o.city_id, l.price, l.units, l.published, c.currency FROM sku k
      JOIN sku_offer o ON o.sku_id=k.id JOIN listing l ON l.id=o.listing_id JOIN city c ON c.id=o.city_id
      WHERE k.product_id=? AND EXISTS (SELECT 1 FROM grant_scope g WHERE g.actor_id=? AND g.role='seller'
        AND g.city_id=o.city_id AND g.org_id=?) ORDER BY k.code, o.city_id`, product.id, actor, product.org_id),
  }))

  // Sibling SKUs of a listing in the same city, for a variant picker.
  const variants = listingId => all(`SELECT o2.listing_id, k2.code, k2.options, l.price, l.units, l.published
    FROM sku_offer o JOIN sku k ON k.id=o.sku_id JOIN sku k2 ON k2.product_id=k.product_id
    JOIN sku_offer o2 ON o2.sku_id=k2.id AND o2.city_id=o.city_id JOIN listing l ON l.id=o2.listing_id
    WHERE o.listing_id=? ORDER BY k2.code`, listingId).map(row => ({ ...row, label: optionLabel(row.options) || row.code }))

  return { categories, category, lineage, descendants, categoryOfListing, attachSingleListing, backfill, command, sellerProducts, variants, requireCategory }
}
