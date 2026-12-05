/**
 * suppliers.mjs · Supplier organisations: their product masters, SKUs and which distributors may sell them.
 *
 * Why: the approved blueprint (DEC-10) splits the old "seller" into a supplier, who owns a product and its SKUs, and
 *   distributors, who stock and sell it in a city at their own price. Before 0.10.0 only the selling organisation
 *   could own a product, so two distributors could not sell the same item and a brand could not see its sales.
 * Purpose: let supplier staff create products and SKUs, authorise or revoke distributors, and see every distributor
 *   offer of their SKUs with stock and units sold.
 * Responsibilities: supplier membership checks; supplier commands (idempotent, audited in supplier_event in the same
 *   transaction); the supplier workspace read model.
 * Must never: create a listing, price or stock (a distributor does that through catalogue.offer_sku); let a person
 *   act for a supplier organisation they are not a member of; delete or rewrite supplier_event rows.
 * Dependencies: store helpers, catalogue.mjs (insertProduct, insertSku, parseOptions). Consumers: store.mjs, app.mjs.
 * Position: domain module "suppliers".
 */
import { createHash } from 'node:crypto'
import { parseOptions, optionLabel, OFFERS } from './catalogue.mjs'

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const skuCode = /^[A-Z0-9._-]{1,64}$/

export function createSuppliers({ get, all, run, transaction, fail, now, catalogue }) {
  const isMember = (actor, org) => Boolean(actor && get(`SELECT 1 FROM supplier_member m JOIN organization_capability c
    ON c.org_id=m.org_id AND c.capability='supplier' WHERE m.actor_id=? AND m.org_id=?`, actor, org ?? ''))
  const organisations = actor => all(`SELECT o.id, o.name FROM supplier_member m JOIN organization o ON o.id=m.org_id
    JOIN organization_capability c ON c.org_id=o.id AND c.capability='supplier' WHERE m.actor_id=? ORDER BY o.name`, actor ?? '')
  const event = (org, actor, action, detail) =>
    run('INSERT INTO supplier_event(org_id,actor_id,action,detail,created_ms) VALUES (?,?,?,?,?)', org, actor, action, detail, now())

  function perform(actor, { action, org, ...fields }) {
    if (!isMember(actor, org)) fail(403, 'Supplier membership required for this organisation.')
    if (action === 'supplier_create_product') {
      const id = catalogue.insertProduct(org, catalogue.requireCategory(fields.category, 'product'),
        catalogue.text(fields.name, 80), catalogue.text(fields.note, 200), (fields.brand ?? '').trim().slice(0, 60))
      event(org, actor, action, id)
      return
    }
    if (action === 'supplier_add_sku') {
      const product = get("SELECT * FROM catalogue_product WHERE id=? AND org_id=? AND status='active'", fields.product ?? '', org)
      if (!product) fail(404, 'Product not found for this supplier.')
      const code = (fields.code ?? '').trim().toUpperCase()
      if (!skuCode.test(code)) fail(400, 'SKU code: 1–64 characters of A–Z, 0–9, dot, dash or underscore.')
      const id = catalogue.insertSku(product.id, code, parseOptions(fields.options, fail))
      event(org, actor, action, JSON.stringify({ product: product.id, sku: id, code }))
      return
    }
    if (action === 'authorise_distributor' || action === 'revoke_distributor') {
      const distributor = fields.distributor ?? ''
      if (distributor === org || !get("SELECT 1 FROM organization_capability WHERE org_id=? AND capability='distributor'", distributor)) {
        fail(400, 'Choose a distributor organisation.')
      }
      const state = action === 'authorise_distributor' ? 'active' : 'revoked'
      const current = get('SELECT state FROM supplier_authorisation WHERE supplier_org=? AND distributor_org=?', org, distributor)?.state
      if (current === state || (!current && state === 'revoked')) fail(409, `This distributor is already ${state === 'active' ? 'authorised' : 'not authorised'}.`)
      run(`INSERT INTO supplier_authorisation VALUES (?,?,?,?,?) ON CONFLICT(supplier_org,distributor_org)
        DO UPDATE SET state=excluded.state, changed_by=excluded.changed_by, changed_ms=excluded.changed_ms`, org, distributor, state, actor, now())
      event(org, actor, action, distributor)
      return
    }
    fail(400, 'Unknown supplier action.')
  }

  function command(actor, { commandId, csrf, ...fields }) {
    if (!idPattern.test(commandId ?? '')) fail(400, 'Supplier command reference is invalid.')
    const hash = createHash('sha256').update(JSON.stringify(Object.entries(fields).sort())).digest('hex')
    return transaction(() => {
      const previous = get('SELECT hash,location FROM supplier_command WHERE actor_id=? AND id=?', actor, commandId)
      if (previous) {
        if (previous.hash !== hash) fail(409, 'Supplier command reference has already been used.')
        return previous.location
      }
      perform(actor, fields)
      const location = '/supplier'
      run('INSERT INTO supplier_command VALUES (?,?,?,?)', actor, commandId, hash, location)
      return location
    })
  }

  // Everything a supplier member sees: products, SKUs, each distributor offer with stock and units sold.
  function workspace(actor) {
    const orgs = organisations(actor)
    if (!orgs.length) fail(403, 'Supplier membership required.')
    return {
      categories: catalogue.categories('product'),
      distributors: all(`SELECT o.id, o.name FROM organization o JOIN organization_capability c ON c.org_id=o.id
        AND c.capability='distributor' ORDER BY o.name`),
      organisations: orgs.map(org => ({
        ...org,
        authorisations: all(`SELECT a.distributor_org AS id, o.name, a.state, a.changed_by, a.changed_ms FROM supplier_authorisation a
          JOIN organization o ON o.id=a.distributor_org WHERE a.supplier_org=? ORDER BY o.name`, org.id),
        products: all(`SELECT p.*, c.name AS category FROM catalogue_product p JOIN category c ON c.id=p.category_id
          WHERE p.org_id=? AND p.status='active' ORDER BY p.name`, org.id).map(product => ({
          ...product,
          skus: all('SELECT id, code, options FROM sku WHERE product_id=? ORDER BY code', product.id).map(sku => ({
            ...sku, label: optionLabel(sku.options) || sku.code,
            offers: all(`SELECT l.id AS listing_id, l.city_id, l.org_id, d.name AS distributor, l.price, l.units, l.published,
              c.currency, coalesce((SELECT sum(pl.quantity) FROM product_line pl JOIN product_order po ON po.id=pl.order_id
                WHERE pl.listing_id=l.id AND po.state IN ('paid','delivered')), 0) AS sold
              FROM ${OFFERS} o JOIN listing l ON l.id=o.listing_id JOIN organization d ON d.id=l.org_id JOIN city c ON c.id=l.city_id
              WHERE o.sku_id=? ORDER BY l.city_id, d.name`, sku.id),
          })),
        })),
        history: all('SELECT action, actor_id, detail, created_ms FROM supplier_event WHERE org_id=? ORDER BY id DESC LIMIT 20', org.id),
      })),
    }
  }

  return { isMember, organisations, command, workspace }
}
