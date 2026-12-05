/**
 * commission-pages.mjs · Finance screen for commission rules.
 *
 * Why: commission is now configuration (DEC-5), so finance needs to see which rules are active, propose a change
 *   and have a second person approve it, without a database editor.
 * Purpose: render the rule list, the decision buttons and the proposal form as server-side HTML.
 * Must never: decide anything (commission.mjs does); show a decide button to the person who proposed the rule.
 * Dependencies: helpers passed in by app.mjs. Consumers: app.mjs (GET /commission).
 * Position: presentation layer.
 */
import { randomUUID } from 'node:crypto'

const words = key => String(key).replaceAll('_', ' ')

export function commissionPages({ escape, form, date }) {
  const command = (session, action, label, controls, fields = {}) =>
    form('/commission-action', session, controls, label, { action, commandId: randomUUID(), ...fields })
  const select = (label, name, choices) => `<label>${label}<select name="${name}">${choices.map(([value, caption]) =>
    `<option value="${escape(value)}">${escape(caption)}</option>`).join('')}</select></label>`

  function render(session, record, choices) {
    const scope = rule => [rule.city_id ?? 'All cities', rule.org_id ?? 'all sellers', rule.category_name ?? 'all categories'].join(' · ')
    const rows = record.rules.map(rule => `<li><h2>${escape(words(rule.kind))} · ${escape(rule.rate)}</h2>
      <p>${escape(scope(rule))}</p><p>${escape(words(rule.state))} · proposed by ${escape(rule.proposed_by)}${rule.decided_by ? ' · decided by ' + escape(rule.decided_by) : ''}</p>
      <p>${escape(rule.reason)}</p>
      ${rule.can_decide ? command(session, 'approve_commission', 'Approve and activate', '', { rule: rule.id }) +
        command(session, 'reject_commission', 'Reject', '', { rule: rule.id }) : ''}
      ${rule.retire_requested_by ? `<p>Retirement requested by ${escape(rule.retire_requested_by)}: ${escape(rule.retire_reason)}</p>` : ''}
      ${rule.can_decide_retirement ? command(session, 'approve_retirement', 'Confirm retirement', '', { rule: rule.id }) +
        command(session, 'reject_retirement', 'Keep rule', '', { rule: rule.id }) : ''}
      ${rule.state === 'active' && !rule.retire_requested_by && (rule.city_id || rule.org_id || rule.category_id)
        ? command(session, 'retire_commission', 'Request retirement', '<label>Reason<input name="reason" required minlength="3" maxlength="200"></label>', { rule: rule.id }) : ''}</li>`).join('')
    const history = record.history.map(item => `<li>${escape(item.action)} · ${escape(item.actor_id)} · ${date(item.created_ms)}</li>`).join('')
    const proposal = command(session, 'propose_commission', 'Propose rule',
      select('Applies to', 'kind', [['product', 'Products'], ['service', 'Services']]) +
      select('City', 'city', [...(record.governsAllCities ? [['', 'All cities']] : []), ...record.cities.map(city => [city, city])]) +
      select('Seller or provider organisation', 'org', [['', 'All organisations'], ...choices.organizations.map(org => [org.id, org.name])]) +
      select('Category', 'category', [['', 'All categories'], ...choices.categories.map(item => [item.id, `${item.kind} · ${item.path}`])]) +
      '<label>Rate in percent (0–50, up to two decimals)<input name="rate" required inputmode="decimal" pattern="[0-9]{1,2}(\\.[0-9]{1,2})?"></label>' +
      '<label>Reason<input name="reason" required minlength="3" maxlength="200"></label>')
    return `<p class="intro">The most specific active rule applies: seller, then category, then city. A different finance
      person must approve a proposal. Orders keep the rate that applied when the customer committed.</p>
      <section><h2>Rules</h2><ul class="cards">${rows}</ul></section>
      <section><h2>Propose a rule</h2>${proposal}</section>
      ${history ? '<section><h2>Recent changes</h2><ol>' + history + '</ol></section>' : ''}`
  }

  return { render }
}
