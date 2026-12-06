/**
 * partner-support.test.mjs · Test helper: take a synthetic business through partner verification (DEC-17).
 *
 * Why: several test files approve a new distributor or provider, which from 0.12.0 needs a verified business first.
 * Must never: hold tests of its own, use real PAN, GSTIN or bank numbers, or reach the network.
 * Dependencies: partners.mjs (GSTIN check character). Consumers: marketplace.test.mjs, sandbox.test.mjs, partners.test.mjs.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { gstinCheck } from './partners.mjs'

export const pdf = text => Buffer.from(`%PDF-1.4\n% synthetic ${text}\n%%EOF\n`)
export const syntheticGstin = (pan, state = '29') => state + pan + '1Z' + gstinCheck(state + pan + '1Z')

async function ok(response, status = 200) {
  const received = await response
  const payload = await received.json()
  assert.equal(received.status, status, JSON.stringify(payload))
  return payload
}
// Clients are the JSON API helpers of each test file: client(path, fields) plus client.upload(formData).
export const partnerCommand = (client, action, extra = {}) => client('/partner-action', { action, commandId: randomUUID(), ...extra })
export function uploadDocument(client, org, kind, bytes = pdf(kind), name = kind + '.pdf') {
  const form = new FormData()
  form.set('commandId', randomUUID())
  form.set('org', org)
  form.set('kind', kind)
  form.set('file', new Blob([bytes]), name)
  return client.upload(form)
}

export async function verifyPartner(member, reviewer, org, pan = 'AAAPZ1234C') {
  await ok(partnerCommand(member, 'save_profile', { org, legal_name: 'Synthetic ' + org, business_type: 'proprietorship', pan,
    gst_status: 'registered', gstin: syntheticGstin(pan), state_code: '29', address: '1 Synthetic Road, Bengaluru', phone: '9000000000' }))
  await ok(partnerCommand(member, 'set_bank', { org, holder_name: 'Synthetic ' + org, ifsc: 'SYNT0000001',
    account_number: '000123456789', account_confirm: '000123456789' }))
  for (const kind of ['pan', 'gst_certificate', 'bank_proof']) await ok(uploadDocument(member, org, kind))
  const { queue } = await ok(reviewer('/partner-review'))
  for (const doc of queue.find(item => item.id === org).documents.filter(item => item.state === 'pending')) {
    await ok(partnerCommand(reviewer, 'review_document', { document: doc.id, decision: 'accepted' }))
  }
  for (const item of ['identity', 'tax', 'address', 'bank']) await ok(partnerCommand(reviewer, 'verify', { org, item, decision: 'verified' }))
}
