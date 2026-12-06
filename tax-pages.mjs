/**
 * tax-pages.mjs · HTML for tax documents (/tax, /tax-document/:id), payout statements (/payout-statement/:id), the
 *   document links on order and booking pages, and the GST section of platform settings.
 *
 * Why: customers need their invoices and credit notes, partners their commission invoices and payout statements,
 *   finance a list with the documents that need attention, and admins a place to set GST rules (G-05, DEC-19).
 * Purpose: render documents in the layout Indian tax invoices use (issuer and GSTIN, number and date, place of
 *   supply, HSN/SAC, taxable value, CGST/SGST or IGST per line, totals), printable from the browser.
 * Must never: decide who may see a document (taxes.mjs does); compute tax (it shows the stored figures only).
 * Dependencies: helpers passed in by app.mjs. Consumers: app.mjs, settings-pages.mjs.
 * Position: presentation layer.
 */
import { randomUUID } from 'node:crypto'

export const DOCUMENT_TITLES = {
  tax_invoice: 'Tax invoice', bill_of_supply: 'Bill of supply', credit_note: 'Credit note', commission_invoice: 'Tax invoice (commission)',
}
const FLAG_TEXT = {
  issuer_profile_missing: 'Issuer has no business profile', issuer_gstin_missing: 'Issuer GSTIN missing',
  platform_gstin_missing: 'Platform GSTIN not set', hsn_missing: 'HSN/SAC code missing', no_tax_rule: 'No tax rule for the category',
  city_state_missing: 'City has no GST state', eco_9_5: 'GST paid by the platform (s.9(5))',
}
const MODEL_TEXT = { law: 'GST law per line', agent: 'Platform as the partner\'s agent', reseller: 'Platform buys and resells' }
const percent = bps => (bps / 100).toFixed(2).replace(/\.00$/, '') + '%'

export function taxPages({ escape, form, money, date }) {
  const link = doc => `<a href="/tax-document/${escape(doc.id)}">${escape(DOCUMENT_TITLES[doc.kind])} ${escape(doc.number)}</a>`

  function subjectLinks(documents) {
    if (!documents.length) return ''
    return `<section><h2>Invoices and credit notes</h2><ul>${documents.map(doc => `<li>${link(doc)} · ${money(doc.total, doc.currency)}
      · ${date(doc.issued_ms)}</li>`).join('')}</ul></section>`
  }

  function document(doc) {
    const m = value => money(value, doc.currency)
    const igst = doc.igst > 0 || doc.lines.some(line => line.igst > 0)
    const heads = igst ? ['IGST'] : ['CGST', 'SGST']
    const rows = doc.lines.map(line => `<tr><td>${line.line}</td><td>${escape(line.description)}</td><td>${escape(line.hsn_sac || '—')}</td>
      <td>${line.quantity}</td><td>${m(line.taxable)}</td><td>${percent(line.rate_bps)}</td>
      ${igst ? `<td>${m(line.igst)}</td>` : `<td>${m(line.cgst)}</td><td>${m(line.sgst)}</td>`}<td>${m(line.total)}</td></tr>`).join('')
    return `<dl><dt>Number</dt><dd>${escape(doc.number)} (financial year ${escape(doc.fy)})</dd><dt>Date</dt><dd>${date(doc.issued_ms)}</dd>
      ${doc.original ? `<dt>Against invoice</dt><dd>${escape(doc.original.number)} of ${date(doc.original.issued_ms)}</dd>` : ''}
      <dt>Issued by</dt><dd>${escape(doc.issuer_name)}${doc.issuer_address ? '<br>' + escape(doc.issuer_address) : ''}<br>GSTIN: ${escape(doc.issuer_gstin ?? (doc.kind === 'bill_of_supply' ? 'not registered' : 'not on file'))}
        · State code ${escape(doc.issuer_state)}</dd>
      <dt>Issued to</dt><dd>${escape(doc.recipient_name)}${doc.recipient_gstin ? '<br>GSTIN: ' + escape(doc.recipient_gstin) : ''}</dd>
      <dt>Place of supply</dt><dd>State code ${escape(doc.place_state)}</dd>
      ${doc.reason ? `<dt>${doc.kind === 'credit_note' ? 'Reason' : 'Note'}</dt><dd>${escape(doc.reason)}</dd>` : ''}</dl>
      ${doc.kind === 'bill_of_supply' ? '<p>Issued by a supplier not registered for GST: no tax is charged.</p>' : ''}
      ${doc.flags.includes('eco_9_5') ? '<p>Tax on this supply is paid by the electronic commerce operator under section 9(5) of the CGST Act.</p>' : ''}
      <div class="table"><table><thead><tr><th>#</th><th>Description</th><th>HSN/SAC</th><th>Qty</th><th>Taxable value</th><th>GST rate</th>
        ${heads.map(head => `<th>${head}</th>`).join('')}<th>Total</th></tr></thead><tbody>${rows}</tbody>
        <tfoot><tr><th colspan="4">Total</th><th>${m(doc.taxable)}</th><th></th>${igst ? `<th>${m(doc.igst)}</th>` : `<th>${m(doc.cgst)}</th><th>${m(doc.sgst)}</th>`}
        <th>${m(doc.total)}</th></tr></tfoot></table></div>
      <p class="status">Sandbox document with synthetic data. Prices include GST. Not valid for tax purposes.</p>
      ${doc.flags.filter(flag => flag !== 'eco_9_5').length ? `<p class="status">Needs attention: ${doc.flags.filter(flag => flag !== 'eco_9_5').map(flag => escape(FLAG_TEXT[flag] ?? flag)).join(', ')}</p>` : ''}`
  }

  function statement(row) {
    const m = value => money(value, row.currency)
    // From 0.15.0 the statutory amounts are kept back from the payout (DEC-25); earlier payouts only computed them.
    const statutoryTotal = row.tcs + row.tds + row.eco_gst
    const deducted = statutoryTotal > 0 && row.sales - row.refunds - row.commission - row.payout === statutoryTotal
    const statutory = sign => `<tr><th>GST TCS collected by the platform (s.52)</th><td>${sign}${m(row.tcs)}</td></tr>
        <tr><th>Income-tax TDS (s.194-O)</th><td>${sign}${m(row.tds)}</td></tr>
        <tr><th>GST the platform pays on these services (s.9(5))</th><td>${sign}${m(row.eco_gst)}</td></tr>`
    return `<dl><dt>Number</dt><dd>${escape(row.number)}</dd><dt>Date</dt><dd>${date(row.issued_ms)}</dd>
      <dt>Partner</dt><dd>${escape(row.partner.name)}${row.partner.gstin ? ' · GSTIN ' + escape(row.partner.gstin) : ''}</dd>
      <dt>Invoice model</dt><dd>${escape(MODEL_TEXT[row.model] ?? row.model)}</dd>
      <dt>For</dt><dd><a href="/${row.subject_kind === 'product_order' ? 'product-orders' : 'service-bookings'}/${escape(row.subject_id)}">${row.subject_kind === 'product_order' ? 'Product order' : 'Service booking'}</a></dd></dl>
      <div class="table"><table><tbody>
        <tr><th>Customer paid (invoices)</th><td>${m(row.sales)}</td></tr>
        <tr><th>Refunded (credit notes)</th><td>−${m(row.refunds)}</td></tr>
        <tr><th>${row.model === 'reseller' ? 'Platform margin (reseller model: no commission invoice)' : 'Marketplace commission (incl. GST)'}</th><td>−${m(row.commission)}${row.commissionInvoice ? ` · <a href="/tax-document/${escape(row.commissionInvoice.id)}">${escape(row.commissionInvoice.number)}</a>` : ''}</td></tr>
        ${deducted ? statutory('−') : ''}
        <tr><th>Paid out</th><td><strong>${m(row.payout)}</strong></td></tr></tbody></table></div>
      ${deducted ? '<p class="status">TCS and TDS were kept back from this payout and are reported to the partner for credit; s.9(5) GST is the platform\'s to pay.</p>'
        : `<h2>Statutory amounts (computed, not deducted: this payout was prepared before 0.15.0)</h2>
      <div class="table"><table><tbody>${statutory('')}</tbody></table></div>`}
      ${row.purchase ? `<h2>Purchase invoice expected from the partner</h2>
      <p>Under the reseller model the partner sells to the platform; the partner issues this invoice to the platform, which
        matches it against this expectation before claiming input tax credit.</p>
      <div class="table"><table><thead><tr><th>Item</th><th>HSN/SAC</th><th>GST</th><th>Taxable</th><th>CGST</th><th>SGST</th><th>IGST</th><th>Total</th></tr></thead><tbody>
        ${JSON.parse(row.purchase.lines).map(line => `<tr><td>${escape(line.description)}</td><td>${escape(line.hsn_sac || '—')}</td><td>${percent(line.rate_bps)}</td>
          <td>${m(line.taxable)}</td><td>${m(line.cgst)}</td><td>${m(line.sgst)}</td><td>${m(line.igst)}</td><td>${m(line.total)}</td></tr>`).join('')}
        <tr><th>Total</th><td></td><td></td><td>${m(row.purchase.taxable)}</td><td>${m(row.purchase.cgst)}</td><td>${m(row.purchase.sgst)}</td>
          <td>${m(row.purchase.igst)}</td><td><strong>${m(row.purchase.total)}</strong></td></tr></tbody></table></div>` : ''}`
  }

  function overview(record) {
    const docRows = record.documents.map(doc => `<li>${link(doc)} · ${escape(doc.issuer_name)} → ${escape(doc.recipient_name)} ·
      ${money(doc.total, doc.currency)} · ${date(doc.issued_ms)}</li>`).join('')
    const statements = record.statements.map(row => `<li><a href="/payout-statement/${escape(row.id)}">${escape(row.number)}</a> · ${escape(row.partner)}
      · paid ${money(row.payout, row.currency)} · ${date(row.issued_ms)}</li>`).join('')
    const issues = record.issues.map(doc => `<li>${link(doc)} · ${doc.flags.map(flag => escape(FLAG_TEXT[flag] ?? flag)).join(', ')}</li>`).join('')
    return `<p class="intro">Invoices are issued when goods ship or a service is done; refunds after that get a credit note; each payout
      gets a statement and a commission invoice. Prices include GST.</p>
      ${record.issues.length ? `<section><h2>Needs attention</h2><ul>${issues}</ul></section>` : ''}
      <section><h2>Documents</h2>${docRows ? '<ul>' + docRows + '</ul>' : '<p>No documents yet.</p>'}</section>
      ${statements ? `<section><h2>Payout statements</h2><ul>${statements}</ul></section>` : ''}`
  }

  // GST section of platform settings.
  function settingsSection(session, tax) {
    const act = (action, label, controls, fields = {}) =>
      form('/settings-action', session, controls, label, { action, commandId: randomUUID(), ...fields })
    const field = (label, name, value, attributes = '') => `<label>${label}<input name="${name}" value="${escape(value ?? '')}" ${attributes}></label>`
    const p = tax.profile
    const rules = tax.rules.map(rule => {
      const r = rule.own ?? rule.effective
      return `<li><h3>${escape(rule.kind)} · ${escape(rule.name)} <code>${escape(rule.id)}</code></h3>
        <p>${rule.own ? 'Own rule' : rule.effective.missing ? 'No rule: 18% default, no HSN' : 'Inherited from a parent'} ·
          HSN/SAC ${escape(r.hsn_sac || '—')} · ${percent(r.rate_bps)} · ${r.liability === 'eco_9_5' ? 'platform pays (9(5))' : 'supplier pays'}</p>
        ${act('set_tax_rule', 'Save rule', field('HSN/SAC', 'hsn_sac', r.hsn_sac, 'maxlength="8" pattern="[0-9]{4,8}"') +
          field('GST %', 'rate', (r.rate_bps / 100).toString(), 'required maxlength="5" inputmode="decimal"') +
          `<label>Who pays GST<select name="liability"><option value="supplier"${r.liability === 'supplier' ? ' selected' : ''}>Seller or provider</option>
            ${rule.kind === 'service' ? `<option value="eco_9_5"${r.liability === 'eco_9_5' ? ' selected' : ''}>Platform, s.9(5) (unless provider is registered)</option>` : ''}</select></label>` +
          field('Note', 'note', '', 'maxlength="200"'), { category: rule.id })}</li>`
    }).join('')
    const scope = (id, list, any) => id ? escape(list.find(item => item.id === id)?.name ?? id) : any
    const models = [...tax.models, { city_id: '', category_id: '', model: 'law', active: 1, note: 'Built-in default when no rule matches' }]
      .map(item => `<tr><td>${scope(item.city_id, tax.cities, 'Any city')}</td><td>${scope(item.category_id, tax.rules, 'Any category')}</td>
        <td>${escape(MODEL_TEXT[item.model])}</td><td>${item.active ? 'active' : 'withdrawn'}</td><td>${escape(item.note ?? '')}</td></tr>`).join('')
    const options = (list, any) => `<option value="">${any}</option>` + list.map(item => `<option value="${escape(item.id)}">${escape(item.kind ? item.kind + ' · ' : '')}${escape(item.name)}</option>`).join('')
    return `<section><h2>GST and invoicing</h2>
      <h3>Invoice model</h3>
      <p>Choose who invoices the customer, for any city, any category, or both (the most specific rule wins). Each order or booking keeps
        the model it was first invoiced under. GST law per line: distributors invoice goods, providers invoice services, the platform
        invoices notified home services under s.9(5) and its own commission. Agent: the platform issues each invoice in the seller's or
        provider's name, on their behalf. Reseller: the platform buys from the partner and invoices the customer itself; the partner
        invoices the platform, and there is no commission invoice, TCS or s.194-O TDS. Confirm the model with a chartered accountant
        before live use.</p>
      <div class="table"><table><thead><tr><th>City</th><th>Category</th><th>Model</th><th>Status</th><th>Note</th></tr></thead><tbody>${models}</tbody></table></div>
      ${act('set_invoice_model', 'Save invoice model', `<label>City<select name="city">${options(tax.cities, 'Any city')}</select></label>
        <label>Category<select name="category">${options(tax.rules, 'Any category')}</select></label>
        <label>Model<select name="model"><option value="law">GST law per line</option><option value="agent">Platform as the partner's agent</option>
          <option value="reseller">Platform buys and resells</option></select></label>
        <label>Status<select name="active"><option value="1">active</option><option value="0">withdrawn</option></select></label>` + field('Note', 'note', '', 'maxlength="200"'))}
      <p>Seeded codes and rates are synthetic: confirm them with a chartered accountant.</p>
      <h3>Platform tax profile</h3>${act('set_tax_profile', 'Save tax profile', field('Legal name', 'legal_name', p.legal_name, 'required maxlength="120"') +
        field('GSTIN', 'gstin', p.gstin, 'maxlength="15"') + field('State code', 'state_code', p.state_code, 'required maxlength="2" pattern="[0-9]{2}"') +
        field('Address', 'address', p.address, 'required maxlength="300"') + field('Commission SAC', 'commission_sac', p.commission_sac, 'required pattern="[0-9]{4,8}"') +
        field('GST on commission %', 'commission_gst', (p.commission_gst_bps / 100).toString(), 'required inputmode="decimal"') +
        field('TCS %', 'tcs', (p.tcs_bps / 100).toString(), 'required inputmode="decimal"') + field('TDS %', 'tds', (p.tds_bps / 100).toString(), 'required inputmode="decimal"'))}
      <h3>City GST state</h3><ul class="cards">${tax.cities.map(city => `<li><h3>${escape(city.name)}</h3>${act('set_city_tax_state', 'Save',
        field('State code', 'state_code', city.state_code ?? '', 'required maxlength="2" pattern="[0-9]{2}"'), { city: city.id })}</li>`).join('')}</ul>
      <h3>Tax rules by category</h3><ul class="cards">${rules}</ul></section>`
  }

  return { subjectLinks, document, statement, overview, settingsSection }
}
