/**
 * commission.mjs · Governed, configurable marketplace commission.
 *
 * Why: 0.8.0 hard-coded 10% in three places (gap G-02). Real marketplaces price commission by category, seller and
 *   city, change it over time, and must be able to show which rate applied to each past order.
 * Purpose: resolve the commission rate for an item from active rules, compute the fee in integer minor units, take a
 *   snapshot of the rate when the customer commits, and let finance change rules under maker-checker control.
 * Rules (DEC-5): rates are integer basis points 0–5000 (0–50%). The most specific active rule wins: seller over
 *   category over city, and a deeper category over its parent. Fee per unit = floor(price × bps / 10000), so 1000 bps
 *   reproduces 0.8.0 exactly. A rule is proposed by one finance actor and activated by a different one; activation
 *   retires the rule it replaces; retiring a rule without replacement is also requested and confirmed by two people; terms never change after creation; every step is audited in the same transaction.
 * Must never: use floating point for rates or money; change the fee of a committed line, booking or sale (snapshots
 *   are fixed); let one person both propose and approve a rule.
 * Dependencies: catalogue.mjs (category lineage). Consumers: store.mjs, product-pilot.mjs, service-pilot.mjs, app.mjs.
 * Position: domain module "commission".
 */
import { createHash, randomUUID } from 'node:crypto'

export const LEGACY_RATE_BPS = 1000
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/

export const feeFor = (price, quantity, bps) => {
  const fee = Math.floor((price * bps) / 10000) * quantity
  if (!Number.isSafeInteger(fee)) throw new Error('Commission overflow')
  return fee
}

// "12.5" -> 1250 bps, without floating point.
export function percentToBps(text) {
  const match = /^(\d{1,2})(?:\.(\d{1,2}))?$/.exec((text ?? '').trim())
  if (!match) return null
  const bps = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  return bps <= 5000 ? bps : null
}
export const bpsToPercent = bps => `${Math.floor(bps / 100)}${bps % 100 ? '.' + String(bps % 100).padStart(2, '0').replace(/0$/, '') : ''}%`

export function createCommission({ get, all, run, transaction, has, fail, now, catalogue }) {
  function resolve(kind, city, org, categoryId) {
    const lineage = categoryId ? catalogue.lineage(categoryId) : []
    const candidates = all(`SELECT id, rate_bps, city_id, org_id, category_id FROM commission_rule
      WHERE state='active' AND kind=? AND (city_id IS NULL OR city_id=?) AND (org_id IS NULL OR org_id=?)`, kind, city, org)
      .filter(rule => !rule.category_id || lineage.includes(rule.category_id))
    // Seller beats category beats city; a deeper category beats its parent. Scores are unique per scope shape.
    const score = rule => (rule.org_id ? 1000 : 0) +
      (rule.category_id ? 100 - lineage.indexOf(rule.category_id) * 10 : 0) + (rule.city_id ? 1 : 0)
    const best = candidates.sort((a, b) => score(b) - score(a))[0]
    if (!best) fail(409, 'No active commission rule covers this item.')
    return { rule_id: best.id, rate_bps: best.rate_bps }
  }
  const forListing = listing => resolve(listing.kind, listing.city_id, listing.org_id, catalogue.categoryOfListing(listing.id))

  const snapshot = (kind, id, rate) =>
    run('INSERT OR IGNORE INTO commission_snapshot VALUES (?,?,?,?)', kind, id, rate.rule_id, rate.rate_bps)
  // Records written before 0.9.0, or by an older release after a rollback, were charged at the legacy 10%.
  const rateOf = (kind, id) => get('SELECT rate_bps FROM commission_snapshot WHERE subject_kind=? AND subject_id=?', kind, id)?.rate_bps ?? LEGACY_RATE_BPS

  // Finance must hold the finance role in the rule's city, or in every city for a rule without a city.
  function mayGovern(actor, city) {
    if (city) return has(actor, 'finance', city)
    return all('SELECT id FROM city').every(row => has(actor, 'finance', row.id))
  }
  const event = (rule, actor, action, before, after, detail) => run(
    'INSERT INTO commission_event(rule_id,actor_id,action,before_state,after_state,detail,created_ms) VALUES (?,?,?,?,?,?,?)',
    rule, actor, action, before, after, JSON.stringify(detail), now())

  function propose(actor, fields) {
    const kind = fields.kind
    if (!['product', 'service'].includes(kind)) fail(400, 'Choose product or service commission.')
    const city = fields.city || null
    const org = fields.org || null
    const categoryId = fields.category || null
    if (city && !get('SELECT 1 FROM city WHERE id=?', city)) fail(400, 'Unknown city.')
    if (org && !get('SELECT 1 FROM organization WHERE id=?', org)) fail(400, 'Unknown seller or provider organisation.')
    if (categoryId) catalogue.requireCategory(categoryId, kind)
    const rate = percentToBps(fields.rate)
    if (rate === null) fail(400, 'Enter a rate from 0 to 50 percent with at most two decimals.')
    const reason = fields.reason?.trim()
    if (!reason || reason.length < 3 || reason.length > 200) fail(400, 'Enter a reason of 3–200 characters.')
    if (!mayGovern(actor, city)) fail(403, city ? 'Finance access for this city is required.' : 'A rule for all cities needs finance access in every city.')
    const id = randomUUID()
    run(`INSERT INTO commission_rule(id,kind,city_id,org_id,category_id,rate_bps,state,reason,proposed_by,proposed_ms)
      VALUES (?,?,?,?,?,?,'proposed',?,?,?)`, id, kind, city, org, categoryId, rate, reason, actor, now())
    event(id, actor, 'proposed', null, 'proposed', { kind, city, org, category: categoryId, rate_bps: rate })
    return id
  }

  function decide(actor, fields, approve) {
    const rule = get('SELECT * FROM commission_rule WHERE id=?', fields.rule ?? '')
    if (!rule || !mayGovern(actor, rule.city_id)) fail(404, 'Commission rule not found.')
    if (rule.state !== 'proposed') fail(409, 'Only a proposed rule can be decided.')
    if (rule.proposed_by === actor) fail(403, 'A different finance actor must decide this rule.')
    if (approve) {
      const replaced = get(`SELECT * FROM commission_rule WHERE state='active' AND kind=? AND ifnull(city_id,'')=ifnull(?,'')
        AND ifnull(org_id,'')=ifnull(?,'') AND ifnull(category_id,'')=ifnull(?,'')`, rule.kind, rule.city_id, rule.org_id, rule.category_id)
      if (replaced) {
        run("UPDATE commission_rule SET state='retired' WHERE id=?", replaced.id)
        event(replaced.id, actor, 'retired', 'active', 'retired', { replaced_by: rule.id })
      }
      run("UPDATE commission_rule SET state='active',decided_by=?,decided_ms=? WHERE id=?", actor, now(), rule.id)
      event(rule.id, actor, 'approved', 'proposed', 'active', { rate_bps: rule.rate_bps, replaces: replaced?.id ?? null })
    } else {
      run("UPDATE commission_rule SET state='rejected',decided_by=?,decided_ms=? WHERE id=?", actor, now(), rule.id)
      event(rule.id, actor, 'rejected', 'proposed', 'rejected', {})
    }
  }

  // Retire an active rule without replacement: one finance person requests, a different one confirms or keeps it.
  // The two catch-all defaults cannot be retired: every item needs a rate.
  function retire(actor, fields, step) {
    const rule = get("SELECT * FROM commission_rule WHERE id=? AND state='active'", fields.rule ?? '')
    if (!rule || !mayGovern(actor, rule.city_id)) fail(404, 'Active commission rule not found.')
    if (step === 'request') {
      if (!rule.city_id && !rule.org_id && !rule.category_id) fail(409, 'The default rule can only be replaced, not retired.')
      if (rule.retire_requested_by) fail(409, 'Retirement of this rule is already awaiting a decision.')
      const reason = fields.reason?.trim()
      if (!reason || reason.length < 3 || reason.length > 200) fail(400, 'Enter a reason of 3–200 characters.')
      run('UPDATE commission_rule SET retire_requested_by=?,retire_reason=? WHERE id=?', actor, reason, rule.id)
      event(rule.id, actor, 'retirement_requested', 'active', 'active', { reason })
      return
    }
    if (!rule.retire_requested_by) fail(409, 'No retirement is awaiting a decision for this rule.')
    if (rule.retire_requested_by === actor) fail(403, 'A different finance actor must decide this retirement.')
    if (step === 'approve') {
      run("UPDATE commission_rule SET state='retired',retire_requested_by=NULL,retire_reason=NULL WHERE id=?", rule.id)
      event(rule.id, actor, 'retired', 'active', 'retired', { reason: rule.retire_reason, requested_by: rule.retire_requested_by })
    } else {
      run('UPDATE commission_rule SET retire_requested_by=NULL,retire_reason=NULL WHERE id=?', rule.id)
      event(rule.id, actor, 'retirement_rejected', 'active', 'active', { requested_by: rule.retire_requested_by })
    }
  }

  function command(actor, { commandId, csrf, ...fields }) {
    if (!uuid.test(commandId ?? '')) fail(400, 'A commission command UUID is required.')
    const hash = createHash('sha256').update(JSON.stringify(Object.entries(fields).sort())).digest('hex')
    return transaction(() => {
      const saved = get('SELECT hash,location FROM commission_command WHERE actor_id=? AND id=?', actor, commandId)
      if (saved) {
        if (saved.hash !== hash) fail(409, 'Commission command reference was already used.')
        return saved.location
      }
      if (fields.action === 'propose_commission') propose(actor, fields)
      else if (fields.action === 'approve_commission') decide(actor, fields, true)
      else if (fields.action === 'reject_commission') decide(actor, fields, false)
      else if (fields.action === 'retire_commission') retire(actor, fields, 'request')
      else if (fields.action === 'approve_retirement') retire(actor, fields, 'approve')
      else if (fields.action === 'reject_retirement') retire(actor, fields, 'reject')
      else fail(400, 'Unknown commission action.')
      const location = '/commission'
      run('INSERT INTO commission_command VALUES (?,?,?,?)', actor, commandId, hash, location)
      return location
    })
  }

  function view(actor) {
    const cities = all('SELECT id FROM city').map(row => row.id).filter(city => has(actor, 'finance', city))
    if (!cities.length) fail(403, 'Finance access required.')
    const rules = all(`SELECT r.*, c.name AS category_name FROM commission_rule r LEFT JOIN category c ON c.id=r.category_id
      ORDER BY CASE r.state WHEN 'proposed' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, r.kind, r.proposed_ms DESC LIMIT 200`)
      .filter(rule => !rule.city_id || cities.includes(rule.city_id))
      .map(rule => ({ ...rule, rate: bpsToPercent(rule.rate_bps),
        can_decide: rule.state === 'proposed' && rule.proposed_by !== actor && mayGovern(actor, rule.city_id),
        can_decide_retirement: Boolean(rule.retire_requested_by) && rule.retire_requested_by !== actor && mayGovern(actor, rule.city_id) }))
    const history = all(`SELECT e.rule_id, e.actor_id, e.action, e.before_state, e.after_state, e.detail, e.created_ms
      FROM commission_event e JOIN commission_rule r ON r.id=e.rule_id ORDER BY e.id DESC LIMIT 50`)
      .filter(item => rules.some(rule => rule.id === item.rule_id))
    return { cities, rules, history, governsAllCities: mayGovern(actor, null) }
  }

  return { resolve, forListing, snapshot, rateOf, command, view }
}
