/**
 * settings-pages.mjs · HTML for the platform settings screen (/settings) and the supplier workspace (/supplier).
 *
 * Why: platform admins and supplier staff need screens for the 0.10.0 commands without a database editor.
 * Purpose: render lists and forms that post idempotent commands to /settings-action and /supplier-action.
 * Must never: decide permissions (settings.mjs and suppliers.mjs enforce them); show secrets or passwords.
 * Dependencies: helpers passed in by app.mjs. Consumers: app.mjs (GET /settings, GET /supplier).
 * Position: presentation layer.
 */
import { randomUUID } from 'node:crypto'

const words = key => String(key ?? '').replaceAll('_', ' ')

import { taxPages } from './tax-pages.mjs'

export function settingsPages({ escape, form, money, date }) {
  const taxView = taxPages({ escape, form, money, date })
  const select = (label, name, choices, required = true) => `<label>${label}<select name="${name}"${required ? ' required' : ''}>${choices.map(([value, caption]) =>
    `<option value="${escape(value)}">${escape(caption)}</option>`).join('')}</select></label>`
  const input = (label, name, attributes = '') => `<label>${label}<input name="${name}" required ${attributes}></label>`
  const number = (label, name, value, min, max) =>
    `<label>${label}<input name="${name}" type="number" required min="${min}" max="${max}" value="${escape(value)}"></label>`
  const codeInput = label => input(label, 'id', 'maxlength="50" pattern="[a-z0-9][a-z0-9-]*"')

  function settings(session, record) {
    const act = (action, label, controls, fields = {}) =>
      form('/settings-action', session, controls, label, { action, commandId: randomUUID(), ...fields })
    const cities = record.cities.map(city => [city.id, city.name])
    const orgs = record.organisations.map(org => [org.id, `${org.name} (${org.capabilities.join(', ') || 'no capability'})`])
    const categoryRows = record.categories.map(item => `<li>${escape(item.kind)} · ${escape(item.name)} <code>${escape(item.id)}</code>
      ${item.parent_id ? ' · under ' + escape(item.parent_id) : ''} · ${item.active ? 'active' : 'inactive'}
      ${act('set_category', item.active ? 'Deactivate' : 'Activate', '', { id: item.id, active: item.active ? '0' : '1' })}</li>`).join('')
    const orgRows = record.organisations.map(org => `<li><h3>${escape(org.name)} <code>${escape(org.id)}</code></h3>
      <p>${org.capabilities.map(words).join(', ') || 'No capability'} · ${org.approved ? 'approved' : 'awaiting city approval'}</p>
      ${['supplier', 'distributor', 'service'].map(capability => org.capabilities.includes(capability)
        ? act('set_capability', 'Remove ' + capability, '', { org: org.id, capability, enabled: '0' })
        : act('set_capability', 'Add ' + capability, '', { org: org.id, capability, enabled: '1' })).join('')}</li>`).join('')
    const roleText = row => [words(row.role), row.city_id, row.org_id].filter(Boolean).join(' · ')
    const personRows = record.people.map(person => `<li><h3>${escape(person.name)} <code>${escape(person.id)}</code></h3>
      <ul>${person.roles.map(row => `<li>${escape(roleText(row))}
        ${act('revoke_role', 'Revoke', '', { person: person.id, role: row.role, city: row.city_id, org: row.org_id })}</li>`).join('') || '<li>No roles</li>'}</ul></li>`).join('')
    const history = record.history.map(item => `<li>${escape(words(item.action))} · ${escape(item.subject)} · by ${escape(item.actor_id)}
      · ${date(item.created_ms)}</li>`).join('')
    return `<p class="intro">Changes here apply immediately and are recorded in the settings history. New distributors and
      service professionals still need a city operator to approve their application before customers see them.
      Give a new person a login with <code>getitall account provision PERSON LOGIN</code> on the server.</p>
      <section><h2>Add a person</h2>${act('create_person', 'Add person', codeInput('Person code (used for login set-up)') +
        input('Display name', 'name', 'maxlength="80"'))}</section>
      <section><h2>Give a role</h2>${act('grant_role', 'Give role',
        select('Person', 'person', record.people.map(person => [person.id, `${person.name} (${person.id})`])) +
        select('Role', 'role', record.roles.map(role => [role, words(role)])) +
        select('City (customer, distributor, provider, operator, finance)', 'city', [['', 'No city'], ...cities], false) +
        select('Organisation (distributor, provider, supplier)', 'org', [['', 'No organisation'], ...orgs], false))}</section>
      <section><h2>People and roles</h2><ul class="cards">${personRows}</ul></section>
      <section><h2>Add an organisation</h2>${act('create_org', 'Add organisation', codeInput('Organisation code') +
        input('Name', 'name', 'maxlength="80"') +
        ['supplier', 'distributor', 'service'].map(item => `<label><input type="checkbox" name="${item}" value="1"> ${item}</label>`).join(''))}</section>
      <section><h2>Organisations</h2><ul class="cards">${orgRows}</ul></section>
      <section><h2>Service levels (promise times per city)</h2>
        <p>Used for the operations control tower and late flags. Orders keep the times in force when they were paid.</p>
        <ul class="cards">${record.cities.map(city => `<li><h3>${escape(city.name)}</h3>${act('set_service_level', 'Save service levels',
          number('Distributor accepts an order within (minutes)', 'accept_minutes', city.level.accept_minutes, 5, 1440) +
          number('Order dispatched within (hours)', 'dispatch_hours', city.level.dispatch_hours, 1, 168) +
          number('Professional assigned at least (minutes before the visit)', 'assign_lead_minutes', city.level.assign_lead_minutes, 15, 2880) +
          number('Professional arrives within (minutes after the start)', 'arrival_grace_minutes', city.level.arrival_grace_minutes, 0, 120),
          { city: city.id })}</li>`).join('')}</ul></section>
      <section><h2>Add a category</h2>${act('add_category', 'Add category', select('Kind', 'kind', [['product', 'Product'], ['service', 'Service']]) +
        codeInput('Category code') + input('Name', 'name', 'maxlength="80"') +
        select('Parent (same kind)', 'parent', [['', 'Top level'], ...record.categories.map(item => [item.id, `${item.kind} · ${item.name}`])], false) +
        '<label>Position (0–999, lower shows first)<input name="position" type="number" min="0" max="999" value="50"></label>')}</section>
      <section><h2>Categories</h2><ul>${categoryRows}</ul></section>
      ${taxView.settingsSection(session, record.tax)}
      ${history ? '<section><h2>Settings history</h2><ol>' + history + '</ol></section>' : ''}`
  }

  function supplier(session, record) {
    const act = (action, label, controls, fields) =>
      form('/supplier-action', session, controls, label, { action, commandId: randomUUID(), ...fields })
    const categories = record.categories.map(item => [item.id, item.path])
    return record.organisations.map(org => {
      const fields = { org: org.id }
      const products = org.products.map(product => `<li><h3>${escape(product.name)}</h3>
        <p>${escape(product.category)}${product.brand ? ' · ' + escape(product.brand) : ''}</p>
        <ul>${product.skus.map(sku => `<li><strong>${escape(sku.code)}</strong> · ${escape(sku.label)}
          ${sku.offers.length ? '<ul>' + sku.offers.map(offer => `<li>${escape(offer.distributor)} · ${escape(offer.city_id)} ·
            ${money(offer.price, offer.currency)} · stock ${offer.units} · sold ${offer.sold}${offer.published ? '' : ' · hidden'}</li>`).join('') + '</ul>'
            : ' · not offered by any distributor yet'}</li>`).join('')}</ul>
        ${act('supplier_add_sku', 'Add SKU', input('SKU code', 'code', 'maxlength="64" pattern="[A-Za-z0-9._-]+"') +
          '<label>Options, for example Colour=Black; Size=M<input name="options" maxlength="200"></label>', { ...fields, product: product.id })}</li>`).join('')
      const authorised = new Map(org.authorisations.map(item => [item.id, item]))
      const distributors = record.distributors.filter(item => item.id !== org.id).map(item => {
        const current = authorised.get(item.id)?.state
        return `<li>${escape(item.name)} · ${current === 'active' ? 'authorised' : current === 'revoked' ? 'revoked' : 'not authorised'}
          ${current === 'active' ? act('revoke_distributor', 'Revoke', '', { ...fields, distributor: item.id })
            : act('authorise_distributor', 'Authorise', '', { ...fields, distributor: item.id })}</li>`
      }).join('')
      const history = org.history.map(item => `<li>${escape(words(item.action))} · ${escape(item.actor_id)} · ${date(item.created_ms)}</li>`).join('')
      return `<section><h2>${escape(org.name)}</h2>
        <h3>Products and where they sell</h3>${products ? '<ul class="cards">' + products + '</ul>' : '<p>No products yet.</p>'}
        <h3>Create a product</h3>${act('supplier_create_product', 'Create product', input('Product name', 'name', 'maxlength="80"') +
          input('Description', 'note', 'maxlength="200"') + '<label>Brand (optional)<input name="brand" maxlength="60"></label>' +
          select('Category', 'category', categories), fields)}
        <h3>Distributors allowed to sell your products</h3><ul>${distributors || '<li>No distributor organisations yet.</li>'}</ul>
        ${history ? '<h3>Recent changes</h3><ol>' + history + '</ol>' : ''}</section>`
    }).join('')
  }

  return { settings, supplier }
}
