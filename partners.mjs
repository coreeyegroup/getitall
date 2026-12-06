/**
 * partners.mjs · Partner onboarding: business profile, tax identity, payout bank account, documents and verification.
 *
 * Why: up to 0.11.0 a city operator approved a distributor or service organisation on a free-text note, with no
 *   record of who the business is, how it is taxed or where its money goes (G-06). Marketplaces that pay partners
 *   (Amazon Seller Central, Flipkart, Swiggy, Urban Company) collect PAN, GSTIN, bank account and documents first,
 *   check each against evidence, and hold payouts when bank details change.
 * Purpose: let partner staff fill in their own business profile, bank account and documents; let a city operator
 *   verify each part against an accepted document; make the first approval of an organisation wait for a full
 *   verification (DEC-17), and hold payouts while a new bank account is unverified (DEC-18).
 * Responsibilities: India PAN, GSTIN (with check digit) and IFSC validation; commands save_profile, set_bank,
 *   withdraw_document, review_document, verify; document upload (files stored outside the database, named by
 *   SHA-256, checked on every read); status, requireVerified, payoutHold; partner and reviewer read models.
 * Must never: show a full bank account number to partner staff or write it to an event; let partner staff verify their
 *   own organisation; accept a file whose content is not PDF, PNG or JPEG; serve a document whose bytes no longer
 *   match its recorded SHA-256; delete or rewrite partner_event rows; approve a seller or provider review (the pilot
 *   modules do, after requireVerified).
 * Dependencies: store helpers, node:fs for the document folder. Consumers: store.mjs, product-pilot.mjs,
 *   service-pilot.mjs (approval gate, payout hold), app.mjs.
 * Position: domain module "partners".
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const BUSINESS_TYPES = ['individual', 'proprietorship', 'partnership', 'llp', 'company', 'other']
export const DOCUMENT_KINDS = ['pan', 'gst_certificate', 'bank_proof', 'address_proof', 'licence', 'other']
export const MAX_DOCUMENT_BYTES = 3 * 1024 * 1024
const MAX_DOCUMENTS = 20
const GST_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'

export const validPan = value => /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(value)
export const validIfsc = value => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(value)
// GSTIN: state code, PAN, entity number, 'Z', check character (mod-36 weighted sum).
export function gstinCheck(first14) {
  let sum = 0
  for (let index = 0; index < 14; index += 1) {
    const product = GST_CHARS.indexOf(first14[index]) * (index % 2 ? 2 : 1)
    sum += Math.floor(product / 36) + (product % 36)
  }
  return GST_CHARS[(36 - (sum % 36)) % 36]
}
export const validGstin = value => /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(value) && gstinCheck(value.slice(0, 14)) === value[14]
const maskPan = pan => pan.slice(0, 5) + '****' + pan.slice(9)
const last4 = number => '•••• ' + number.slice(-4)

// The file type comes from its first bytes, never from the browser's claim.
export function sniff(bytes) {
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf'
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  return null
}

export function createPartners({ get, all, run, transaction, fail, now, documentDir }) {
  mkdirSync(documentDir, { recursive: true, mode: 0o700 })
  const text = (value, what, max = 120) => {
    const result = String(value ?? '').trim().replace(/\s+/g, ' ')
    if (!result || result.length > max) fail(400, `${what}: 1–${max} characters.`)
    return result
  }
  const event = (actor, org, action, detail) =>
    run('INSERT INTO partner_event(org_id,actor_id,action,detail,created_ms) VALUES (?,?,?,?,?)', org, actor, action, JSON.stringify(detail), now())

  // Partner staff: anyone with a distributor or provider role in the organisation, in any city.
  const isMember = (actor, org) => Boolean(actor && get(
    "SELECT 1 FROM grant_scope WHERE actor_id=? AND org_id=? AND role IN ('seller','provider')", actor, org))
  // Reviewers: an operator of a city where the organisation works, who is not part of it.
  const isReviewer = (actor, org) => Boolean(actor && !isMember(actor, org) && get(`SELECT 1 FROM grant_scope g
    JOIN grant_scope o ON o.city_id=g.city_id AND o.actor_id=? AND o.role='operator'
    WHERE g.org_id=? AND g.role IN ('seller','provider')`, actor, org))
  const memberOrgs = actor => all(`SELECT DISTINCT o.id, o.name, o.approved FROM grant_scope g JOIN organization o ON o.id=g.org_id
    WHERE g.actor_id=? AND g.role IN ('seller','provider') ORDER BY o.name`, actor)

  const profileOf = org => get('SELECT * FROM partner_profile WHERE org_id=?', org)
  const currentBank = org => get("SELECT * FROM partner_bank_account WHERE org_id=? AND state IN ('pending','verified')", org)
  const acceptedDocument = (org, kinds, since = 0) => Boolean(get(`SELECT 1 FROM partner_document WHERE org_id=? AND state='accepted'
    AND uploaded_ms>=? AND kind IN (${kinds.map(() => '?').join(',')})`, org, since, ...kinds))

  function status(org) {
    const profile = profileOf(org)
    const checks = Object.fromEntries(all('SELECT item, state, note FROM partner_check WHERE org_id=?', org).map(row => [row.item, row]))
    const item = name => !profile ? 'missing' : checks[name]?.state ?? 'waiting'
    const bank = currentBank(org)
    const lastBank = get('SELECT state, note FROM partner_bank_account WHERE org_id=? ORDER BY added_ms DESC, rowid DESC LIMIT 1', org)
    const items = {
      identity: item('identity'), tax: item('tax'), address: item('address'),
      bank: bank ? (bank.state === 'verified' ? 'verified' : 'waiting') : lastBank?.state === 'rejected' ? 'rejected' : 'missing',
    }
    const values = Object.values(items)
    const state = !profile && !lastBank ? 'not_started' : values.includes('rejected') ? 'changes_requested'
      : values.includes('missing') ? 'incomplete' : values.every(value => value === 'verified') ? 'verified' : 'in_review'
    const notes = { ...Object.fromEntries(Object.entries(checks).filter(([, row]) => row.state === 'rejected').map(([key, row]) => [key, row.note])),
      ...(items.bank === 'rejected' ? { bank: lastBank.note } : {}) }
    return { state, items, notes }
  }

  // DEC-17: an organisation becomes visible to customers for the first time only after full verification.
  function requireVerified(org) {
    const { state } = status(org)
    if (state !== 'verified') fail(409, `Verify the business first: partner verification is ${state.replaceAll('_', ' ')}.`)
  }

  // DEC-18: once a partner has given bank details, money moves only to a verified account. Organisations that have
  // never entered bank details (approved before 0.12.0) are listed for verification but not blocked.
  function payoutHold(org) {
    if (!get('SELECT 1 FROM partner_bank_account WHERE org_id=?', org)) return null
    return currentBank(org)?.state === 'verified' ? null : 'Payout on hold: the partner bank account is not verified.'
  }

  const member = (actor, org) => { if (!isMember(actor, org)) fail(403, 'Partner staff access required.') }
  const reviewer = (actor, org) => { if (!isReviewer(actor, org)) fail(403, 'A city operator who is not part of this business must review it.') }
  const organisation = org => {
    if (!get('SELECT 1 FROM organization WHERE id=?', org ?? '')) fail(404, 'Organisation not found.')
    return org
  }

  const actions = {
    save_profile(actor, fields) {
      const org = organisation(fields.org)
      member(actor, org)
      const pan = String(fields.pan ?? '').trim().toUpperCase()
      if (!validPan(pan)) fail(400, 'PAN: five letters, four digits, one letter (for example ABCDE1234F).')
      const businessType = fields.business_type
      if (!BUSINESS_TYPES.includes(businessType)) fail(400, 'Choose the type of business.')
      const stateCode = String(fields.state_code ?? '').trim()
      if (!/^(0[1-9]|[1-3][0-9]|97)$/.test(stateCode)) fail(400, 'GST state code: two digits, for example 29 for Karnataka.')
      const gstStatus = fields.gst_status
      if (!['registered', 'not_registered'].includes(gstStatus)) fail(400, 'Say whether the business is registered for GST.')
      const gstin = gstStatus === 'registered' ? String(fields.gstin ?? '').trim().toUpperCase() : null
      if (gstin !== null) {
        if (!validGstin(gstin)) fail(400, 'GSTIN is not valid: check the 15 characters.')
        if (gstin.slice(2, 12) !== pan) fail(400, 'The GSTIN must contain the business PAN.')
        if (gstin.slice(0, 2) !== stateCode) fail(400, 'The GSTIN state code must match the state code.')
      }
      const phone = String(fields.phone ?? '').trim()
      if (!/^\+?[0-9]{10,15}$/.test(phone)) fail(400, 'Phone: 10–15 digits, optionally starting with +.')
      const next = { country: 'IN', legal_name: text(fields.legal_name, 'Legal name'), business_type: businessType, pan,
        gst_status: gstStatus, gstin, state_code: stateCode, address: text(fields.address, 'Address', 300), phone }
      const previous = profileOf(org)
      const changed = key => !previous || previous[key] !== next[key]
      // A changed part is checked again: its earlier decision no longer applies.
      const reset = { identity: ['legal_name', 'business_type', 'pan'], tax: ['gst_status', 'gstin', 'state_code', 'pan'], address: ['address', 'state_code'] }
      const cleared = Object.entries(reset).filter(([, keys]) => keys.some(changed)).map(([item]) => item)
      if (previous && !cleared.length && !changed('phone')) fail(409, 'Nothing changed.')
      for (const item of cleared) run('DELETE FROM partner_check WHERE org_id=? AND item=?', org, item)
      run(`INSERT INTO partner_profile VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(org_id) DO UPDATE SET country=excluded.country,
        legal_name=excluded.legal_name, business_type=excluded.business_type, pan=excluded.pan, gst_status=excluded.gst_status,
        gstin=excluded.gstin, state_code=excluded.state_code, address=excluded.address, phone=excluded.phone,
        updated_by=excluded.updated_by, updated_ms=excluded.updated_ms`, org, next.country, next.legal_name, businessType, pan,
      gstStatus, gstin, stateCode, next.address, phone, actor, now())
      event(actor, org, previous ? 'update_profile' : 'create_profile', { pan: maskPan(pan), gst_status: gstStatus, gstin, state_code: stateCode, recheck: cleared })
      return '/partner'
    },
    set_bank(actor, fields) {
      const org = organisation(fields.org)
      member(actor, org)
      const ifsc = String(fields.ifsc ?? '').trim().toUpperCase()
      if (!validIfsc(ifsc)) fail(400, 'IFSC: four letters, a zero, then six letters or digits.')
      const number = String(fields.account_number ?? '').trim()
      if (!/^[0-9]{9,18}$/.test(number)) fail(400, 'Account number: 9–18 digits.')
      if (number !== String(fields.account_confirm ?? '').trim()) fail(400, 'The two account numbers differ.')
      const holder = text(fields.holder_name, 'Account holder name')
      const previous = currentBank(org)
      if (previous?.account_number === number && previous.ifsc === ifsc && previous.holder_name === holder) fail(409, 'This account is already on file.')
      if (previous) run("UPDATE partner_bank_account SET state='replaced' WHERE id=?", previous.id)
      const id = randomUUID()
      run("INSERT INTO partner_bank_account(id,org_id,holder_name,ifsc,account_number,state,added_by,added_ms) VALUES (?,?,?,?,?,'pending',?,?)",
        id, org, holder, ifsc, number, actor, now())
      event(actor, org, 'set_bank', { account: id, ifsc, ending: number.slice(-4), replaced: previous?.id ?? null, replaced_verified: previous?.state === 'verified' })
      return '/partner'
    },
    withdraw_document(actor, fields) {
      const found = get('SELECT * FROM partner_document WHERE id=?', fields.document ?? '')
      if (!found) fail(404, 'Document not found.')
      member(actor, found.org_id)
      if (!['pending', 'rejected'].includes(found.state)) fail(409, 'Only a pending or rejected document can be withdrawn.')
      run("UPDATE partner_document SET state='withdrawn' WHERE id=?", found.id)
      event(actor, found.org_id, 'withdraw_document', { document: found.id, kind: found.kind })
      return '/partner'
    },
    review_document(actor, fields) {
      const found = get('SELECT * FROM partner_document WHERE id=?', fields.document ?? '')
      if (!found) fail(404, 'Document not found.')
      reviewer(actor, found.org_id)
      if (found.state !== 'pending' || !['accepted', 'rejected'].includes(fields.decision)) fail(409, 'This document is not awaiting review.')
      const note = fields.decision === 'rejected' ? text(fields.note, 'Reason', 250) : String(fields.note ?? '').trim().slice(0, 250)
      run('UPDATE partner_document SET state=?, decided_by=?, decided_ms=?, note=? WHERE id=?', fields.decision, actor, now(), note, found.id)
      event(actor, found.org_id, 'document_' + fields.decision, { document: found.id, kind: found.kind, note })
      return '/partner-review'
    },
    verify(actor, fields) {
      const org = organisation(fields.org)
      reviewer(actor, org)
      const decision = fields.decision
      if (!['verified', 'rejected'].includes(decision)) fail(400, 'Choose verified or rejected.')
      const note = decision === 'rejected' ? text(fields.note, 'Reason', 250) : String(fields.note ?? '').trim().slice(0, 250)
      const item = fields.item
      if (item === 'bank') {
        const bank = currentBank(org)
        if (bank?.state !== 'pending') fail(409, 'No bank account is awaiting verification.')
        // The proof must be newer than the account it proves, or an old cheque could verify a new account.
        if (decision === 'verified' && !acceptedDocument(org, ['bank_proof'], bank.added_ms)) {
          fail(409, 'Accept a bank proof uploaded after this account was added before verifying it.')
        }
        run('UPDATE partner_bank_account SET state=?, decided_by=?, decided_ms=?, note=? WHERE id=?', decision, actor, now(), note, bank.id)
        event(actor, org, 'bank_' + decision, { account: bank.id, ending: bank.account_number.slice(-4), note })
        return '/partner-review'
      }
      if (!['identity', 'tax', 'address'].includes(item)) fail(400, 'Choose what to verify.')
      const profile = profileOf(org)
      if (!profile) fail(409, 'The partner has not filled in a business profile.')
      if (decision === 'verified') {
        const evidence = { identity: ['pan'], tax: profile.gst_status === 'registered' ? ['gst_certificate'] : null, address: ['address_proof', 'gst_certificate'] }[item]
        if (evidence && !acceptedDocument(org, evidence)) fail(409, `Accept a ${evidence.map(kind => kind.replaceAll('_', ' ')).join(' or ')} document first.`)
      }
      const current = get('SELECT state FROM partner_check WHERE org_id=? AND item=?', org, item)
      if (current?.state === decision) fail(409, 'This part already has that decision.')
      run(`INSERT INTO partner_check VALUES (?,?,?,?,?,?) ON CONFLICT(org_id,item) DO UPDATE SET state=excluded.state,
        actor_id=excluded.actor_id, decided_ms=excluded.decided_ms, note=excluded.note`, org, item, decision, actor, now(), note)
      event(actor, org, item + '_' + decision, { note })
      return '/partner-review'
    },
  }

  function remember(actor, commandId, hash, perform) {
    if (!idPattern.test(commandId ?? '')) fail(400, 'Partner command reference is invalid.')
    return transaction(() => {
      const previous = get('SELECT hash, location FROM partner_command WHERE actor_id=? AND id=?', actor, commandId)
      if (previous) {
        if (previous.hash !== hash) fail(409, 'Partner command reference has already been used.')
        return previous.location
      }
      const location = perform()
      run('INSERT INTO partner_command VALUES (?,?,?,?)', actor, commandId, hash, location)
      return location
    })
  }

  function command(actor, { commandId, csrf, ...fields }) {
    if (!actor) fail(401, 'Sign in to continue.')
    const hash = createHash('sha256').update(JSON.stringify(Object.entries(fields).sort())).digest('hex')
    return remember(actor, commandId, hash, () => {
      if (!Object.hasOwn(actions, fields.action ?? '')) fail(400, 'Unknown partner action.')
      return actions[fields.action](actor, fields)
    })
  }

  // The file is written before the transaction: it is named by its content, so a failed command leaves at most an
  // unreferenced copy, never a row without its file.
  function addDocument(actor, { commandId, org, kind }, file) {
    if (!actor) fail(401, 'Sign in to continue.')
    if (!file || !Buffer.isBuffer(file.bytes) || !file.bytes.length) fail(400, 'Choose a file to upload.')
    if (file.bytes.length > MAX_DOCUMENT_BYTES) fail(413, 'Files can be up to 3 MB.')
    const mediaType = sniff(file.bytes)
    if (!mediaType) fail(415, 'Upload a PDF, PNG or JPEG file.')
    const sha256 = createHash('sha256').update(file.bytes).digest('hex')
    const hash = createHash('sha256').update(JSON.stringify([org, kind, sha256])).digest('hex')
    return remember(actor, commandId, hash, () => {
      organisation(org)
      member(actor, org)
      if (!DOCUMENT_KINDS.includes(kind)) fail(400, 'Choose what the document is.')
      // The limit counts documents still open (pending or rejected); accepted ones are evidence history and never
      // block a new upload, such as fresh proof for a replaced bank account.
      if (get("SELECT count(*) AS n FROM partner_document WHERE org_id=? AND state IN ('pending','rejected')", org).n >= MAX_DOCUMENTS) {
        fail(409, `Withdraw a pending or rejected document first: up to ${MAX_DOCUMENTS} open documents per business.`)
      }
      // Write to a temporary name, then rename over the target: a partial or damaged copy from earlier is replaced
      // by these verified bytes, and a reader never sees a half-written file.
      const temporary = join(documentDir, `.${sha256}.${randomUUID()}`)
      writeFileSync(temporary, file.bytes, { flag: 'wx', mode: 0o600 })
      renameSync(temporary, join(documentDir, sha256))
      const name = String(file.name ?? '').split(/[\\/]/).pop().replace(/[^\w .()-]/g, '_').slice(0, 100) || 'document'
      const id = randomUUID()
      run("INSERT INTO partner_document VALUES (?,?,?,?,?,?,?,'pending',?,?,NULL,NULL,'')", id, org, kind, name, mediaType,
        file.bytes.length, sha256, actor, now())
      event(actor, org, 'upload_document', { document: id, kind, media_type: mediaType, bytes: file.bytes.length, sha256 })
      return '/partner'
    })
  }

  function document(actor, id) {
    const found = idPattern.test(id ?? '') && get('SELECT * FROM partner_document WHERE id=?', id)
    if (!found || !(isMember(actor, found.org_id) || isReviewer(actor, found.org_id))) fail(404, 'Document not found.')
    let bytes
    try {
      bytes = readFileSync(join(documentDir, found.sha256))
    } catch (error) {
      if (error.code === 'ENOENT') fail(410, 'The document file is missing from the server. Ask the partner to upload it again.')
      throw error
    }
    if (createHash('sha256').update(bytes).digest('hex') !== found.sha256) fail(410, 'The document file failed its integrity check.')
    return { ...found, content: bytes }
  }

  const documents = org => all(`SELECT id, kind, file_name, media_type, bytes, state, uploaded_ms, note FROM partner_document
    WHERE org_id=? AND state<>'withdrawn' ORDER BY uploaded_ms DESC`, org)
  const history = org => all('SELECT actor_id, action, detail, created_ms FROM partner_event WHERE org_id=? ORDER BY id DESC LIMIT 20', org)
  const bankView = (org, full) => {
    const bank = get('SELECT * FROM partner_bank_account WHERE org_id=? ORDER BY added_ms DESC, rowid DESC LIMIT 1', org)
    if (!bank || bank.state === 'replaced') return null
    return { holder_name: bank.holder_name, ifsc: bank.ifsc, state: bank.state, note: bank.note,
      account: full ? bank.account_number : last4(bank.account_number), added_ms: bank.added_ms }
  }

  function workspace(actor) {
    return { kinds: DOCUMENT_KINDS, businessTypes: BUSINESS_TYPES, organisations: memberOrgs(actor).map(org => ({
      ...org, status: status(org.id), profile: profileOf(org.id) ?? null, bank: bankView(org.id, false), documents: documents(org.id),
    })) }
  }

  function reviewQueue(actor) {
    const orgs = all(`SELECT DISTINCT o.id, o.name, o.approved FROM grant_scope g JOIN organization o ON o.id=g.org_id
      JOIN grant_scope op ON op.city_id=g.city_id AND op.actor_id=? AND op.role='operator'
      WHERE g.role IN ('seller','provider') ORDER BY o.name`, actor).filter(org => isReviewer(actor, org.id))
    const all_ = orgs.map(org => ({ ...org, status: status(org.id) }))
    const open = all_.filter(org => ['in_review', 'changes_requested', 'incomplete'].includes(org.status.state))
    return {
      queue: open.map(org => ({ ...org, profile: profileOf(org.id) ?? null, bank: bankView(org.id, true), documents: documents(org.id), history: history(org.id) })),
      // Approved before verification existed (or approved by an older release after a rollback): verify them next.
      unverified: all_.filter(org => org.approved && org.status.state === 'not_started').map(({ id, name }) => ({ id, name })),
      verified: all_.filter(org => org.status.state === 'verified').map(({ id, name }) => ({ id, name })),
    }
  }

  return { isMember, isReviewer, memberOrgs, status, requireVerified, payoutHold, command, addDocument, document, workspace, reviewQueue }
}
