/**
 * rollout.mjs · City rollout: intake modes, approvals, invites, pause and evidence.
 *
 * Purpose: Own city_rollout*, city_invite and city_launch_reviewer; expose the intake gate used by checkout and booking.
 * Must never: open a city without the required approver, or stop in-flight orders when intake pauses.
 * Dependencies: store helpers. Consumers: store.mjs, dashboard-data.mjs, app.mjs.
 */
export function createRollout({ get, all, run, has, fail, transaction, now }) {
  const settings = city => get('SELECT * FROM city_rollout WHERE city_id=?', city)
  const checker = (actor, city) => Boolean(get('SELECT 1 FROM city_launch_reviewer WHERE city_id=? AND actor_id=?', city, actor))
  const number = (sql, ...args) => get(sql, ...args).total
  const text = (value, max) => {
    const clean = value?.trim()
    if (!clean || clean.length > max) fail(400, `Enter 1–${max} characters.`)
    return clean
  }

  function rehearsed(policy) {
    const { city_id:city, policy_version:version } = policy
    const product = !policy.products || Boolean(get(`SELECT 1 FROM product_order o
      JOIN product_payout pp ON pp.order_id=o.id AND pp.state='reconciled'
      JOIN city_rollout_sample sample ON sample.kind='product' AND sample.record_id=o.id
      WHERE sample.city_id=? AND sample.policy_version=? AND o.state='delivered'`, city,version))
    const service = !policy.services || Boolean(get(`SELECT 1 FROM service_booking b
      JOIN service_payout sp ON sp.booking_id=b.id AND sp.state='reconciled'
      JOIN city_rollout_sample sample ON sample.kind='service' AND sample.record_id=b.id
      WHERE sample.city_id=? AND sample.policy_version=? AND b.state='completed'`, city,version))
    return product && service
  }

  function readiness(policy, target = 'invite') {
    const city = policy.city_id
    const c = get('SELECT * FROM city WHERE id=?', city)
    const product = !policy.products || Boolean(get(`SELECT 1 FROM listing l
      JOIN organization o ON o.id=l.org_id AND o.approved=1
      JOIN seller_review r ON r.city_id=l.city_id AND r.org_id=l.org_id AND r.state='approved'
      WHERE l.city_id=? AND l.kind='product' AND l.published=1 AND l.units>0 AND EXISTS (
        SELECT 1 FROM grant_scope g WHERE g.role='seller' AND g.city_id=l.city_id AND g.org_id=l.org_id)`, city))
    const services = !policy.services || Boolean(get(`SELECT 1 FROM service_slot s JOIN listing l ON l.id=s.listing_id
      JOIN organization o ON o.id=l.org_id AND o.approved=1
      JOIN service_provider_review r ON r.actor_id=s.provider_id AND r.city_id=l.city_id AND r.org_id=l.org_id AND r.state='approved'
      WHERE l.city_id=? AND s.active=1 AND l.units>0 AND s.start_ms>? AND EXISTS (
        SELECT 1 FROM grant_scope g WHERE g.role='provider' AND g.actor_id=s.provider_id AND g.city_id=l.city_id AND g.org_id=l.org_id)`, city, now()))
    const expectedReport = target === 'open'
      ? rehearsed(policy) && Boolean(get("SELECT 1 FROM city_rollout_event WHERE city_id=? AND action='invite_rehearsal' AND policy_version=?", city, policy.policy_version))
      : Boolean(policy.evidence)
    return [
      { label: 'Coverage zone and enabled categories', passed: Boolean(c.zone && (policy.products || policy.services)) },
      { label: 'Scoped support owner and published support hours', passed: Boolean(policy.support_hours && has(policy.support_owner, 'operator', city)) },
      { label: 'Approved distributor with available product stock', passed: product },
      { label: 'Approved provider with a future appointment', passed: services },
      { label: 'Two finance actors for payment and payout review', passed: number("SELECT count(DISTINCT actor_id) AS total FROM grant_scope WHERE city_id=? AND role='finance'", city) >= 2 },
      { label: 'Trust reviewer for service incidents', passed: !policy.services || Boolean(get('SELECT 1 FROM service_trust_scope WHERE city_id=?', city)) },
      { label: 'Invited customer in this city', passed: target !== 'invite' || Boolean(get(`SELECT 1 FROM city_invite i JOIN grant_scope g
          ON g.actor_id=i.actor_id AND g.city_id=i.city_id AND g.role='customer' WHERE i.city_id=?`, city)) },
      { label: target === 'open' ? 'Invite rehearsal evidence for this policy version' : 'Preflight rehearsal reference recorded', passed: expectedReport },
    ]
  }

  function gate(actor, city, kind) {
    const p = settings(city)
    if (!p) return
    if (!['invite','open'].includes(p.mode) || (kind === 'product' ? !p.products : !p.services)) fail(409, 'New intake is paused for this city or category.')
    if (p.mode === 'invite' && !get('SELECT 1 FROM city_invite WHERE city_id=? AND actor_id=?', city, actor)) fail(403, 'This city is available to invited customers only.')
  }

  function command(actor, fields) {
    const city = fields.city ?? ''
    return transaction(() => {
      const p = settings(city)
      if (!p) fail(404, 'City rollout not found.')
      const operator = has(actor, 'operator', city)
      const approve = fields.action === 'approve_rollout'
      if (approve ? !checker(actor, city) : !operator) fail(403, 'This rollout action requires a different city role.')
      let detail = ''
      const action = fields.action
      if (action === 'save_policy') {
        if (!['closed','paused'].includes(p.mode)) fail(409, 'Pause intake before editing the policy.')
        if (!['0','1'].includes(fields.products) || !['0','1'].includes(fields.services) ||
            (fields.products === '0' && fields.services === '0')) fail(400, 'Enable at least one intake category.')
        const zone = text(fields.zone, 70)
        const hours = text(fields.hours, 100)
        const evidence = text(fields.evidence, 250)
        if (!has(fields.owner, 'operator', city)) fail(400, 'Choose a city-scoped support operator.')
        if (Number(fields.version) !== p.policy_version) fail(409, 'The policy changed. Reload before saving.')
        run('UPDATE city SET zone=? WHERE id=?', zone, city)
        run(`UPDATE city_rollout SET products=?,services=?,support_owner=?,support_hours=?,evidence=?,
          policy_version=policy_version+1,requested_mode=NULL,requested_by=NULL WHERE city_id=?`,
        Number(fields.products), Number(fields.services), fields.owner, hours, evidence, city)
        detail = JSON.stringify({ zone, products:fields.products, services:fields.services, supportOwner:fields.owner, hours, evidence })
      } else if (action === 'invite_customer' || action === 'remove_invite') {
        if (!has(fields.customer, 'customer', city)) fail(400, 'Choose a customer with access to this city.')
        const changed = action === 'invite_customer'
          ? run('INSERT OR IGNORE INTO city_invite VALUES (?,?)',city,fields.customer).changes
          : run('DELETE FROM city_invite WHERE city_id=? AND actor_id=?',city,fields.customer).changes
        if (!changed) return
        detail = fields.customer
      } else if (action === 'request_rollout') {
        const target = p.mode === 'invite' ? 'open' : 'invite'
        if (!['closed','paused','invite'].includes(p.mode) || p.requested_mode) fail(409, 'There is already a rollout request or the city is open.')
        if (!readiness(p,target).every(check => check.passed)) fail(409, 'Complete the city readiness checklist first.')
        run('UPDATE city_rollout SET requested_mode=?,requested_by=? WHERE city_id=?', target, actor, city)
        detail = target
      } else if (approve) {
        if (!p.requested_mode || p.requested_by === actor || !has(p.requested_by,'operator',city)) {
          fail(409, 'An independent reviewer must approve a request from a current city operator.')
        }
        if (!readiness(p,p.requested_mode).every(check => check.passed)) fail(409, 'City readiness changed. Review the checklist.')
        detail = p.requested_mode
        run('UPDATE city_rollout SET mode=requested_mode,requested_mode=NULL,requested_by=NULL WHERE city_id=?', city)
        run('UPDATE city SET enabled=1 WHERE id=?', city)
      } else if (action === 'pause') {
        if (!['invite','open'].includes(p.mode) && !p.requested_mode) fail(409, 'There is no active intake or pending request.')
        detail = text(fields.note,250)
        run("UPDATE city_rollout SET mode='paused',requested_mode=NULL,requested_by=NULL WHERE city_id=?",city)
        run('UPDATE city SET enabled=0 WHERE id=?', city)
      } else if (action === 'invite_rehearsal') {
        if (p.mode !== 'invite') fail(409, 'Invite-only intake must be active.')
        if (!rehearsed(p)) fail(409, 'Finish and reconcile an invite rehearsal for each enabled category.')
        detail = text(fields.note,250)
      } else fail(400, 'Unknown rollout action.')
      run('INSERT INTO city_rollout_event(city_id,actor_id,action,policy_version,detail) VALUES (?,?,?,?,?)',
        city, actor, action, settings(city).policy_version, detail)
    })
  }

  function forActor(actor) {
    return all(`SELECT r.*,c.name,c.zone,c.currency,c.timezone FROM city_rollout r JOIN city c ON c.id=r.city_id
      WHERE EXISTS(SELECT 1 FROM grant_scope g WHERE g.actor_id=? AND g.city_id=r.city_id AND g.role='operator')
      OR EXISTS(SELECT 1 FROM city_launch_reviewer k WHERE k.actor_id=? AND k.city_id=r.city_id) ORDER BY c.name`, actor, actor)
      .map(policy => {
        const city = policy.city_id
        const canOperate = has(actor,'operator',city)
        return {
          ...policy, canOperate, canApprove: checker(actor,city) && policy.requested_by !== actor,
          checks: readiness(policy, policy.requested_mode ?? (['invite','open'].includes(policy.mode) ? 'open' : 'invite')),
          operators: all(`SELECT a.id,a.name FROM actor a JOIN grant_scope g ON g.actor_id=a.id
            WHERE g.city_id=? AND g.role='operator' ORDER BY a.name`, city),
          customers: canOperate ? all(`SELECT a.id,a.name,EXISTS(SELECT 1 FROM city_invite i WHERE i.city_id=g.city_id AND i.actor_id=a.id) AS invited
            FROM actor a JOIN grant_scope g ON g.actor_id=a.id WHERE g.city_id=? AND g.role='customer' ORDER BY a.name`, city) : [],
          history: all(`SELECT e.action,e.policy_version,e.detail,e.created_at,a.name FROM city_rollout_event e
            JOIN actor a ON a.id=e.actor_id WHERE e.city_id=? ORDER BY e.id DESC LIMIT 12`, city),
        }
      })
  }

  return { settings, gate, command, forActor }
}
