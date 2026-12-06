/**
 * taxes.mjs · GST: tax rules, tax invoices, bills of supply, credit notes, commission invoices and payout statements.
 *
 * Why: up to 0.12.0 the platform recorded money but issued no tax documents (G-05). In India every sale needs an
 *   invoice from the supplier of record, every refund after invoicing a credit note, and the marketplace invoices its
 *   own commission, collects TCS, deducts TDS and, for notified home services, pays GST itself (CGST Act s.9(5)).
 * Purpose: issue those documents from facts the pilots already record (shipments, completed visits, refunds,
 *   payouts), with the treatment the owner chose (DEC-19: follow GST law per line), so they can never disagree with
 *   the money ledger; and show them to the people entitled to see them.
 * Responsibilities: tax rules per category (versioned, deepest category wins); city tax state; the platform tax
 *   profile (GSTIN, commission SAC and GST rate, TCS and TDS rates); inclusive-price tax split with explicit rounding;
 *   consecutive numbering per issuer, type and financial year; sync(kind, id) after every pilot command and
 *   backfill() at start; payout statements; read models.
 * Rounding (DEC-20): prices are GST-inclusive integer paise. Per line, taxable = round-half-up(gross × 10000 /
 *   (10000 + rate)); tax = gross − taxable; intra-state CGST = floor(tax / 2), SGST = tax − CGST; otherwise IGST = tax.
 * Must never: edit or delete an issued document (a credit note corrects it); reuse or skip a number; use floating
 *   point for money; issue an invoice before goods ship or a service is done; credit more than was refunded; change a
 *   payout amount (statutory amounts are computed only, DEC-21); show a document to someone outside its parties,
 *   their city's operations and finance, or platform admins.
 * Dependencies: store helpers, catalogue.mjs (category lineage). Consumers: store.mjs, product-pilot.mjs,
 *   service-pilot.mjs (sync inside their transactions), settings.mjs (rule and profile commands), app.mjs.
 * Position: domain module "taxes".
 */
import { randomUUID } from 'node:crypto'
import { validGstin } from './partners.mjs'

const PREFIX = { tax_invoice: 'INV', bill_of_supply: 'BOS', credit_note: 'CRN', commission_invoice: 'COM', payout_statement: 'PST' }
const IST = 19800000
export const DEFAULT_RULE = Object.freeze({ hsn_sac: '', rate_bps: 1800, liability: 'supplier', missing: true })

// Inclusive price → taxable value and tax, integer paise, round half up (DEC-20).
export function splitInclusive(gross, rateBps) {
  if (!rateBps) return { taxable: gross, tax: 0 }
  const divisor = 10000 + rateBps
  const taxable = Math.floor((2 * gross * 10000 + divisor) / (2 * divisor))
  return { taxable, tax: gross - taxable }
}
export const splitHeads = (tax, intra) => intra
  ? { cgst: Math.floor(tax / 2), sgst: tax - Math.floor(tax / 2), igst: 0 } : { cgst: 0, sgst: 0, igst: tax }
const percentOf = (base, bps) => Math.floor((2 * base * bps + 10000) / 20000)
// Indian financial year (April–March) in India time: label 2026-27, number code 2627.
export function financialYear(ms) {
  const date = new Date(ms + IST)
  const start = date.getUTCMonth() >= 3 ? date.getUTCFullYear() : date.getUTCFullYear() - 1
  const end = String((start + 1) % 100).padStart(2, '0')
  return { label: `${start}-${end}`, code: String(start % 100).padStart(2, '0') + end }
}
// Percent text (up to two decimals) → basis points, without floating point.
export function percentToBps(value, max) {
  const match = /^(\d{1,2})(?:\.(\d{1,2}))?$/.exec(String(value ?? '').trim())
  const bps = match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : NaN
  return Number.isSafeInteger(bps) && bps <= max ? bps : null
}

export function createTaxes({ get, all, run, fail, now, catalogue }) {
  const profile = () => get('SELECT * FROM platform_tax_profile ORDER BY version DESC LIMIT 1')
  const cityState = city => get('SELECT state_code FROM city_tax_state WHERE city_id=?', city)?.state_code ?? null
  const event = (actor, action, subject, detail) =>
    run('INSERT INTO tax_event(actor_id,action,subject,detail,created_ms) VALUES (?,?,?,?,?)', actor, action, subject, JSON.stringify(detail), now())

  function ruleFor(categoryId) {
    for (const id of categoryId ? catalogue.lineage(categoryId) : []) {
      const rule = get('SELECT * FROM tax_rule WHERE category_id=? ORDER BY id DESC LIMIT 1', id)
      if (rule) return rule
    }
    return DEFAULT_RULE
  }

  // Who a partner organisation is for tax: from its verified-or-not business profile (0.12.0, DEC-17).
  function partyOf(org) {
    const found = get('SELECT o.name, p.legal_name, p.gst_status, p.gstin, p.state_code, p.address FROM organization o LEFT JOIN partner_profile p ON p.org_id=o.id WHERE o.id=?', org)
    return { name: found.legal_name ?? found.name, gstin: found.gstin ?? null, state: found.state_code ?? null,
      address: found.address ?? '', known: Boolean(found.legal_name), registered: found.gst_status === 'registered' }
  }
  const platformParty = () => {
    const p = profile()
    return { name: p.legal_name, gstin: p.gstin, state: p.state_code, address: p.address, known: true, registered: true }
  }

  function nextNumber(issuer, kind, ms) {
    const fy = financialYear(ms)
    run(`INSERT INTO tax_series VALUES (?,?,?,1) ON CONFLICT(issuer,kind,fy) DO UPDATE SET last=last+1`, issuer, kind, fy.label)
    const { last } = get('SELECT last FROM tax_series WHERE issuer=? AND kind=? AND fy=?', issuer, kind, fy.label)
    return { fy: fy.label, number: `${PREFIX[kind]}/${fy.code}/${String(last).padStart(6, '0')}` }
  }

  // Lines carry the GST-inclusive gross; charge=false (bill of supply, or an unregistered issuer) means no GST.
  function issue({ kind, issuer, party, recipient, city, org, subject, original = null, currency, lines, charge, intra, place, reason = '', flags = [] }) {
    const at = now()
    const { fy, number } = nextNumber(issuer, kind, at)
    const id = randomUUID()
    const computed = lines.map((line, index) => {
      const { taxable, tax } = splitInclusive(line.gross, charge ? line.rate_bps : 0)
      return { ...line, line: index + 1, rate_bps: charge ? line.rate_bps : 0, taxable, ...splitHeads(tax, intra), total: line.gross }
    })
    const sum = key => computed.reduce((total, line) => total + line[key], 0)
    if (!party.gstin && charge) flags = [...flags, issuer === 'platform' ? 'platform_gstin_missing' : 'issuer_gstin_missing']
    run(`INSERT INTO tax_document VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, kind, number, fy, issuer,
      party.name, party.gstin, party.state ?? place, party.address, recipient.kind, recipient.id, recipient.name, recipient.gstin ?? null,
      place, city, org, subject.kind, subject.id, original, currency, sum('taxable'), sum('cgst'), sum('sgst'), sum('igst'), sum('total'),
      reason, JSON.stringify([...new Set(flags)].sort()), at)
    for (const line of computed) {
      run('INSERT INTO tax_document_line VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', id, line.line, line.description, line.hsn_sac, line.quantity,
        line.rate_bps, line.taxable, line.cgst, line.sgst, line.igst, line.total, line.source_kind, line.source_id)
    }
    event(null, 'issue', number, { id, kind, issuer, subject, total: sum('total') })
    return id
  }

  const invoiceOf = (kind, id) => get("SELECT * FROM tax_document WHERE subject_kind=? AND subject_id=? AND kind IN ('tax_invoice','bill_of_supply')", kind, id)
  const credited = invoice => get("SELECT coalesce(sum(total),0) AS total FROM tax_document WHERE original_id=?", invoice.id).total
  const refunded = (kind, id) => get('SELECT coalesce(sum(refunded),0) AS total FROM payment WHERE subject_kind=? AND subject_id=?', kind, id).total

  // Credit whatever was refunded after invoicing and is not yet credited: first named returns (by line), then the
  // rest spread over the invoice lines in proportion to their value (largest remainder), never more than invoiced.
  function creditRefunds(invoice, namedReturns = []) {
    let open = Math.min(refunded(invoice.subject_kind, invoice.subject_id), invoice.total) - credited(invoice)
    if (open <= 0) return
    const original = all('SELECT * FROM tax_document_line WHERE document_id=? ORDER BY line', invoice.id)
    const lines = []
    for (const item of namedReturns) {
      if (open <= 0) break
      if (get("SELECT 1 FROM tax_document_line l JOIN tax_document d ON d.id=l.document_id WHERE d.original_id=? AND l.source_kind='product_return' AND l.source_id=?", invoice.id, item.id)) continue
      const base = original.find(line => line.source_id === item.line_id)
      if (!base) continue
      const gross = Math.min(item.amount, open)
      lines.push({ description: 'Return: ' + base.description, hsn_sac: base.hsn_sac, quantity: item.quantity, rate_bps: base.rate_bps, gross,
        source_kind: 'product_return', source_id: item.id })
      open -= gross
    }
    if (open > 0) {
      const weight = original.reduce((total, line) => total + line.total, 0)
      const shares = original.map(line => ({ line, amount: Math.floor(open * line.total / weight), rest: (open * line.total) % weight }))
      let left = open - shares.reduce((total, share) => total + share.amount, 0)
      for (const share of [...shares].sort((a, b) => b.rest - a.rest || a.line.line - b.line.line)) if (left-- > 0) share.amount += 1
      for (const { line, amount } of shares) {
        if (amount > 0) lines.push({ description: 'Refund: ' + line.description, hsn_sac: line.hsn_sac, quantity: 1, rate_bps: line.rate_bps,
          gross: amount, source_kind: 'refund', source_id: line.source_id })
      }
    }
    if (!lines.length) return
    issue({ kind: 'credit_note', issuer: invoice.issuer, party: { name: invoice.issuer_name, gstin: invoice.issuer_gstin, state: invoice.issuer_state,
      address: invoice.issuer_address }, recipient: { kind: invoice.recipient_kind, id: invoice.recipient_id, name: invoice.recipient_name },
    city: invoice.city_id, org: invoice.org_id, subject: { kind: invoice.subject_kind, id: invoice.subject_id }, original: invoice.id,
    currency: invoice.currency, lines, charge: invoice.kind === 'tax_invoice', intra: invoice.issuer_state === invoice.place_state,
    place: invoice.place_state, reason: 'Refund to customer' })
  }

  // Goods: the distributor is the supplier of record and invoices when the order first ships.
  function syncProduct(id) {
    const order = get('SELECT o.*, a.name AS customer_name FROM product_order o JOIN actor a ON a.id=o.customer_id WHERE o.id=?', id)
    if (!order) return
    let invoice = invoiceOf('product_order', id)
    const shipped = order.state === 'delivered' || get('SELECT 1 FROM product_shipment s JOIN product_line l ON l.id=s.line_id WHERE l.order_id=?', id)
    if (!invoice && shipped) {
      const party = partyOf(order.org_id)
      const place = cityState(order.city_id) ?? profile().state_code
      const charge = party.registered || !party.known
      const flags = [...(party.known ? [] : ['issuer_profile_missing']), ...(cityState(order.city_id) ? [] : ['city_state_missing'])]
      const lines = all('SELECT * FROM product_line WHERE order_id=? ORDER BY rowid', id).map(line => {
        const rule = ruleFor(catalogue.categoryOfListing(line.listing_id))
        if (rule.missing) flags.push('no_tax_rule')
        if (!rule.hsn_sac) flags.push('hsn_missing')
        return { description: line.name, hsn_sac: rule.hsn_sac, quantity: line.quantity, rate_bps: rule.rate_bps, gross: line.price * line.quantity,
          source_kind: 'product_line', source_id: line.id }
      })
      invoice = get('SELECT * FROM tax_document WHERE id=?', issue({ kind: charge ? 'tax_invoice' : 'bill_of_supply', issuer: 'org:' + order.org_id, party,
        recipient: { kind: 'customer', id: order.customer_id, name: order.customer_name }, city: order.city_id, org: order.org_id,
        subject: { kind: 'product_order', id }, currency: order.currency, lines, charge, intra: (party.state ?? place) === place, place, flags }))
    }
    if (invoice) creditRefunds(invoice, all(`SELECT r.id, r.line_id, r.quantity, r.amount FROM product_return r JOIN product_line l ON l.id=r.line_id
      WHERE l.order_id=? AND r.state='refunded' ORDER BY r.rowid`, id))
  }

  // Services: invoiced when the work is done. Notified home services (eco_9_5) are invoiced by the platform unless
  // the provider is GST-registered; everything else by the provider's organisation (DEC-19).
  function syncService(id) {
    const booking = get(`SELECT b.*, a.name AS customer_name, s.package_id, p.name AS package_name FROM service_booking b
      JOIN actor a ON a.id=b.customer_id JOIN service_slot s ON s.listing_id=b.slot_id JOIN service_package p ON p.id=s.package_id WHERE b.id=?`, id)
    if (!booking) return
    let invoice = invoiceOf('service_booking', id)
    const done = booking.state === 'completed' || get("SELECT 1 FROM service_visit WHERE booking_id=? AND state='done'", id)
    if (!invoice && done) {
      const rule = ruleFor(catalogue.categoryOfPackage(booking.package_id))
      const provider = partyOf(booking.org_id)
      const platform = rule.liability === 'eco_9_5' && !provider.registered
      const party = platform ? platformParty() : provider
      const place = cityState(booking.city_id) ?? profile().state_code
      const charge = platform || provider.registered || !provider.known
      const flags = [...(rule.missing ? ['no_tax_rule'] : []), ...(rule.hsn_sac ? [] : ['hsn_missing']),
        ...(!platform && !provider.known ? ['issuer_profile_missing'] : []), ...(cityState(booking.city_id) ? [] : ['city_state_missing']),
        ...(platform ? ['eco_9_5'] : [])]
      const line = (description, gross, kind, source) => ({ description, hsn_sac: rule.hsn_sac, quantity: 1, rate_bps: rule.rate_bps, gross, source_kind: kind, source_id: source })
      const lines = [line(booking.package_name, booking.amount, 'service_booking', id),
        ...all("SELECT * FROM service_extra WHERE booking_id=? AND state='paid' ORDER BY rowid", id).map(extra => line('Extra: ' + extra.description, extra.amount, 'service_extra', extra.id))]
      invoice = get('SELECT * FROM tax_document WHERE id=?', issue({ kind: charge ? 'tax_invoice' : 'bill_of_supply', issuer: platform ? 'platform' : 'org:' + booking.org_id,
        party, recipient: { kind: 'customer', id: booking.customer_id, name: booking.customer_name }, city: booking.city_id, org: booking.org_id,
        subject: { kind: 'service_booking', id }, currency: booking.currency, lines, charge, intra: (party.state ?? place) === place, place, flags }))
    }
    if (invoice) creditRefunds(invoice)
  }

  // A payout gets one statement, with the platform's commission invoice to the partner (DEC-21).
  function syncPayout(kind, id) {
    if (get('SELECT 1 FROM payout_statement WHERE subject_kind=? AND subject_id=?', kind, id)) return
    const payout = kind === 'product_order'
      ? get("SELECT amount FROM product_payout WHERE order_id=? AND state IN ('submitted','mismatch','reconciled','reversed')", id)
      : get("SELECT amount FROM service_payout WHERE booking_id=? AND state IN ('submitted','mismatch','reconciled','reversed')", id)
    if (!payout) return
    const subject = get(`SELECT city_id, org_id, currency FROM ${kind === 'product_order' ? 'product_order' : 'service_booking'} WHERE id=?`, id)
    const journal = kind === 'product_order' ? 'SELECT coalesce(sum(CASE WHEN credit=\'commission\' THEN amount ELSE -amount END),0) AS net FROM product_journal WHERE order_id=? AND (credit=\'commission\' OR debit=\'commission\')'
      : 'SELECT coalesce(sum(CASE WHEN credit=\'commission\' THEN amount ELSE -amount END),0) AS net FROM service_journal WHERE booking_id=? AND (credit=\'commission\' OR debit=\'commission\')'
    const commission = Math.max(0, get(journal, id).net)
    const docs = all('SELECT * FROM tax_document WHERE subject_kind=? AND subject_id=? AND kind<>\'commission_invoice\'', kind, id)
    const signed = (doc, value) => doc.kind === 'credit_note' ? -value : value
    const sum = (filter, value) => docs.filter(filter).reduce((total, doc) => total + signed(doc, value(doc)), 0)
    const p = profile()
    const partner = partyOf(subject.org_id)
    const place = cityState(subject.city_id) ?? p.state_code
    let commissionDocument = null
    if (commission > 0) {
      commissionDocument = issue({ kind: 'commission_invoice', issuer: 'platform', party: platformParty(),
        recipient: { kind: 'partner', id: subject.org_id, name: partner.name, gstin: partner.gstin }, city: subject.city_id, org: subject.org_id,
        subject: { kind, id }, currency: subject.currency, charge: true, intra: p.state_code === (partner.state ?? place), place: partner.state ?? place,
        lines: [{ description: 'Marketplace commission', hsn_sac: p.commission_sac, quantity: 1, rate_bps: p.commission_gst_bps, gross: commission,
          source_kind: kind, source_id: id }] })
    }
    const partnerTaxed = doc => doc.issuer === 'org:' + subject.org_id && (doc.cgst + doc.sgst + doc.igst > 0 || doc.kind === 'tax_invoice')
    const tcsBase = partner.registered ? Math.max(0, sum(partnerTaxed, doc => doc.taxable)) : 0
    const { number } = nextNumber('platform', 'payout_statement', now())
    run('INSERT INTO payout_statement VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', randomUUID(), number, kind, id, subject.org_id, subject.city_id,
      subject.currency, sum(doc => doc.kind !== 'credit_note', doc => doc.total), -sum(doc => doc.kind === 'credit_note', doc => doc.total),
      commission, commissionDocument, payout.amount, percentOf(tcsBase, p.tcs_bps), percentOf(Math.max(0, sum(() => true, doc => doc.taxable)), p.tds_bps),
      Math.max(0, sum(doc => doc.issuer === 'platform', doc => doc.cgst + doc.sgst + doc.igst)), now())
    event(null, 'statement', number, { kind, id, commission, payout: payout.amount })
  }

  function sync(kind, id) {
    if (kind === 'product_order') syncProduct(id)
    else if (kind === 'service_booking') syncService(id)
    else return
    syncPayout(kind, id)
  }

  // At start (and so after a rollback): documents for every order, booking, refund and payout that lacks them.
  function backfill() {
    for (const { id } of all("SELECT id FROM product_order WHERE state IN ('paid','delivered')")) sync('product_order', id)
    for (const { id } of all("SELECT id FROM service_booking WHERE state IN ('completed','refunded','no_show')")) sync('service_booking', id)
  }

  // ---- Settings (platform admins, through settings.mjs) ----
  const actions = {
    set_tax_rule(actor, fields) {
      const category = catalogue.category(fields.category)
      if (!category) fail(404, 'Category not found.')
      const hsn = String(fields.hsn_sac ?? '').trim()
      if (hsn && !/^\d{4,8}$/.test(hsn)) fail(400, 'HSN or SAC code: 4 to 8 digits, or empty if not known yet.')
      const rate = percentToBps(fields.rate, 4000)
      if (rate === null) fail(400, 'GST rate: a percentage from 0 to 40 with up to two decimals.')
      const liability = fields.liability
      if (!['supplier', 'eco_9_5'].includes(liability)) fail(400, 'Choose who pays the GST.')
      if (liability === 'eco_9_5' && category.kind !== 'service') fail(400, 'Section 9(5) applies to services only.')
      const note = String(fields.note ?? '').trim().slice(0, 200)
      run('INSERT INTO tax_rule(category_id,hsn_sac,rate_bps,liability,note,set_by,set_ms) VALUES (?,?,?,?,?,?,?)', category.id, hsn, rate, liability, note, actor, now())
      event(actor, 'set_tax_rule', category.id, { hsn_sac: hsn, rate_bps: rate, liability })
      return { category: category.id, hsn_sac: hsn, rate_bps: rate, liability }
    },
    set_city_tax_state(actor, fields) {
      if (!get('SELECT 1 FROM city WHERE id=?', fields.city ?? '')) fail(404, 'City not found.')
      const state = String(fields.state_code ?? '').trim()
      if (!/^(0[1-9]|[1-3][0-9]|97)$/.test(state)) fail(400, 'GST state code: two digits, for example 29 for Karnataka.')
      run(`INSERT INTO city_tax_state VALUES (?,?,?,?) ON CONFLICT(city_id) DO UPDATE SET state_code=excluded.state_code,
        changed_by=excluded.changed_by, changed_ms=excluded.changed_ms`, fields.city, state, actor, now())
      event(actor, 'set_city_tax_state', fields.city, { state_code: state })
      return { city: fields.city, state_code: state }
    },
    set_tax_profile(actor, fields) {
      const text = (value, what, max) => {
        const result = String(value ?? '').trim()
        if (!result || result.length > max) fail(400, `${what}: 1–${max} characters.`)
        return result
      }
      const state = String(fields.state_code ?? '').trim()
      if (!/^(0[1-9]|[1-3][0-9]|97)$/.test(state)) fail(400, 'GST state code: two digits, for example 29 for Karnataka.')
      const gstin = String(fields.gstin ?? '').trim().toUpperCase() || null
      if (gstin && (!validGstin(gstin) || gstin.slice(0, 2) !== state)) fail(400, 'GSTIN is not valid for this state code.')
      const sac = String(fields.commission_sac ?? '').trim()
      if (!/^\d{4,8}$/.test(sac)) fail(400, 'Commission SAC: 4 to 8 digits.')
      const bps = (value, what, max) => {
        const result = percentToBps(value, max)
        if (result === null) fail(400, `${what}: a percentage up to ${max / 100} with up to two decimals.`)
        return result
      }
      const next = { legal_name: text(fields.legal_name, 'Legal name', 120), gstin, state_code: state, address: text(fields.address, 'Address', 300),
        commission_sac: sac, commission_gst_bps: bps(fields.commission_gst, 'Commission GST', 4000), tcs_bps: bps(fields.tcs, 'TCS', 500),
        tds_bps: bps(fields.tds, 'TDS', 500) }
      const version = profile().version + 1
      run('INSERT INTO platform_tax_profile VALUES (?,?,?,?,?,?,?,?,?,?,?)', version, next.legal_name, gstin, state, next.address, sac,
        next.commission_gst_bps, next.tcs_bps, next.tds_bps, actor, now())
      event(actor, 'set_tax_profile', 'platform', { version, ...next })
      return { version, ...next }
    },
  }

  // ---- Read models ----
  const isAdmin = actor => Boolean(actor && get('SELECT 1 FROM platform_admin WHERE actor_id=?', actor))
  const cityRole = (actor, city) => Boolean(get("SELECT 1 FROM grant_scope WHERE actor_id=? AND city_id=? AND role IN ('operator','finance')", actor, city))
  const member = (actor, org) => Boolean(get("SELECT 1 FROM grant_scope WHERE actor_id=? AND org_id=? AND role IN ('seller','provider')", actor, org))
  const customerOf = (actor, doc) => doc.recipient_kind === 'customer' && doc.recipient_id === actor
  // Customers see the documents addressed to them; partner staff see their organisation's; city operations, finance
  // and platform admins see all in scope. A commission invoice is addressed to the partner, never to a customer.
  const mayRead = (actor, doc) => Boolean(actor) && (customerOf(actor, doc) || member(actor, doc.org_id) || cityRole(actor, doc.city_id) || isAdmin(actor))

  function document(actor, id) {
    const doc = get('SELECT * FROM tax_document WHERE id=?', id ?? '')
    if (!doc || !mayRead(actor, doc)) fail(404, 'Document not found.')
    const original = doc.original_id ? get('SELECT number, issued_ms FROM tax_document WHERE id=?', doc.original_id) : null
    // Data-quality flags are for the issuer and staff; a customer sees only the s.9(5) note that must be on the invoice.
    const staff = member(actor, doc.org_id) || cityRole(actor, doc.city_id) || isAdmin(actor)
    const flags = JSON.parse(doc.flags).filter(flag => staff || flag === 'eco_9_5')
    return { ...doc, flags, original, lines: all('SELECT * FROM tax_document_line WHERE document_id=? ORDER BY line', id) }
  }

  function forSubject(actor, kind, id) {
    return all('SELECT id, kind, number, total, currency, issued_ms, recipient_kind, recipient_id, org_id, city_id FROM tax_document WHERE subject_kind=? AND subject_id=? ORDER BY issued_ms, number', kind, id)
      .filter(doc => mayRead(actor, doc))
      .map(({ recipient_id, org_id, city_id, ...doc }) => doc)
  }

  function statement(actor, id) {
    const row = get('SELECT * FROM payout_statement WHERE id=?', id ?? '')
    if (!row || !(member(actor, row.org_id) || cityRole(actor, row.city_id) || isAdmin(actor))) fail(404, 'Statement not found.')
    const commission = row.commission_document_id ? get('SELECT id, number, taxable, cgst, sgst, igst, total FROM tax_document WHERE id=?', row.commission_document_id) : null
    return { ...row, partner: partyOf(row.org_id), commissionInvoice: commission }
  }

  function overview(actor) {
    const admin = isAdmin(actor)
    const visible = `(?1 OR EXISTS (SELECT 1 FROM grant_scope g WHERE g.actor_id=?2 AND ((g.role IN ('operator','finance') AND g.city_id=d.city_id)
      OR (g.role IN ('seller','provider') AND g.org_id=d.org_id))) OR (d.recipient_kind='customer' AND d.recipient_id=?2))`
    const documents = all(`SELECT d.id, d.kind, d.number, d.issuer_name, d.recipient_name, d.total, d.currency, d.issued_ms, d.flags
      FROM tax_document d WHERE ${visible} ORDER BY d.issued_ms DESC, d.number DESC LIMIT 200`, admin ? 1 : 0, actor)
      .map(doc => ({ ...doc, flags: JSON.parse(doc.flags) }))
    const statements = all(`SELECT s.id, s.number, s.subject_kind, s.payout, s.currency, s.issued_ms, o.name AS partner FROM payout_statement s
      JOIN organization o ON o.id=s.org_id WHERE ?1 OR EXISTS (SELECT 1 FROM grant_scope g WHERE g.actor_id=?2 AND ((g.role IN ('operator','finance') AND g.city_id=s.city_id)
      OR (g.role IN ('seller','provider') AND g.org_id=s.org_id))) ORDER BY s.issued_ms DESC LIMIT 200`, admin ? 1 : 0, actor)
    const staff = admin || Boolean(get("SELECT 1 FROM grant_scope WHERE actor_id=? AND role IN ('operator','finance')", actor))
    return { documents, statements, issues: staff ? documents.filter(doc => doc.flags.length) : [], profile: staff ? profile() : null }
  }

  function settingsView() {
    const categories = all('SELECT id, kind, name FROM category ORDER BY kind, position, name')
    return { profile: profile(), cities: all('SELECT c.id, c.name, t.state_code FROM city c LEFT JOIN city_tax_state t ON t.city_id=c.id ORDER BY c.id'),
      rules: categories.map(category => ({ ...category, own: get('SELECT * FROM tax_rule WHERE category_id=? ORDER BY id DESC LIMIT 1', category.id) ?? null,
        effective: ruleFor(category.id) })) }
  }

  return { ruleFor, profile, sync, backfill, actions, document, forSubject, statement, overview, settingsView }
}
