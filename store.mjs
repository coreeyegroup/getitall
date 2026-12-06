/**
 * store.mjs · Database opening, migrations and wiring of every domain module.
 *
 * Purpose: Open SQLite with WAL and foreign keys, run 001–006, then the migrate.mjs ledger and backfills in one transaction, own the legacy sale workflow, and hand shared helpers (get/all/run/transaction/has/fail/now) to modules.
 * Must never: change PRAGMA user_version from 1 (DEC-4), or let a module write tables it does not own.
 * Also: catalogue search (DEC-13) and the cross-distributor offer list for a listing page.
 * Also: where partner documents are stored (next to the database file, DEC-17).
 * Dependencies: migrate.mjs and all domain modules. Consumers: app.mjs, tests.
 */
import { DatabaseSync } from 'node:sqlite'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createProductPilot } from './product-pilot.mjs'
import { createServicePilot } from './service-pilot.mjs'
import { createRollout } from './rollout.mjs'
import { createDashboards } from './dashboard-data.mjs'
import { createAccounts } from './accounts.mjs'
import { applyMigrations } from './migrate.mjs'
import { createCatalogue } from './catalogue.mjs'
import { createCommission, feeFor } from './commission.mjs'
import { createPayments } from './payments.mjs'
import { createSuppliers } from './suppliers.mjs'
import { createSettings } from './settings.mjs'
import { createFulfilment } from './fulfilment.mjs'
import { createAvailability } from './availability.mjs'
import { createPartners } from './partners.mjs'
import { createTaxes } from './taxes.mjs'
import { createInventory } from './inventory.mjs'
import { createGateways } from './gateways.mjs'

const dbMigration = readFileSync(new URL('./db/001-foundation.sql', import.meta.url), 'utf8')
const productMigration = readFileSync(new URL('./db/002-product-pilot.sql', import.meta.url), 'utf8')
const serviceMigration = readFileSync(new URL('./db/003-service-pilot.sql', import.meta.url), 'utf8')
const rolloutMigration = readFileSync(new URL('./db/004-city-rollout.sql', import.meta.url), 'utf8')
const accountsMigration = readFileSync(new URL('./db/005-named-access.sql', import.meta.url), 'utf8')
const adminAccessMigration = readFileSync(new URL('./db/006-admin-access.sql', import.meta.url), 'utf8')
const randomToken = () => randomBytes(32).toString('hex')

export class DomainError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}
const fail = (status, message) => { throw new DomainError(status, message) }
// Up to six search words of up to 40 characters each, lower-cased.
export const searchTerms = query => String(query ?? '').toLocaleLowerCase('en-IN').split(/\s+/)
  .filter(Boolean).slice(0, 6).map(term => term.slice(0, 40))

// Partner documents live next to the database (DEC-17); an in-memory database gets a private temporary folder.
export function createStore(path, sessionKey, now = Date.now, minPasswordLength = 6, documentDir = undefined) {
  const hash = value => createHmac('sha256', sessionKey).update(value).digest('hex')
  const db = new DatabaseSync(path)
  const { get, all, run } = {
    get: (sql, ...args) => db.prepare(sql).get(...args),
    all: (sql, ...args) => db.prepare(sql).all(...args),
    run: (sql, ...args) => db.prepare(sql).run(...args),
  }
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;')

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = action()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  transaction(() => {
    const version = get('PRAGMA user_version').user_version
    if (version === 1) return
    if (version !== 0) throw new Error('Unsupported marketplace schema')
    db.exec(dbMigration)
    db.exec(`
      INSERT INTO city VALUES
        ('bengaluru','Bengaluru','Indiranagar','IN','INR','en-IN','Asia/Kolkata',1),
        ('mysuru','Mysuru','Vijayanagar','IN','INR','en-IN','Asia/Kolkata',0);
      INSERT INTO organization VALUES
        ('supply','Cedar Supply',1), ('field','Fieldworks Home Services',1), ('west','West Market Supply',1);
      INSERT INTO actor VALUES
        ('customer','Asha · Customer'), ('customer-two','Dev · Customer'),
        ('seller','Meera · Seller'), ('seller-two','Ravi · Seller'),
        ('provider','Neha · Service professional'), ('operator','Ishan · Operations'),
        ('finance','Kiran · Finance'), ('operator-two','Riya · Mysuru Operations');
      INSERT INTO grant_scope VALUES
        ('customer','customer','bengaluru',''), ('customer','customer','mysuru',''),
        ('customer-two','customer','bengaluru',''), ('seller','seller','bengaluru','supply'),
        ('seller-two','seller','bengaluru','west'), ('seller-two','seller','mysuru','west'),
        ('provider','provider','bengaluru','field'), ('operator','operator','bengaluru',''),
        ('finance','finance','bengaluru',''), ('operator-two','operator','mysuru','');
      INSERT INTO listing VALUES
        ('lamp','product','bengaluru','supply','Desk lamp','Adjustable lamp for a home workspace.',149900,1,1,NULL,NULL),
        ('tools','product','bengaluru','supply','Tool kit','Compact household hand tool kit.',89900,2,1,NULL,NULL),
        ('cleaning','service','bengaluru','field','Home cleaning','One-hour home cleaning appointment.',119900,1,1,
          strftime('%Y-%m-%dT04:30:00.000Z','now','+2 days'),strftime('%Y-%m-%dT05:30:00.000Z','now','+2 days')),
        ('setup','service','bengaluru','field','Appliance setup','Installation for one compact appliance.',79900,1,1,
          strftime('%Y-%m-%dT07:30:00.000Z','now','+2 days'),strftime('%Y-%m-%dT08:30:00.000Z','now','+2 days')),
        ('mysuru-lamp','product','mysuru','west','Desk lamp','Adjustable lamp for Mysuru delivery.',139900,2,1,NULL,NULL);
      PRAGMA user_version=1;
    `)
  })

  transaction(() => {
    // Keep the foundation schema version readable by the previous release.
    if (!get("SELECT 1 FROM sqlite_schema WHERE name='product_journal'")) db.exec(productMigration)
    if (!get("SELECT 1 FROM sqlite_schema WHERE name='service_journal'")) db.exec(serviceMigration)
    if (!get("SELECT 1 FROM sqlite_schema WHERE name='city_rollout_sample'")) db.exec(rolloutMigration)
    if (!get("SELECT 1 FROM sqlite_schema WHERE name='identity_event'")) db.exec(accountsMigration)
    if (!get("SELECT 1 FROM sqlite_schema WHERE name='named_access_binding'")) db.exec(adminAccessMigration)
  })

  // 0.9.0 onward: numbered migrations through the ledger, then link rows that predate them (or that an older
  // release wrote after a rollback) to the catalogue and payment records. All in one transaction.
  const catalogue = createCatalogue({ get, all, run, has, fail, now })
  const commission = createCommission({ get, all, run, transaction, has, fail, now, catalogue })
  const payments = createPayments({ get, all, run, fail, now })
  const fulfilment = createFulfilment({ get, all, run, fail, now, has })
  const availability = createAvailability({ get, all, run, fail, now })
  const taxes = createTaxes({ get, all, run, fail, now, catalogue })
  const inventory = createInventory({ get, all, run, transaction, fail, now, has })
  const gateways = createGateways({ get, all, run, transaction, fail, now, has, catalogue, payments, secretKey: sessionKey,
    isAdmin: actor => Boolean(actor && get('SELECT 1 FROM platform_admin WHERE actor_id=?', actor)) })
  const partners = createPartners({ get, all, run, transaction, fail, now,
    documentDir: documentDir ?? (path === ':memory:' ? mkdtempSync(join(tmpdir(), 'getitall-documents-')) : join(dirname(path), 'documents')) })
  transaction(() => {
    applyMigrations({ db, get, all, run }, now)
    catalogue.backfill()
    payments.backfill()
    payments.reconcile()
    fulfilment.backfill()
    taxes.backfill()
    inventory.backfill()
    gateways.backfill()
  })

  function audit(actor, city, id, action, detail) {
    run('INSERT INTO audit(sale_id,city_id,actor_id,action,detail) VALUES (?,?,?,?,?)', id, city, actor, action, detail)
  }

  function post(id, action, debit, credit, minor, line = 1) {
    if (minor) run('INSERT INTO journal VALUES (?,?,?,?,?,?)', id, action, debit, credit, minor, line)
  }

  function has(actor, role, city, org = '') {
    return Boolean(actor && get('SELECT 1 FROM grant_scope WHERE actor_id=? AND role=? AND city_id=? AND org_id=?', actor, role, city, org))
  }

  function mayRead(actor, sale) {
    const { city_id: city, org_id: org } = sale
    return (actor === sale.customer_id && has(actor, 'customer', city)) ||
      has(actor, 'operator', city) || has(actor, 'finance', city) ||
      (sale.kind === 'product' && has(actor, 'seller', city, org)) ||
      (sale.kind === 'service' && actor === sale.assignee && has(actor, 'provider', city, org))
  }

  function can(actor, sale, role) {
    const { city_id: city, org_id: org } = sale
    if (role === 'seller') return has(actor, role, city, org)
    if (role === 'provider') return actor === sale.assignee && has(actor, role, city, org)
    if (role === 'customer' && actor !== sale.customer_id) return false
    return has(actor, role, city)
  }

  const steps = {
    pack: ['paid', 'packed', 'seller', 'product'],
    ship: ['packed', 'shipped', 'seller', 'product'],
    deliver: ['shipped', 'completed', 'seller', 'product'],
    assign: ['paid', 'assigned', 'operator', 'service'],
    accept: ['assigned', 'accepted', 'provider', 'service'],
    decline: ['assigned', 'paid', 'provider', 'service'],
    arrive: ['accepted', 'arrived', 'provider', 'service'],
    complete: ['arrived', 'completed', 'provider', 'service'],
    cancel: ['paid', 'refunded', 'customer'],
    request_refund: ['completed', 'refund_requested', 'customer'],
    approve_refund: ['refund_requested', 'refunded', 'finance'],
    payout: ['completed', 'paid_out', 'finance'],
    reconcile: ['paid_out', 'reconciled', 'finance'],
  }

  function actions(actor, sale) {
    return Object.entries(steps)
      .filter(([, [from, , role, kind]]) => sale.state === from && (!kind || sale.kind === kind) && can(actor, sale, role))
      .map(([action]) => action)
  }

  const rollout = createRollout({ get, all, run, transaction, has, fail, now })
  const listingSelect = `SELECT l.*, c.currency, c.timezone, c.zone, o.name AS partner,
    CASE WHEN l.kind='service' AND NOT EXISTS (SELECT 1 FROM service_slot WHERE listing_id=l.id) AND EXISTS (
      SELECT 1 FROM sale s WHERE s.city_id=l.city_id AND s.org_id=l.org_id AND s.kind='service'
        AND s.listing_id<>l.id AND s.slot_start<l.slot_end AND s.slot_end>l.slot_start
        AND (s.state<>'refunded' OR s.completion_note IS NOT NULL)
    ) THEN 0 ELSE l.units END AS available
    FROM listing l JOIN city c ON c.id=l.city_id JOIN organization o ON o.id=l.org_id
    WHERE c.enabled=1 AND o.approved=1 AND (l.published=1 OR EXISTS (
      SELECT 1 FROM service_slot s JOIN service_provider_review r
        ON r.actor_id=s.provider_id AND r.city_id=l.city_id AND r.org_id=l.org_id
      WHERE s.listing_id=l.id AND s.active=1 AND r.state='approved'
    ))
      AND NOT EXISTS (SELECT 1 FROM city_rollout r WHERE r.city_id=l.city_id
      AND ((l.kind='product' AND r.products=0) OR (l.kind='service' AND r.services=0)))
    AND (l.slot_start IS NULL OR l.slot_start > ?)`

  const dashboard = createDashboards({ get, all, rollout, fail })
  const service = createServicePilot({ get, all, run, transaction, has, fail, now, intake: rollout.gate, catalogue, commission, payments, availability, fulfilment, partners, taxes, gateways })
  const product = createProductPilot({ get, all, run, transaction, has, fail, now, intake: rollout.gate, catalogue, commission, payments, fulfilment, partners, taxes, inventory, gateways })
  gateways.register('product_order', { capture: product.providerCapture, fail: product.providerFailure })
  gateways.register('service_booking', { capture: service.providerCapture })
  const suppliers = createSuppliers({ get, all, run, transaction, fail, now, catalogue })
  const settings = createSettings({ get, all, run, transaction, fail, now, catalogue, fulfilment, taxes })
  return {
    db,
    rollout,
    accounts: createAccounts({ get,all,run,transaction,key:sessionKey,fail,now,minPasswordLength,adminEligible:actor => dashboard.choices(actor).includes('admin') }),
    dashboard,
    product,
    service,
    fulfilment,
    partners,
    taxes,
    inventory,
    gateways,
    actors: () => all('SELECT * FROM actor ORDER BY id'),
    organizations: () => all('SELECT id,name FROM organization ORDER BY name'),
    cities: () => all('SELECT * FROM city ORDER BY id'),
    cityScope: actor => all(`SELECT c.* FROM city c JOIN grant_scope g ON g.city_id=c.id
      WHERE g.actor_id=? AND g.role='operator' ORDER BY c.id`, actor),
    cityHistory(actor) {
      return all(`SELECT c.name AS city, a.action, a.recorded_at FROM audit a JOIN city c ON c.id=a.city_id
        JOIN grant_scope g ON g.city_id=a.city_id AND g.actor_id=? AND g.role='operator'
        WHERE a.sale_id IS NULL ORDER BY a.id DESC LIMIT 20`, actor)
    },
    // Search (DEC-13): every word must appear in the name, description, brand or category path, ignoring case.
    // A city catalogue is small in the pilot, so matching runs over the already-scoped rows; FTS5 replaces this later.
    catalog(city, kind, categoryId = '', query = '') {
      const scope = categoryId ? new Set(catalogue.descendants(categoryId)) : null
      const terms = searchTerms(query)
      return all(listingSelect + ' AND l.city_id=? AND l.kind=? ORDER BY l.name', new Date().toISOString(), city, kind)
        .map(row => ({ ...row, category_id: catalogue.categoryOfListing(row.id) }))
        .filter(row => !scope || scope.has(row.category_id))
        .filter(row => {
          if (!terms.length) return true
          const haystack = [row.name, row.description, catalogue.searchText(row.id)].join(' ').toLocaleLowerCase('en-IN')
          return terms.every(term => haystack.includes(term))
        })
    },
    listing(id) {
      const row = get(listingSelect + ' AND l.id=?', new Date().toISOString(), id)
      return row && { ...row, category_id: catalogue.categoryOfListing(row.id) }
    },
    // Bookable service packages with open times, filtered like catalog() (DEC-13, DEC-15).
    servicePackages(city, categoryId = '', query = '') {
      const scope = categoryId ? new Set(catalogue.descendants(categoryId)) : null
      const terms = searchTerms(query)
      return service.packages(city).filter(pkg => !scope || scope.has(pkg.category_id)).filter(pkg => {
        const haystack = [pkg.name, pkg.description, catalogue.categoryWords(pkg.category_id)].join(' ').toLocaleLowerCase('en-IN')
        return terms.every(term => haystack.includes(term))
      })
    },
    // The same SKU from other distributors in this city that a customer can see now, cheapest first.
    alsoSoldBy(id) {
      const at = new Date().toISOString()
      return catalogue.otherOffers(id).map(other => get(listingSelect + ' AND l.id=?', at, other))
        .filter(row => row && row.published).sort((a, b) => a.price - b.price || a.partner.localeCompare(b.partner))
    },
    suppliers,
    settings,
    catalogue,
    commission,
    payments,
    signIn(actor, channel = 'web') {
      if (!get('SELECT 1 FROM actor WHERE id=?', actor)) fail(401, 'Sandbox sign-in failed.')
      const token = randomToken()
      transaction(() => {
        run('DELETE FROM session WHERE expires <= ?', Date.now())
        run('INSERT INTO session VALUES (?,?,?,?)', hash(channel === 'mobile' ? 'mobile:' + token : token), actor, randomToken(), Date.now() + 8 * 3600000)
      })
      return token
    },
    session(token, channel = 'web') {
      return get(`SELECT s.actor_id,s.csrf,a.name FROM session s JOIN actor a ON a.id=s.actor_id
        WHERE digest=? AND expires>? AND (SELECT mode FROM identity_mode WHERE id=1)='demo'`, hash(channel === 'mobile' ? 'mobile:' + token : token), Date.now())
    },
    signOut: (token, channel = 'web') =>
      run('DELETE FROM session WHERE digest=?', hash(channel === 'mobile' ? 'mobile:' + token : token)),
    mobileActivity(actor) {
      return all(`SELECT p.id,'product' AS kind,p.state,p.amount,p.currency,p.zone,
        (SELECT name FROM product_line l WHERE l.order_id=p.id ORDER BY l.rowid LIMIT 1) AS title
        FROM product_order p WHERE p.customer_id=? AND EXISTS (
          SELECT 1 FROM grant_scope g WHERE g.actor_id=p.customer_id AND g.city_id=p.city_id AND g.role='customer')
        UNION ALL
        SELECT b.id,'service',b.state,b.amount,b.currency,b.zone,l.name FROM service_booking b
          JOIN listing l ON l.id=b.slot_id WHERE b.customer_id=? AND EXISTS (
            SELECT 1 FROM grant_scope g WHERE g.actor_id=b.customer_id AND g.city_id=b.city_id AND g.role='customer')
        UNION ALL
        SELECT s.id,'legacy',s.state,s.amount,s.currency,s.zone,s.description FROM sale s
          WHERE s.customer_id=? AND EXISTS (
            SELECT 1 FROM grant_scope g WHERE g.actor_id=s.customer_id AND g.city_id=s.city_id AND g.role='customer')
        ORDER BY kind,title,id LIMIT 100`, actor, actor, actor)
    },
    setCity(actor, id, enabled) {
      if (enabled !== '0' && enabled !== '1') fail(400, 'Choose a city status.')
      return transaction(() => {
        if (!has(actor, 'operator', id)) fail(403, 'City operations access required.')
        if (rollout.settings(id)) fail(409, 'Use the Main Admin dashboard to manage this city rollout.')
        run('UPDATE city SET enabled=? WHERE id=?', Number(enabled), id)
        audit(actor, id, null, enabled === '1' ? 'city_enabled' : 'city_paused', 'Sandbox intake changed')
      })
    },
    eligibleProviders: sale => all(`SELECT a.id,a.name FROM actor a JOIN grant_scope g ON g.actor_id=a.id
      WHERE g.role='provider' AND g.city_id=? AND g.org_id=? ORDER BY a.name`, sale.city_id, sale.org_id),
    roles: actor => all('SELECT DISTINCT role FROM grant_scope WHERE actor_id=? ORDER BY role', actor).map(item => item.role),
    transactions(actor, customerOnly) {
      return all(`SELECT DISTINCT s.* FROM sale s JOIN grant_scope g ON g.city_id=s.city_id AND g.actor_id=?
        WHERE ((g.role='customer' AND s.customer_id=?) OR g.role IN ('operator','finance')
          OR (g.role='seller' AND s.kind='product' AND g.org_id=s.org_id)
          OR (g.role='provider' AND s.kind='service' AND g.org_id=s.org_id AND s.assignee=?))
          AND (?=0 OR (g.role='customer' AND s.customer_id=?))
        ORDER BY s.rowid DESC LIMIT 100`, actor, actor, actor, Number(customerOnly), actor)
    },
    details(actor, id) {
      const sale = get('SELECT * FROM sale WHERE id=?', id)
      if (!sale || !mayRead(actor, sale)) fail(404, 'Transaction not found.')
      const visible = { ...sale }
      delete visible.request_key
      const timeline = all('SELECT action,recorded_at FROM audit WHERE sale_id=? ORDER BY id', id)
      const financial = has(actor, 'finance', sale.city_id)
      return {
        sale: visible, timeline, actions: actions(actor, sale),
        journal: financial ? all('SELECT action,debit,credit,minor FROM journal WHERE sale_id=? ORDER BY rowid', id) : [],
        report: financial ? get('SELECT provider_ref,amount FROM sandbox_report WHERE sale_id=?', id) : null,
        payments: payments.list('sale', id),
      }
    },
    checkout(actor, { listing, expectedPrice, key, zone }) {
      if (!/^[a-z0-9-]{1,50}$/.test(listing) || !/^[0-9a-f-]{36}$/.test(key) ||
          !/^[1-9][0-9]{0,8}$/.test(expectedPrice)) fail(400, 'Invalid checkout request.')
      return transaction(() => {
        const existing = get('SELECT * FROM sale WHERE customer_id=? AND request_key=?', actor, key)
        if (existing) {
          if (!has(actor, 'customer', existing.city_id)) fail(403, 'Customer access required for this city.')
          if (existing.listing_id !== listing || existing.amount !== Number(expectedPrice) || existing.zone !== zone) {
            fail(409, 'This checkout reference is already in use.')
          }
          return existing.id
        }
        const offer = get(listingSelect + ' AND l.id=?', new Date().toISOString(), listing)
        if (!offer) fail(409, 'This listing is currently unavailable.')
        if (get('SELECT 1 FROM service_slot WHERE listing_id=?', listing)) fail(409, 'Use service pilot booking for this appointment.')
        if (!has(actor, 'customer', offer.city_id)) fail(403, 'Customer access required for this city.')
        rollout.gate(actor, offer.city_id, offer.kind)
        if (offer.kind === 'service' && get(`SELECT 1 FROM service_booking b JOIN service_slot s ON s.listing_id=b.slot_id
          WHERE b.customer_id=? AND b.state IN ('held','pending_assignment','assigned','accepted','arrived')
            AND s.start_ms < unixepoch(?)*1000 AND s.end_ms > unixepoch(?)*1000`, actor, offer.slot_end, offer.slot_start)) {
          fail(409, 'You already have an overlapping appointment.')
        }
        if (offer.zone !== zone) fail(409, 'This listing does not cover your selected zone.')
        if (offer.price !== Number(expectedPrice)) fail(409, 'Price changed. Open the listing and review the new price.')
        if (!offer.available || !run('UPDATE listing SET units=units-1 WHERE id=? AND units>0', listing).changes) {
          fail(409, offer.kind === 'product' ? 'Stock is sold out.' : 'The appointment is full.')
        }
        const id = randomUUID()
        const rate = commission.forListing(offer)
        run(`INSERT INTO sale(id,customer_id,listing_id,city_id,org_id,kind,description,zone,currency,
          slot_start,slot_end,amount,fee,request_key,state) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'paid')`,
        id, actor, listing, offer.city_id, offer.org_id, offer.kind, offer.name, offer.zone, offer.currency,
        offer.slot_start, offer.slot_end, offer.price, feeFor(offer.price, 1, rate.rate_bps), key)
        commission.snapshot('sale', id, rate)
        payments.open({ kind: 'sale', id, city: offer.city_id, amount: offer.price, currency: offer.currency, actor })
        payments.transition('sale', id, 'captured', { actor })
        post(id, 'capture', 'sandbox_clearing', 'customer_funds', offer.price)
        audit(actor, offer.city_id, id, 'paid', 'Simulated capture and allocation committed together')
        return id
      })
    },
    transition(actor, id, action, { note = '', assignee = '' } = {}) {
      return transaction(() => {
        const sale = get('SELECT * FROM sale WHERE id=?', id)
        if (!sale || !mayRead(actor, sale)) fail(404, 'Transaction not found.')
        if (!Object.hasOwn(steps, action)) fail(400, 'Unknown action.')
        const [from, to, role, kind] = steps[action]
        if (!can(actor, sale, role)) fail(403, 'This action requires a different role.')
        if (sale.state !== from || (kind && sale.kind !== kind)) fail(409, 'This action is unavailable at the current state.')
        if (action === 'assign') {
          if (!has(assignee, 'provider', sale.city_id, sale.org_id)) fail(400, 'Select an eligible service professional.')
          const overlapping = get(`SELECT 1 FROM sale
            WHERE assignee=? AND id<>? AND state IN ('assigned','accepted','arrived')
              AND slot_start<? AND slot_end>?`, assignee, id, sale.slot_end, sale.slot_start)
          const pilot = get(`SELECT 1 FROM service_booking b JOIN service_slot s ON s.listing_id=b.slot_id
            WHERE s.provider_id=? AND b.state IN ('held','pending_assignment','assigned','accepted','arrived')
              AND s.start_ms < unixepoch(?)*1000 AND s.end_ms > unixepoch(?)*1000`,
          assignee, sale.slot_end, sale.slot_start)
          if (overlapping || pilot) fail(409, 'This professional already has an overlapping assignment.')
          run('UPDATE sale SET assignee=? WHERE id=?', assignee, id)
        }
        if (action === 'decline') run('UPDATE sale SET assignee=NULL WHERE id=?', id)
        const { amount, fee } = sale
        if (to === 'completed') {
          if (note.trim().length < 3 || note.length > 250) fail(400, 'Enter 3–250 characters of synthetic completion evidence.')
          run('UPDATE sale SET completion_note=? WHERE id=?', note.trim(), id)
          post(id, 'earn', 'customer_funds', 'partner_payable', amount - fee)
          post(id, 'earn', 'customer_funds', 'commission', fee, 2)
        }
        if (action === 'cancel' || action === 'approve_refund') payments.refundAll('sale', id, { actor })
        if (action === 'cancel') {
          run('UPDATE listing SET units=units+1 WHERE id=?', sale.listing_id)
          post(id, 'refund', 'customer_funds', 'sandbox_clearing', amount)
        }
        if (action === 'approve_refund') {
          post(id, 'refund', 'partner_payable', 'sandbox_clearing', amount - fee)
          post(id, 'refund', 'commission', 'sandbox_clearing', fee, 2)
        }
        if (action === 'payout') {
          const hold = partners.payoutHold(sale.org_id)
          if (hold) fail(409, hold)
          post(id, 'payout', 'partner_payable', 'sandbox_clearing', amount - fee)
          run('INSERT INTO sandbox_report(sale_id,provider_ref,amount) VALUES (?,?,?)', id, 'sim-' + id, amount - fee)
        }
        if (action === 'reconcile') {
          const report = get('SELECT amount,provider_ref FROM sandbox_report WHERE sale_id=?', id)
          const movement = get("SELECT minor FROM journal WHERE sale_id=? AND action='payout' AND line=1", id)
          if (report?.amount !== amount - fee || movement?.minor !== report.amount || report.provider_ref !== 'sim-' + id) {
            audit(actor, sale.city_id, id, 'reconciliation_mismatch', 'Sandbox report differs from expected payout')
            return false
          }
        }
        run('UPDATE sale SET state=? WHERE id=?', to, id)
        audit(actor, sale.city_id, id, action, to)
        // Legacy product sales move stock too: the stock ledger records the shipment (DEC-22).
        if (sale.kind === 'product') inventory.sync(sale.listing_id)
        return true
      })
    },
  }
}
