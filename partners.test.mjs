/**
 * partners.test.mjs · 0.12.0 evidence: partner onboarding, verification against documents, and the payout hold.
 *
 * Why: each 0.12.0 claim in CHANGELOG.md must be backed by a test, including rejects (bad PAN, GSTIN and IFSC,
 *   outsiders, self-review, files that are not documents, missing evidence, stale bank proof), the approval gate,
 *   the payout hold after a bank change, document integrity and idempotent replays.
 * Must never: depend on network access, real tax or bank identifiers, or the order in which other test files run.
 * Dependencies: app.mjs, partners.mjs, partner-support.test.mjs, node:test.
 */
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp } from './app.mjs'
import { validGstin, validIfsc, validPan, sniff } from './partners.mjs'
import { partnerCommand, pdf, syntheticGstin, uploadDocument, verifyPartner } from './partner-support.test.mjs'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'getitall-partners-'))
  const accessCode = randomBytes(20).toString('hex')
  const app = createApp('test', { dbPath: join(directory, 'sandbox.sqlite'), accessCode })
  t.after(async () => {
    await new Promise(resolve => app.close(resolve))
    await rm(directory, { recursive: true, force: true })
  })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  const base = 'http://127.0.0.1:' + app.address().port
  async function login(actor) {
    const auth = await fetch(base + '/api/v1/sign-in', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ actor, code: accessCode }),
    })
    assert.equal(auth.status, 200)
    const cookie = auth.headers.get('set-cookie').split(';')[0]
    const { csrf } = await auth.json()
    const client = (path, fields) => fetch(base + '/api/v1' + path, {
      method: fields ? 'POST' : 'GET',
      headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: fields ? JSON.stringify(fields) : undefined,
    })
    client.upload = form => fetch(base + '/api/v1/partner-document', { method: 'POST', headers: { cookie, 'x-csrf-token': csrf }, body: form })
    client.page = path => fetch(base + path, { headers: { cookie } })
    client.webUpload = form => fetch(base + '/partner-document', { method: 'POST', headers: { cookie }, body: form, redirect: 'manual' })
    client.csrf = csrf
    return client
  }
  return { login, directory, base }
}
async function result(response, status = 200) {
  const received = await response
  const payload = await received.json()
  assert.equal(received.status, status, JSON.stringify(payload))
  return payload
}
const pan = 'AAAPN1234C'
const profile = { org: 'north', legal_name: 'North Demo Supplies', business_type: 'proprietorship', pan, gst_status: 'registered',
  gstin: syntheticGstin(pan), state_code: '29', address: '2 Synthetic Lane, Bengaluru', phone: '+919000000001' }
const bank = { org: 'north', holder_name: 'North Demo Supplies', ifsc: 'SYNT0000002', account_number: '111122223333', account_confirm: '111122223333' }

test('identifiers: PAN, GSTIN check character, IFSC and file sniffing', () => {
  assert.ok(validPan('ABCDE1234F') && !validPan('ABCD1234F') && !validPan('abcde1234f'))
  const gstin = syntheticGstin('ABCDE1234F')
  assert.ok(validGstin(gstin))
  assert.ok(!validGstin(gstin.slice(0, 14) + (gstin[14] === 'A' ? 'B' : 'A')), 'a wrong check character fails')
  assert.ok(validIfsc('SYNT0000001') && !validIfsc('SYNT1000001'))
  assert.equal(sniff(pdf('x')), 'application/pdf')
  assert.equal(sniff(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'image/png')
  assert.equal(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg')
  assert.equal(sniff(Buffer.from('<html><script>')), null)
})

test('onboarding: partner staff enter details, reviewers verify each part against an accepted document', async t => {
  const { login, directory } = await fixture(t)
  const [applicant, operator, otherCity, outsider, customer] = await Promise.all([
    login('seller-applicant'), login('operator'), login('operator-two'), login('seller'), login('customer')])

  // Not started; outsiders cannot write; the customer has no workspace and no reviewer queue.
  assert.equal((await result(applicant('/partner'))).organisations[0].status.state, 'not_started')
  assert.deepEqual((await result(customer('/partner'))).organisations, [])
  await result(customer('/partner-review'), 403)
  await result(partnerCommand(outsider, 'save_profile', profile), 403)

  // Field validation.
  await result(partnerCommand(applicant, 'save_profile', { ...profile, pan: 'ABC123' }), 400)
  await result(partnerCommand(applicant, 'save_profile', { ...profile, gstin: profile.gstin.slice(0, 14) + (profile.gstin[14] === 'A' ? 'B' : 'A') }), 400)
  await result(partnerCommand(applicant, 'save_profile', { ...profile, gstin: syntheticGstin('ZZZPZ9999Z') }), 400)
  await result(partnerCommand(applicant, 'save_profile', { ...profile, state_code: '27' }), 400)
  await result(partnerCommand(applicant, 'set_bank', { ...bank, account_confirm: '111122223334' }), 400)
  await result(partnerCommand(applicant, 'set_bank', { ...bank, ifsc: 'SYNT1000002' }), 400)

  // Idempotent replay returns the same result; a reused reference with other fields is refused.
  const save = { action: 'save_profile', commandId: randomUUID(), ...profile }
  await result(applicant('/partner-action', save))
  await result(applicant('/partner-action', save))
  await result(applicant('/partner-action', { ...save, phone: '9111111111' }), 409)
  await result(partnerCommand(applicant, 'save_profile', profile), 409)
  await result(partnerCommand(applicant, 'set_bank', bank))
  let mine = (await result(applicant('/partner'))).organisations[0]
  assert.equal(mine.status.state, 'in_review')
  assert.equal(mine.bank.account, '•••• 3333', 'partner staff see the last four digits only')
  assert.ok(!JSON.stringify(mine).includes('111122223333'))

  // Uploads: only real PDF/PNG/JPEG content, up to 3 MB, by partner staff.
  await result(uploadDocument(applicant, 'north', 'pan', Buffer.from('<html>not a document</html>'), 'pan.pdf'), 415)
  await result(uploadDocument(applicant, 'north', 'pan', Buffer.concat([pdf('big'), Buffer.alloc(3 * 1024 * 1024)])), 413)
  await result(uploadDocument(outsider, 'north', 'pan'), 403)
  await result(uploadDocument(applicant, 'north', 'passport'), 400)
  for (const kind of ['pan', 'gst_certificate', 'bank_proof']) await result(uploadDocument(applicant, 'north', kind))

  // Reviewers: an operator of a city the business works in, who is not part of it.
  await result(otherCity('/partner-review')).then(record => assert.ok(!record.queue.some(item => item.id === 'north')))
  await result(partnerCommand(otherCity, 'verify', { org: 'north', item: 'identity', decision: 'verified' }), 403)
  const queue = (await result(operator('/partner-review'))).queue.find(item => item.id === 'north')
  assert.equal(queue.bank.account, '111122223333', 'the reviewer compares the full number with the bank proof')
  const doc = kind => queue.documents.find(item => item.kind === kind)

  // Each part needs its accepted document first; a rejection needs a reason.
  await result(partnerCommand(operator, 'verify', { org: 'north', item: 'identity', decision: 'verified' }), 409)
  await result(partnerCommand(operator, 'review_document', { document: doc('pan').id, decision: 'rejected' }), 400)
  await result(partnerCommand(operator, 'review_document', { document: doc('pan').id, decision: 'accepted' }))
  await result(partnerCommand(operator, 'review_document', { document: doc('pan').id, decision: 'accepted' }), 409)
  await result(partnerCommand(applicant, 'withdraw_document', { document: doc('pan').id }), 409)
  await result(partnerCommand(operator, 'verify', { org: 'north', item: 'identity', decision: 'verified' }))
  await result(partnerCommand(operator, 'verify', { org: 'north', item: 'identity', decision: 'verified' }), 409)
  await result(partnerCommand(operator, 'review_document', { document: doc('gst_certificate').id, decision: 'accepted' }))
  await result(partnerCommand(operator, 'verify', { org: 'north', item: 'tax', decision: 'verified' }))
  await result(partnerCommand(operator, 'verify', { org: 'north', item: 'address', decision: 'rejected', note: 'Address does not match the certificate' }))
  mine = (await result(applicant('/partner'))).organisations[0]
  assert.equal(mine.status.state, 'changes_requested')
  assert.equal(mine.status.notes.address, 'Address does not match the certificate')

  // Editing the address clears only the address decision.
  await result(partnerCommand(applicant, 'save_profile', { ...profile, address: '3 Synthetic Lane, Bengaluru' }))
  mine = (await result(applicant('/partner'))).organisations[0]
  assert.deepEqual(mine.status.items, { identity: 'verified', tax: 'verified', address: 'waiting', bank: 'waiting' })
  await result(partnerCommand(operator, 'verify', { org: 'north', item: 'address', decision: 'verified' }))
  await result(partnerCommand(operator, 'review_document', { document: doc('bank_proof').id, decision: 'accepted' }))
  await result(partnerCommand(operator, 'verify', { org: 'north', item: 'bank', decision: 'verified' }))
  assert.equal((await result(applicant('/partner'))).organisations[0].status.state, 'verified')

  // A new bank account needs proof uploaded after it was added: the old cheque does not verify it.
  await result(partnerCommand(applicant, 'set_bank', { ...bank, account_number: '444455556666', account_confirm: '444455556666' }))
  assert.equal((await result(applicant('/partner'))).organisations[0].status.state, 'in_review')
  await result(partnerCommand(operator, 'verify', { org: 'north', item: 'bank', decision: 'verified' }), 409)

  // Documents download as attachments to staff and reviewers only, and only while their bytes match.
  const stored = (await result(applicant('/partner'))).organisations[0].documents.find(item => item.kind === 'pan')
  const download = await applicant.page('/partner-document/' + stored.id)
  assert.equal(download.status, 200)
  assert.equal(download.headers.get('content-type'), 'application/pdf')
  assert.match(download.headers.get('content-disposition'), /^attachment; filename="pan-[a-f0-9]{8}\.pdf"$/)
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), pdf('pan'))
  assert.equal((await operator.page('/partner-document/' + stored.id)).status, 200)
  assert.equal((await outsider.page('/partner-document/' + stored.id)).status, 404)
  const files = await readdir(join(directory, 'documents'))
  for (const file of files) await writeFile(join(directory, 'documents', file), 'tampered')
  assert.equal((await applicant.page('/partner-document/' + stored.id)).status, 410)
  // Uploading the same file again repairs the damaged copy for every row that points to it.
  await result(uploadDocument(applicant, 'north', 'pan'))
  const repaired = await applicant.page('/partner-document/' + stored.id)
  assert.equal(repaired.status, 200)
  assert.deepEqual(Buffer.from(await repaired.arrayBuffer()), pdf('pan'))
  assert.ok(!(await readdir(join(directory, 'documents'))).some(name => name.startsWith('.')), 'no temporary files left')

  // The browser form posts the same upload with its CSRF field; a missing field is refused.
  const form = new FormData()
  for (const [key, value] of Object.entries({ commandId: randomUUID(), org: 'north', kind: 'other' })) form.set(key, value)
  form.set('file', new Blob([pdf('web')]), 'web.pdf')
  assert.equal((await applicant.webUpload(form)).status, 403)
  form.set('csrf', applicant.csrf)
  const posted = await applicant.webUpload(form)
  assert.equal(posted.status, 303)
  assert.equal(posted.headers.get('location'), '/partner')

  // Every change is in the append-only history, without the full account number.
  const history = (await result(operator('/partner-review'))).queue.find(item => item.id === 'north').history
  assert.ok(history.some(item => item.action === 'bank_verified') && history.some(item => item.action === 'address_rejected'))
  // PAN is masked; it still appears inside the GSTIN, which is public on the GST portal.
  assert.ok(!JSON.stringify(history).includes('444455556666') && !JSON.stringify(history).replaceAll(profile.gstin, '').includes(pan))
})

test('approval waits for verification; payouts wait while a new bank account is unverified', async t => {
  const { login } = await fixture(t)
  const [applicant, operator, seller, finance, customer] = await Promise.all([
    login('seller-applicant'), login('operator'), login('seller'), login('finance'), login('customer')])
  await result(applicant('/product-action', { action: 'apply_seller', commandId: randomUUID(), city: 'bengaluru', org: 'north', note: 'Synthetic' }))
  const approve = () => operator('/product-action', { action: 'review_seller', commandId: randomUUID(), city: 'bengaluru', org: 'north', decision: 'approved' })
  await result(approve(), 409)
  await verifyPartner(applicant, operator, 'north')
  await result(approve())

  // Cedar Supply was approved before 0.12.0: listed for verification, payouts not blocked until it gives bank details.
  assert.ok((await result(operator('/partner-review'))).unverified.some(item => item.id === 'supply'))
  const sale = async () => {
    const { id } = await result(customer('/checkout', { listing: 'tools', expectedPrice: '89900', key: randomUUID(), zone: 'Indiranagar' }))
    for (const action of ['pack', 'ship', 'deliver']) await result(seller('/action', { id, action, note: 'Synthetic delivery' }))
    return id
  }
  const first = await sale()
  await result(partnerCommand(seller, 'set_bank', { ...bank, org: 'supply', holder_name: 'Cedar Supply' }))
  const second = await sale()
  const held = await result(finance('/action', { id: second, action: 'payout' }), 409)
  assert.match(held.error, /Payout on hold/)
  await result(finance('/action', { id: first, action: 'payout' }), 409)
  // Up to 20 open (pending or rejected) documents; accepted ones are history and never block fresh proof.
  for (let index = 0; index < 20; index += 1) await result(uploadDocument(seller, 'supply', 'other', pdf('other ' + index)))
  await result(uploadDocument(seller, 'supply', 'bank_proof'), 409)
  for (const doc of (await result(operator('/partner-review'))).queue.find(item => item.id === 'supply').documents) {
    await result(partnerCommand(operator, 'review_document', { document: doc.id, decision: 'accepted' }))
  }
  await result(uploadDocument(seller, 'supply', 'bank_proof'))
  const proof = (await result(operator('/partner-review'))).queue.find(item => item.id === 'supply').documents.find(item => item.kind === 'bank_proof')
  await result(partnerCommand(operator, 'review_document', { document: proof.id, decision: 'accepted' }))
  await result(partnerCommand(operator, 'verify', { org: 'supply', item: 'bank', decision: 'verified' }))
  await result(finance('/action', { id: second, action: 'payout' }))
})
