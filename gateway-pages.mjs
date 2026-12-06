/**
 * gateway-pages.mjs · HTML for payment providers (/payments-setup): providers and what they can do, routing per
 *   city and category, open provider attempts, webhooks, split settlement and reconciliation.
 *
 * Why: admins choose and switch providers without code (DEC-23); operators resolve unknown attempts and rehearse
 *   webhooks; finance reconciles each provider's daily report (G-07, DEC-24, DEC-25).
 * Purpose: one page, with forms shown only to the people allowed to use them.
 * Must never: decide permissions or move money (gateways.mjs does); show a secret value (only where it comes from).
 * Dependencies: helpers passed in by app.mjs. Consumers: app.mjs.
 * Position: presentation layer.
 */
import { randomUUID } from 'node:crypto'

const STATE_TEXT = { created: 'waiting for the customer', failed: 'refused (definite)', unknown: 'no answer: check before retrying',
  captured: 'paid', abandoned: 'closed after check' }
const BREAK_TEXT = { missing_at_provider: 'We recorded it; the provider did not', unexpected_at_provider: 'The provider reported it; we did not',
  amount_mismatch: 'Amounts differ' }
const CAPABILITY_TEXT = { split_at_order: 'split when the order is created', split_after_capture: 'split after payment',
  hold_and_release: 'hold and release', transfer_reversal: 'reverse a transfer', partial_refund: 'partial refunds', upi: 'UPI', cards: 'cards',
  netbanking: 'net banking', wallets: 'wallets', emi: 'EMI', routes_across_gateways: 'routes across gateways', bank_payout_file: 'bank payout file' }

export function gatewayPages({ escape, form, money, date }) {
  function view(session, record) {
    const act = (action, label, controls, fields = {}) => form('/payments-action', session, controls, label, { action, commandId: randomUUID(), ...fields })
    const name = id => record.providers.find(item => item.id === id)?.name ?? id
    const cityName = id => id ? record.cities.find(item => item.id === id)?.name ?? id : 'Any city'
    const categoryName = id => id ? record.categories.find(item => item.id === id)?.name ?? id : 'Any category'
    const options = (list, empty) => (empty ? `<option value="">${empty}</option>` : '') + list.map(item => `<option value="${escape(item.id)}">${escape(item.name)}</option>`).join('')

    const providers = record.providers.map(item => `<tr><td><strong>${escape(item.name)}</strong><br><code>${escape(item.id)}</code></td>
      <td>${escape(item.kind)}</td>
      <td>${Object.entries(item.capabilities).filter(([, on]) => on).map(([key]) => escape(CAPABILITY_TEXT[key] ?? key)).join(', ')}</td>
      <td>${escape(item.webhook)}${item.secret_variable ? `<br>Secret: ${escape(item.secret)} (<code>${escape(item.secret_variable)}</code>)` : ''}</td>
      <td>${item.id === 'simulator' ? 'always up' : escape(item.health)}${record.admin && item.id !== 'simulator' ? act('set_health', 'Set',
        `<label>Sandbox behaviour<select name="state"><option value="up">up</option><option value="down">down (refuses)</option><option value="timeout">timeout (no answer)</option></select></label>`,
        { provider: item.id }) : ''}</td></tr>`).join('')

    const routeRow = route => `<tr><td>${escape(cityName(route.city_id))}</td><td>${escape(categoryName(route.category_id))}</td>
      <td>${route.providers.map((id, index) => `${index ? 'then ' : ''}${escape(name(id))}`).join(', ')}</td>
      <td>${route.split_mode === 'on_capture' ? 'at capture, held until payout approval' : 'after delivery, at payout approval'}</td>
      <td>${route.active ? 'active' : 'withdrawn'}</td><td>${escape(route.note ?? '')}</td></tr>`
    const routes = [...record.routes.map(routeRow), routeRow({ ...record.default_route, note: 'Built-in default when no route matches' })].join('')
    const routeForm = record.admin ? `<h3>Set a route</h3><p>The most specific route wins: city and category, then category, then city, then everywhere.
      A new route replaces the previous one for the same scope; the history is kept.</p>${act('set_route', 'Save route',
      `<label>City<select name="city">${options(record.cities, 'Any city')}</select></label>
      <label>Category<select name="category">${options(record.categories, 'Any category')}</select></label>
      <label>Providers in order (first is primary, the rest are failover)<input name="providers" required maxlength="200"
        placeholder="razorpay_route,cashfree_split,simulator"></label>
      <label>Partner's share sent<select name="split_mode"><option value="after_delivery">after delivery, at payout approval</option>
        <option value="on_capture">at capture, held until payout approval</option></select></label>
      <label>Status<select name="active"><option value="1">active</option><option value="0">withdrawn</option></select></label>
      <label>Note<input name="note" maxlength="200"></label>`)}` : ''

    const open = record.open.map(item => `<li>${item.subject_kind === 'product_order' ? 'Order' : 'Booking'}
      <a href="/${item.subject_kind === 'product_order' ? 'product-orders' : 'service-bookings'}/${escape(item.subject_id)}">${escape(item.subject_id.slice(0, 8))}</a>
      · ${money(item.amount, item.currency)} · ${escape(name(item.provider))} · ${escape(STATE_TEXT[item.state])}
      ${item.state === 'unknown' ? act('resolve_attempt', 'Record', `<label>The provider confirmed<select name="outcome">
        <option value="not_created">no payment was created (try the next provider)</option><option value="created">the payment exists (keep this provider)</option></select></label>
        <label>How you checked<input name="reason" required maxlength="200"></label>`, { attempt: item.id }) : ''}
      ${item.state === 'created' && item.provider !== 'simulator' ? act('simulate_webhook', 'Send signed "paid" webhook', '', { kind: item.subject_kind, subject: item.subject_id, type: 'captured' })
        + act('simulate_webhook', 'Send signed "failed" webhook', '', { kind: item.subject_kind, subject: item.subject_id, type: 'failed' }) : ''}</li>`).join('')

    const attempts = record.attempts.map(item => `<li>${date(item.updated_ms)} · ${escape(item.subject_id.slice(0, 8))} · try ${item.seq} ·
      ${escape(name(item.provider))} · ${escape(STATE_TEXT[item.state])}${item.provider_ref ? ' · ' + escape(item.provider_ref) : ''}${item.reason ? ' · ' + escape(item.reason) : ''}</li>`).join('')
    const webhooks = record.webhooks.map(item => `<li>${date(item.received_ms)} · ${escape(name(item.provider))} · ${escape(item.type)} ·
      ${escape(item.outcome)}${item.provider_ref ? ' · ' + escape(item.provider_ref) : ''}</li>`).join('')
    const splits = record.instructions.map(item => `<tr><td>${escape(item.subject_id.slice(0, 8))}</td><td>${escape(name(item.provider))}</td>
      <td>${escape(item.recipient)}</td><td>${money(item.amount, 'INR')}</td><td>${money(item.tcs, 'INR')} / ${money(item.tds, 'INR')} / ${money(item.gst_9_5, 'INR')}</td>
      <td>${escape(item.state)}</td><td><details><summary>Provider request</summary><pre>${escape(JSON.stringify(JSON.parse(item.payload), null, 1))}</pre></details></td></tr>`).join('')

    const reconcile = record.finance ? `<section><h2>Daily reconciliation</h2>
      <p>Paste a provider's settlement report for one day (India time). Lines: <code>kind,reference,amount,fee,fee_tax</code> in paise, kind
      capture, refund or transfer. Every difference is recorded as a break; nothing is corrected automatically.</p>
      ${act('import_report', 'Reconcile', `<label>Provider<select name="provider">${options(record.providers.map(item => ({ id: item.id, name: item.name })))}</select></label>
        <label>Report date<input name="date" required value="${escape(record.today)}" pattern="\\d{4}-\\d{2}-\\d{2}"></label>
        <label>Report<textarea name="report" rows="6" required>${escape(record.sample[record.providers[0].id] ?? '')}</textarea></label>`)}
      <details><summary>Sandbox reports for today, per provider</summary>${record.providers.map(item => `<h3>${escape(item.name)}</h3>
        <pre>${escape(record.sample[item.id] ?? '')}</pre>`).join('')}</details>
      ${record.reports.length ? `<h3>Imported reports</h3><ul>${record.reports.map(item => `<li>${escape(item.report_date)} · ${escape(name(item.provider))} ·
        ${item.lines} lines · ${item.matched} matched · <strong>${item.breaks} break(s)</strong> · fees ${money(item.fees, 'INR')} + GST ${money(item.fee_tax, 'INR')}</li>`).join('')}</ul>` : ''}
      ${record.breaks.length ? `<h3>Breaks</h3><ul>${record.breaks.map(item => `<li>${escape(item.report_date)} · ${escape(name(item.provider))} ·
        ${escape(item.entry)} ${escape(item.reference)} · ${escape(BREAK_TEXT[item.kind])} · ours ${item.expected ?? '—'} · theirs ${item.reported ?? '—'}</li>`).join('')}</ul>` : ''}
      </section>` : ''

    return `<p class="intro"><strong>Sandbox.</strong> No real money moves and no provider is called. Every provider below is
      available and can be switched per city and category. Live mode is off: it needs the owner's approval and provider
      credentials kept outside the repository.</p>
      <section><h2>Providers</h2><div class="table"><table><thead><tr><th>Provider</th><th>Type</th><th>Can do</th><th>Webhook check</th><th>Sandbox behaviour</th></tr></thead>
        <tbody>${providers}</tbody></table></div></section>
      <section><h2>Routing</h2><div class="table"><table><thead><tr><th>City</th><th>Category</th><th>Providers</th><th>Partner's share</th><th>Status</th><th>Note</th></tr></thead>
        <tbody>${routes}</tbody></table></div>${routeForm}
        <p>Failover: if a provider refuses, the next one is tried at once. If a provider does not answer, nothing else is tried until
        someone checks with that provider and records the answer below, so a customer is never charged twice.</p></section>
      <section><h2>Payments waiting on a provider</h2>${open ? `<ul>${open}</ul>` : '<p>None.</p>'}</section>
      <section><h2>Split settlement</h2>${splits ? `<div class="table"><table><thead><tr><th>For</th><th>Provider</th><th>To</th><th>Amount</th>
        <th>Kept back: TCS / TDS / s.9(5) GST</th><th>State</th><th></th></tr></thead><tbody>${splits}</tbody></table></div>` : '<p>No splits yet.</p>'}</section>
      ${reconcile}
      <section><h2>Recent provider attempts</h2>${attempts ? `<ul>${attempts}</ul>` : '<p>None.</p>'}</section>
      <section><h2>Webhooks received</h2>${webhooks ? `<ul>${webhooks}</ul>` : '<p>None.</p>'}</section>`
  }
  return { view }
}
