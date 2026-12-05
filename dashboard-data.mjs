/**
 * dashboard-data.mjs · Read models for the admin, distributor, provider and customer dashboards.
 *
 * Purpose: Choose which dashboards an actor may see and assemble scoped figures.
 * Must never: write to the database.
 * Dependencies: store helpers, rollout.mjs. Consumers: store.mjs, app.mjs.
 */
const eligible = {
  admin: ['operator','finance','trust','launch'],
  distributor: ['seller'],
  provider: ['provider'],
  customer: ['customer'],
}

const cityMembership = `SELECT city_id,role,org_id FROM grant_scope WHERE actor_id=$actor
 UNION ALL SELECT city_id,'trust','' FROM service_trust_scope WHERE actor_id=$actor
 UNION ALL SELECT city_id,'launch','' FROM city_launch_reviewer WHERE actor_id=$actor`

export function createDashboards({ all, rollout, fail }) {
  function choices(actor) {
    const roles = new Set(all(`SELECT DISTINCT role FROM (${cityMembership})`, { actor }).map(row => row.role))
    return Object.keys(eligible).filter(persona => eligible[persona].some(role => roles.has(role)))
  }
  function read(actor, persona, city) {
    if (!Object.hasOwn(eligible,persona) || !choices(actor).includes(persona)) fail(403, 'This dashboard requires a different account role.')
    const roles = eligible[persona].map(role => "'" + role + "'").join(',')
    const params = { actor }
    const cities = all(`WITH scope AS (${cityMembership}) SELECT c.id,c.name,c.enabled,MAX(scope.role='operator') AS canOperate,
      EXISTS(SELECT 1 FROM city_rollout r WHERE r.city_id=c.id) AS managed
      FROM scope JOIN city c ON c.id=scope.city_id WHERE scope.role IN (${roles}) GROUP BY c.id ORDER BY c.name`, params)
    if (city && !cities.some(entry => entry.id === city)) fail(404, 'This city is outside your dashboard scope.')
    const scoped = `WITH scope AS (SELECT * FROM (${cityMembership}) WHERE role IN (${roles}) AND ($city='' OR city_id=$city))`
    const data = { actor, city }
    const product = all(`${scoped} SELECT o.id,o.city_id,c.name AS city,o.state,o.amount,o.currency,
      (SELECT l.name FROM product_line l WHERE l.order_id=o.id ORDER BY l.rowid LIMIT 1) AS title,
      p.state AS payout,
      (SELECT count(*) FROM product_case pc WHERE pc.order_id=o.id AND pc.state='open') AS issues,
      (SELECT count(*) FROM product_return pr JOIN product_line pl ON pl.id=pr.line_id
         WHERE pl.order_id=o.id AND pr.state IN ('requested','received')) AS returns,
      'product' AS kind,'/product-orders/' || o.id AS href
      FROM product_order o JOIN city c ON c.id=o.city_id LEFT JOIN product_payout p ON p.order_id=o.id
      WHERE EXISTS(SELECT 1 FROM scope s WHERE s.city_id=o.city_id AND
        (s.role IN ('operator','finance') OR (s.role='seller' AND s.org_id=o.org_id)
          OR (s.role='customer' AND o.customer_id=$actor)))
      ORDER BY issues DESC,returns DESC,o.rowid DESC LIMIT 60`, data)
    const services = all(`${scoped} SELECT b.id,b.city_id,c.name AS city,b.state,b.amount,b.currency,l.name AS title,sl.start_ms,
      p.state AS payout,
      (SELECT count(*) FROM service_issue i WHERE i.booking_id=b.id AND i.state='open') AS issues,
      EXISTS(SELECT 1 FROM service_issue i WHERE i.booking_id=b.id AND i.kind='safety' AND i.state='open') AS safety,
      'service' AS kind,'/service-bookings/' || b.id AS href
      FROM service_booking b JOIN city c ON c.id=b.city_id JOIN listing l ON l.id=b.slot_id
      JOIN service_slot sl ON sl.listing_id=b.slot_id LEFT JOIN service_payout p ON p.booking_id=b.id
      WHERE EXISTS(SELECT 1 FROM scope s WHERE s.city_id=b.city_id AND (s.role IN ('operator','finance')
        OR (s.role='provider' AND s.org_id=b.org_id AND b.assigned_to=$actor)
        OR (s.role='customer' AND b.customer_id=$actor)
        OR (s.role='trust' AND EXISTS (SELECT 1 FROM service_issue i WHERE i.booking_id=b.id AND i.kind='safety'))))
      ORDER BY safety DESC,issues DESC,b.rowid DESC LIMIT 60`, data)
    const legacy = all(`${scoped} SELECT a.id,a.city_id,c.name AS city,a.state,a.amount,a.currency,a.description AS title,
      a.kind,'/activity/' || a.id AS href
      FROM sale a JOIN city c ON c.id=a.city_id
      WHERE EXISTS(SELECT 1 FROM scope s WHERE s.city_id=a.city_id AND (s.role IN ('operator','finance')
        OR (s.role='seller' AND a.kind='product' AND a.org_id=s.org_id)
        OR (s.role='provider' AND a.kind='service' AND a.assignee=$actor AND a.org_id=s.org_id)
        OR (s.role='customer' AND a.customer_id=$actor)))
      ORDER BY a.rowid DESC LIMIT 30`, data)
    const inventory = persona === 'distributor' ? all(`${scoped} SELECT l.id,l.name,l.units,l.city_id,c.name AS city,l.published
      FROM listing l JOIN city c ON c.id=l.city_id WHERE l.kind='product' AND EXISTS (
        SELECT 1 FROM scope s WHERE s.city_id=l.city_id AND s.org_id=l.org_id AND s.role='seller')
      ORDER BY l.units,l.name LIMIT 60`, data) : []
    const upcoming = persona === 'provider' ? all(`${scoped} SELECT s.listing_id,l.name,s.start_ms,l.units,c.name AS city
      FROM service_slot s JOIN listing l ON l.id=s.listing_id JOIN city c ON c.id=l.city_id
      WHERE s.provider_id=$actor AND s.active=1 AND s.end_ms>unixepoch('now')*1000 AND EXISTS (
        SELECT 1 FROM scope g WHERE g.city_id=l.city_id AND g.org_id=l.org_id AND g.role='provider')
      ORDER BY s.start_ms LIMIT 60`, data) : []
    const duties = persona === 'admin' ? [...new Set(all(`SELECT DISTINCT role FROM (${cityMembership})
      WHERE ($city='' OR city_id=$city)`, data).map(row => row.role))] : []
    const approvals = persona === 'admin' ? all(`${scoped}
      SELECT 'Distributor' AS kind,o.name,c.name AS city,'/product-desk' AS href FROM seller_review r
      JOIN organization o ON o.id=r.org_id JOIN city c ON c.id=r.city_id
      WHERE r.state='submitted' AND EXISTS(SELECT 1 FROM scope s WHERE s.city_id=r.city_id AND s.role='operator')
      UNION ALL
      SELECT 'Service provider',a.name,c.name,'/service-desk' FROM service_provider_review r
      JOIN actor a ON a.id=r.actor_id JOIN city c ON c.id=r.city_id
      WHERE r.state='submitted' AND EXISTS(SELECT 1 FROM scope s WHERE s.city_id=r.city_id AND s.role='operator') LIMIT 40`, data) : []
    return { persona, city, cities, displayedCities: cities.filter(c => !city || c.id === city), duties, product, services, legacy, inventory, upcoming, approvals,
      rollouts: persona === 'admin' ? rollout.forActor(actor).filter(item => !city || item.city_id === city) : [] }
  }
  return { choices, read }
}
