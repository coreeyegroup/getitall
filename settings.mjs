/**
 * settings.mjs · Platform settings: categories, organisations, people and their roles.
 *
 * Why: up to 0.9.0 every category, organisation, person and role came from seed SQL, so onboarding a new distributor,
 *   service provider or customer for the pilot city needed a developer and a database edit (blueprint, DEC-12).
 * Purpose: let a platform administrator make these changes from a screen, with every change idempotent and audited.
 * Responsibilities: platform_admin checks; commands add_category, set_category, create_org, set_capability,
 *   create_person, grant_role, revoke_role, set_service_level (city promise times, DEC-14);
 *   set_tax_rule, set_city_tax_state, set_tax_profile (GST settings, DEC-19); the settings read model. Granting distributor or provider creates the
 *   draft review the city operator must still approve, so settings never bypasses onboarding review.
 * Must never: approve a seller or provider review (city operators do); delete a category or organisation (deactivate
 *   instead); let anyone who is not a platform admin change settings; remove the last platform admin; rewrite or delete
 *   settings_event rows; touch passwords or logins (account-cli.mjs owns those).
 * Dependencies: store helpers, catalogue.mjs (category reads). Consumers: store.mjs, app.mjs.
 * Position: domain module "settings".
 */
import { createHash } from 'node:crypto'

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const slug = /^[a-z0-9][a-z0-9-]{0,49}$/
const capabilities = ['supplier', 'distributor', 'service']
// Role offered on the settings screen -> how it is stored.
export const SETTINGS_ROLES = {
  customer: { city: true, org: null },
  distributor: { city: true, org: 'distributor', grant: 'seller' },
  provider: { city: true, org: 'service', grant: 'provider' },
  operator: { city: true, org: null },
  finance: { city: true, org: null },
  supplier: { city: false, org: 'supplier' },
  platform_admin: { city: false, org: null },
}

export function createSettings({ get, all, run, transaction, fail, now, catalogue, fulfilment, taxes }) {
  const isAdmin = actor => Boolean(actor && get('SELECT 1 FROM platform_admin WHERE actor_id=?', actor))
  const audit = (actor, action, subject, detail) =>
    run('INSERT INTO settings_event(actor_id,action,subject,detail,created_ms) VALUES (?,?,?,?,?)',
      actor, action, subject, JSON.stringify(detail), now())
  const id = (value, what) => {
    const result = (value ?? '').trim()
    if (!slug.test(result)) fail(400, `${what}: 1–50 lowercase letters, digits or dashes.`)
    return result
  }
  const name = (value, max = 80) => {
    const result = (value ?? '').trim()
    if (!result || result.length > max) fail(400, `Enter a name of 1–${max} characters.`)
    return result
  }
  const flag = value => {
    if (value !== '0' && value !== '1') fail(400, 'Choose on or off.')
    return Number(value)
  }

  // Revoking matches the stored role only, so a role stays removable after its organisation lost the capability.
  function revokeShape(fields) {
    const role = fields.role ?? ''
    const shape = SETTINGS_ROLES[role]
    if (!shape) fail(400, 'Choose a role.')
    return { role, shape, person: fields.person ?? '', city: shape.city ? fields.city ?? '' : '', org: shape.org ? fields.org ?? '' : '' }
  }

  function grantShape(fields) {
    const role = fields.role ?? ''
    const shape = SETTINGS_ROLES[role]
    if (!shape) fail(400, 'Choose a role.')
    const person = fields.person ?? ''
    if (!get('SELECT 1 FROM actor WHERE id=?', person)) fail(404, 'Person not found.')
    const city = shape.city ? fields.city ?? '' : ''
    if (shape.city && !get('SELECT 1 FROM city WHERE id=?', city)) fail(400, 'Choose a city for this role.')
    const org = shape.org ? fields.org ?? '' : ''
    if (shape.org && !get('SELECT 1 FROM organization_capability WHERE org_id=? AND capability=?', org, shape.org)) {
      fail(400, `Choose an organisation with the ${shape.org} capability.`)
    }
    return { role, shape, person, city, org }
  }

  const actions = {
    // GST settings (DEC-19): versioned in taxes.mjs; issued documents keep the values they were issued with.
    ...Object.fromEntries(['set_tax_rule', 'set_city_tax_state', 'set_tax_profile', 'set_invoice_model'].map(name => [name, (actor, fields) => {
      audit(actor, name, fields.category ?? fields.city ?? 'platform', taxes.actions[name](actor, fields))
    }])),
    // Promise times per city (DEC-14). Apply to orders paid and visits checked after the change.
    set_service_level(actor, fields) {
      const values = fulfilment.setServiceLevel(actor, fields.city, fields)
      audit(actor, 'set_service_level', fields.city, values)
    },
    add_category(actor, fields) {
      const kind = fields.kind
      if (!['product', 'service'].includes(kind)) fail(400, 'Choose product or service.')
      const category = id(fields.id, 'Category code')
      if (catalogue.category(category)) fail(409, 'A category with that code already exists.')
      const parent = fields.parent || null
      if (parent && catalogue.category(parent)?.kind !== kind) fail(400, 'The parent must be a category of the same kind.')
      const position = Number(fields.position || 50)
      if (!Number.isSafeInteger(position) || position < 0 || position > 999) fail(400, 'Position: a whole number from 0 to 999.')
      run('INSERT INTO category(id,parent_id,kind,name,position) VALUES (?,?,?,?,?)', category, parent, kind, name(fields.name), position)
      audit(actor, 'add_category', category, { kind, parent, name: fields.name.trim(), position })
    },
    set_category(actor, fields) {
      const found = catalogue.category(fields.id)
      if (!found) fail(404, 'Category not found.')
      const active = flag(fields.active)
      if (found.active === active) fail(409, 'The category already has that status.')
      run('UPDATE category SET active=? WHERE id=?', active, found.id)
      audit(actor, active ? 'activate_category' : 'deactivate_category', found.id, {})
    },
    create_org(actor, fields) {
      const org = id(fields.id, 'Organisation code')
      if (get('SELECT 1 FROM organization WHERE id=?', org)) fail(409, 'An organisation with that code already exists.')
      const chosen = capabilities.filter(item => fields[item] === '1')
      if (!chosen.length) fail(400, 'Choose at least one capability: supplier, distributor or service.')
      // Distributors and service organisations become visible to customers only after a city operator approves them.
      run('INSERT INTO organization VALUES (?,?,?)', org, name(fields.name), chosen.every(item => item === 'supplier') ? 1 : 0)
      for (const item of chosen) run('INSERT INTO organization_capability VALUES (?,?)', org, item)
      audit(actor, 'create_org', org, { name: fields.name.trim(), capabilities: chosen })
    },
    set_capability(actor, fields) {
      const org = fields.org ?? ''
      if (!get('SELECT 1 FROM organization WHERE id=?', org)) fail(404, 'Organisation not found.')
      if (!capabilities.includes(fields.capability)) fail(400, 'Choose a capability.')
      const on = flag(fields.enabled)
      const changed = on
        ? run('INSERT OR IGNORE INTO organization_capability VALUES (?,?)', org, fields.capability).changes
        : run('DELETE FROM organization_capability WHERE org_id=? AND capability=?', org, fields.capability).changes
      if (!changed) fail(409, 'The organisation already has that setting.')
      audit(actor, on ? 'add_capability' : 'remove_capability', org, { capability: fields.capability })
    },
    create_person(actor, fields) {
      const person = id(fields.id, 'Person code')
      if (get('SELECT 1 FROM actor WHERE id=?', person)) fail(409, 'A person with that code already exists.')
      run('INSERT INTO actor VALUES (?,?)', person, name(fields.name))
      audit(actor, 'create_person', person, { name: fields.name.trim() })
    },
    grant_role(actor, fields) {
      const { role, shape, person, city, org } = grantShape(fields)
      let changed
      if (role === 'supplier') changed = run('INSERT OR IGNORE INTO supplier_member VALUES (?,?)', person, org).changes
      else if (role === 'platform_admin') changed = run('INSERT OR IGNORE INTO platform_admin VALUES (?)', person).changes
      else changed = run('INSERT OR IGNORE INTO grant_scope VALUES (?,?,?,?)', person, shape.grant ?? role, city, org).changes
      if (!changed) fail(409, 'This person already has that role.')
      // Onboarding review stays with the city operator: settings only opens a draft application.
      if (role === 'distributor') run("INSERT OR IGNORE INTO seller_review(city_id,org_id,state) VALUES (?,?,'draft')", city, org)
      if (role === 'provider') {
        run("INSERT OR IGNORE INTO service_provider_review(actor_id,city_id,org_id,state) VALUES (?,?,?,'draft')", person, city, org)
      }
      audit(actor, 'grant_role', person, { role, city, org })
    },
    revoke_role(actor, fields) {
      const { role, shape, person, city, org } = revokeShape(fields)
      let changed
      if (role === 'supplier') changed = run('DELETE FROM supplier_member WHERE actor_id=? AND org_id=?', person, org).changes
      else if (role === 'platform_admin') {
        if (get('SELECT count(*) AS n FROM platform_admin').n <= 1 && isAdmin(person)) fail(409, 'Keep at least one platform admin.')
        changed = run('DELETE FROM platform_admin WHERE actor_id=?', person).changes
      } else {
        changed = run('DELETE FROM grant_scope WHERE actor_id=? AND role=? AND city_id=? AND org_id=?', person, shape.grant ?? role, city, org).changes
      }
      if (!changed) fail(409, 'This person does not have that role.')
      audit(actor, 'revoke_role', person, { role, city, org })
    },
  }

  function command(actor, { commandId, csrf, ...fields }) {
    if (!idPattern.test(commandId ?? '')) fail(400, 'Settings command reference is invalid.')
    const hash = createHash('sha256').update(JSON.stringify(Object.entries(fields).sort())).digest('hex')
    return transaction(() => {
      if (!isAdmin(actor)) fail(403, 'Platform admin access required.')
      const previous = get('SELECT hash,location FROM settings_command WHERE actor_id=? AND id=?', actor, commandId)
      if (previous) {
        if (previous.hash !== hash) fail(409, 'Settings command reference has already been used.')
        return previous.location
      }
      if (!Object.hasOwn(actions, fields.action ?? '')) fail(400, 'Unknown settings action.')
      actions[fields.action](actor, fields)
      const location = '/settings'
      run('INSERT INTO settings_command VALUES (?,?,?,?)', actor, commandId, hash, location)
      return location
    })
  }

  function view(actor) {
    if (!isAdmin(actor)) fail(403, 'Platform admin access required.')
    const roleRows = all(`SELECT actor_id, CASE role WHEN 'seller' THEN 'distributor' ELSE role END AS role, city_id, org_id FROM grant_scope
      UNION ALL SELECT actor_id, 'supplier', '', org_id FROM supplier_member
      UNION ALL SELECT actor_id, 'platform_admin', '', '' FROM platform_admin ORDER BY 1, 2, 3, 4`)
    const byActor = Map.groupBy(roleRows, row => row.actor_id)
    return {
      roles: Object.keys(SETTINGS_ROLES),
      cities: all('SELECT id, name, enabled FROM city ORDER BY id').map(city => ({ ...city, level: fulfilment.serviceLevel(city.id) })),
      categories: all('SELECT * FROM category ORDER BY kind, position, name'),
      organisations: all(`SELECT o.*, coalesce((SELECT group_concat(capability, ',') FROM
        (SELECT capability FROM organization_capability c WHERE c.org_id=o.id ORDER BY capability)), '') AS capabilities
        FROM organization o ORDER BY o.name`).map(row => ({ ...row, capabilities: row.capabilities ? row.capabilities.split(',') : [] })),
      people: all('SELECT id, name FROM actor ORDER BY id').map(row => ({ ...row, roles: byActor.get(row.id) ?? [] })),
      tax: taxes.settingsView(),
      history: all('SELECT actor_id, action, subject, detail, created_ms FROM settings_event ORDER BY id DESC LIMIT 30'),
    }
  }

  return { isAdmin, command, view }
}
