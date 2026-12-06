/**
 * partner-pages.mjs · HTML for business verification (/partner) and partner verification review (/partner-review).
 *
 * Why: partner staff must enter their own business details, bank account and documents, and a city operator must
 *   check each part against a document, without a database editor (G-06, DEC-17).
 * Purpose: render the partner checklist, the profile, bank and upload forms, and the reviewer's queue with document
 *   links and decision buttons. Forms post idempotent commands to /partner-action and files to /partner-document.
 * Must never: decide permissions (partners.mjs does); show a full bank account number on the partner page (the read
 *   model masks it); embed a document inline (documents download as attachments).
 * Dependencies: helpers passed in by app.mjs. Consumers: app.mjs.
 * Position: presentation layer.
 */
import { randomUUID } from 'node:crypto'

const words = key => String(key ?? '').replaceAll('_', ' ')
const itemLabels = { identity: 'Identity (PAN)', tax: 'GST registration', address: 'Business address', bank: 'Payout bank account' }
const stateLabels = {
  not_started: 'Not started', incomplete: 'Details missing', in_review: 'Waiting for review',
  changes_requested: 'Changes requested', verified: 'Verified',
}
const itemStates = { missing: 'missing', waiting: 'waiting for review', verified: 'verified', rejected: 'rejected' }
// What a reviewer needs to see before each part can be verified (partners.mjs enforces the same rule).
const evidence = {
  identity: 'an accepted PAN document', tax: 'an accepted GST certificate, or nothing if not registered',
  address: 'an accepted address proof or GST certificate', bank: 'an accepted bank proof uploaded after the account was added',
}

export function partnerPages({ escape, form, date }) {
  const act = (session, action, label, controls, fields = {}) =>
    form('/partner-action', session, controls, label, { action, commandId: randomUUID(), ...fields })
  const field = (label, name, value, attributes = '') =>
    `<label>${label}<input name="${name}" value="${escape(value ?? '')}" ${attributes}></label>`
  const choice = (label, name, options, current) => `<label>${label}<select name="${name}" required>${options.map(([value, caption]) =>
    `<option value="${escape(value)}"${value === current ? ' selected' : ''}>${escape(caption)}</option>`).join('')}</select></label>`
  const checklist = status => `<p><strong>${escape(stateLabels[status.state])}</strong></p><ul class="checks">${Object.entries(status.items)
    .map(([item, state]) => `<li>${escape(itemLabels[item])}: ${escape(itemStates[state])}${status.notes[item]
      ? ' · ' + escape(status.notes[item]) : ''}</li>`).join('')}</ul>`
  const documentRow = (doc, controls = '') => `<li><a href="/partner-document/${escape(doc.id)}">${escape(words(doc.kind))} · ${escape(doc.file_name)}</a>
    · ${Math.ceil(doc.bytes / 1024)} KB · ${escape(doc.state)} · ${date(doc.uploaded_ms)}${doc.note ? ' · ' + escape(doc.note) : ''}${controls}</li>`

  function workspace(session, record) {
    if (!record.organisations.length) return '<p>This account is not part of a distributor or service business.</p>'
    return `<p class="intro">Fill in your business details, payout bank account and supporting documents. A city operator
      checks each part against a document. Customers see a new business only after every part is verified, and payouts
      wait whenever a new bank account is not yet verified.</p>` + record.organisations.map(org => {
      const p = org.profile ?? {}
      const fields = { org: org.id }
      const profileForm = act(session, 'save_profile', 'Save business details',
        field('Legal name', 'legal_name', p.legal_name, 'required maxlength="120"') +
        choice('Type of business', 'business_type', record.businessTypes.map(type => [type, words(type)]), p.business_type) +
        field('PAN', 'pan', p.pan, 'required maxlength="10" pattern="[A-Za-z]{5}[0-9]{4}[A-Za-z]" autocomplete="off"') +
        choice('GST', 'gst_status', [['registered', 'Registered for GST'], ['not_registered', 'Not registered for GST']], p.gst_status) +
        field('GSTIN (if registered)', 'gstin', p.gstin, 'maxlength="15" autocomplete="off"') +
        field('GST state code', 'state_code', p.state_code ?? '29', 'required maxlength="2" pattern="[0-9]{2}"') +
        field('Business address', 'address', p.address, 'required maxlength="300"') +
        field('Contact phone', 'phone', p.phone, 'required maxlength="16" inputmode="tel"'), fields)
      const bank = org.bank ? `<p>${escape(org.bank.holder_name)} · ${escape(org.bank.ifsc)} · ${escape(org.bank.account)} ·
        <strong>${escape(org.bank.state)}</strong>${org.bank.note ? ' · ' + escape(org.bank.note) : ''}</p>` : '<p>No bank account yet.</p>'
      const bankForm = act(session, 'set_bank', org.bank ? 'Replace bank account' : 'Add bank account',
        field('Account holder name', 'holder_name', '', 'required maxlength="120"') +
        field('IFSC', 'ifsc', '', 'required maxlength="11" pattern="[A-Za-z]{4}0[A-Za-z0-9]{6}" autocomplete="off"') +
        field('Account number', 'account_number', '', 'required inputmode="numeric" pattern="[0-9]{9,18}" autocomplete="off"') +
        field('Account number again', 'account_confirm', '', 'required inputmode="numeric" pattern="[0-9]{9,18}" autocomplete="off"'), fields)
      const upload = `<form method="post" action="/partner-document" enctype="multipart/form-data">
        <input type="hidden" name="csrf" value="${escape(session.csrf)}"><input type="hidden" name="commandId" value="${randomUUID()}">
        <input type="hidden" name="org" value="${escape(org.id)}">
        ${choice('Document', 'kind', record.kinds.map(kind => [kind, words(kind)]), 'pan')}
        <label>File (PDF, PNG or JPEG, up to 3 MB)<input type="file" name="file" required accept="application/pdf,image/png,image/jpeg"></label>
        <button>Upload</button></form>`
      const docs = org.documents.map(doc => documentRow(doc, ['pending', 'rejected'].includes(doc.state)
        ? act(session, 'withdraw_document', 'Withdraw', '', { document: doc.id }) : '')).join('')
      return `<section><h2>${escape(org.name)}</h2>${checklist(org.status)}
        <h3>Business details</h3>${profileForm}
        <h3>Payout bank account</h3>${bank}${bankForm}
        <h3>Documents</h3><p>Upload a PAN card, your GST certificate if registered, an address proof and a cancelled cheque
          or bank statement for the account above.</p>${upload}${docs ? '<ul>' + docs + '</ul>' : ''}</section>`
    }).join('')
  }

  function review(session, record) {
    const queue = record.queue.map(org => {
      const p = org.profile
      const decide = (item, label) => act(session, 'verify', 'Verify', '', { org: org.id, item, decision: 'verified' }) +
        act(session, 'verify', 'Reject', field('Reason', 'note', '', 'required maxlength="250"'), { org: org.id, item, decision: 'rejected' })
      const parts = Object.keys(itemLabels).map(item => `<li><strong>${escape(itemLabels[item])}</strong>: ${escape(itemStates[org.status.items[item]])}
        <br><small>Needs ${escape(evidence[item])}.</small>${org.status.items[item] === 'waiting' || (item !== 'bank' && org.status.items[item] === 'rejected')
        ? decide(item) : ''}</li>`).join('')
      const docs = org.documents.map(doc => documentRow(doc, doc.state === 'pending'
        ? act(session, 'review_document', 'Accept', '', { document: doc.id, decision: 'accepted' }) +
          act(session, 'review_document', 'Reject', field('Reason', 'note', '', 'required maxlength="250"'), { document: doc.id, decision: 'rejected' })
        : '')).join('')
      const history = org.history.map(item => `<li>${escape(words(item.action))} · ${escape(item.actor_id)} · ${date(item.created_ms)}</li>`).join('')
      return `<li><h3>${escape(org.name)} <code>${escape(org.id)}</code></h3>${checklist(org.status)}
        ${p ? `<dl><dt>Legal name</dt><dd>${escape(p.legal_name)} (${escape(words(p.business_type))})</dd><dt>PAN</dt><dd>${escape(p.pan)}</dd>
          <dt>GST</dt><dd>${p.gstin ? escape(p.gstin) : 'Not registered'} · state ${escape(p.state_code)}</dd>
          <dt>Address</dt><dd>${escape(p.address)}</dd><dt>Phone</dt><dd>${escape(p.phone)}</dd></dl>` : '<p>No business details yet.</p>'}
        ${org.bank ? `<p>Bank: ${escape(org.bank.holder_name)} · ${escape(org.bank.ifsc)} · ${escape(org.bank.account)} · ${escape(org.bank.state)}</p>` : ''}
        <h4>Documents</h4>${docs ? '<ul>' + docs + '</ul>' : '<p>No documents yet.</p>'}
        <h4>Checks</h4><ul>${parts}</ul>
        ${history ? '<details><summary>History</summary><ol>' + history + '</ol></details>' : ''}</li>`
    }).join('')
    const names = list => list.map(org => escape(org.name)).join(', ')
    return `<p class="intro">Check each part of a business against its document. Accept the document first, then verify the
      part. A business becomes visible to customers only after every part is verified and its application is approved.</p>
      <section><h2>Waiting for review</h2>${queue ? '<ul class="cards">' + queue + '</ul>' : '<p>Nothing waiting.</p>'}</section>
      ${record.unverified.length ? `<section><h2>Approved before verification</h2><p>These businesses were approved without
        verification. Ask them to complete business verification: ${names(record.unverified)}.</p></section>` : ''}
      ${record.verified.length ? `<section><h2>Verified</h2><p>${names(record.verified)}</p></section>` : ''}`
  }

  return { workspace, review }
}
