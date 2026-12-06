/**
 * payment-providers.mjs · Payment provider adapters: what each provider can do, how its webhooks are signed and
 *   shaped, and what a split-settlement instruction looks like in its terms.
 *
 * Why: the owner's rule for stage 4 is "build every option and keep them open" (DEC-23). A marketplace that is
 *   written against one provider has to be rebuilt when that provider stalls, changes terms or is unavailable in a
 *   city. Every provider here sits behind the same small contract, so routing, failover and reconciliation
 *   (gateways.mjs) never depend on one of them.
 * Purpose: one adapter per provider: Razorpay Route, Cashfree Easy Split, PayU Split, Juspay (orchestration over
 *   several gateways), a self-managed nodal/escrow bank account, and the existing sandbox simulator.
 * Responsibilities: declare capabilities; verify a webhook's signature on the raw body (timing-safe); turn a
 *   provider webhook into a neutral event {eventId, type, ref, amount, currency}; build a provider-shaped webhook for
 *   sandbox rehearsal; build the settlement payload for a split; convert provider rupee strings to paise exactly.
 * Shapes and signature schemes follow each provider's public documentation as of December 2026 (Razorpay: HMAC-SHA256
 *   hex of the raw body in X-Razorpay-Signature, event id in x-razorpay-event-id; Cashfree: base64 HMAC-SHA256 of
 *   timestamp + raw body; PayU: SHA-512 reverse hash; Juspay: HTTP Basic auth). They are modelled, not certified:
 *   each must be checked against the provider's own sandbox before live use.
 * Must never: hold or log a secret value; call a network; use floating point for money (amounts are integer paise;
 *   rupee strings are parsed digit by digit); accept a webhook whose signature does not match.
 * Dependencies: node:crypto. Consumers: gateways.mjs.
 * Position: integration layer (adapters), below the gateways domain module.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

const same = (a, b) => {
  const left = Buffer.from(String(a ?? ''))
  const right = Buffer.from(String(b ?? ''))
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right)
}
const hmac = (secret, text, encoding = 'hex') => createHmac('sha256', secret).update(text).digest(encoding)
const short = id => id.replaceAll('-', '').slice(0, 14)

// "1499", "1499.5", "1499.50" → 149950 paise. Anything else (more than two decimals, signs, exponents) is refused.
export function rupeesToPaise(value) {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(String(value ?? '').trim())
  return match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : null
}
export const paiseToRupees = paise => `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, '0')}`

// type: captured | failed | refunded | other
const neutral = (eventId, type, ref, amount, currency) => ({ eventId: String(eventId ?? ''), type, ref: String(ref ?? ''), amount, currency })

const razorpay = {
  id: 'razorpay_route', name: 'Razorpay Route', kind: 'split', docs: 'https://razorpay.com/docs/payments/route/',
  capabilities: { split_at_order: true, split_after_capture: true, hold_and_release: true, transfer_reversal: true,
    partial_refund: true, upi: true, cards: true, netbanking: true, wallets: true, emi: true },
  webhook: 'HMAC-SHA256 (hex) of the raw body with the webhook secret, header X-Razorpay-Signature; event id header x-razorpay-event-id',
  orderRef: attempt => 'order_' + short(attempt),
  buildWebhook({ type, ref, amount, currency, eventId }, secret) {
    const body = JSON.stringify({ entity: 'event', event: type === 'captured' ? 'payment.captured' : 'payment.failed',
      payload: { payment: { entity: { id: 'pay_' + short(eventId), order_id: ref, amount, currency, status: type === 'captured' ? 'captured' : 'failed' } } } })
    return { body, headers: { 'content-type': 'application/json', 'x-razorpay-signature': hmac(secret, body), 'x-razorpay-event-id': 'evt_' + short(eventId) } }
  },
  verify: (raw, headers, secret) => same(headers['x-razorpay-signature'], hmac(secret, raw)),
  parse(raw, headers) {
    const data = JSON.parse(raw)
    const payment = data?.payload?.payment?.entity ?? {}
    const type = data.event === 'payment.captured' ? 'captured' : data.event === 'payment.failed' ? 'failed' : data.event === 'refund.processed' ? 'refunded' : 'other'
    return neutral(headers['x-razorpay-event-id'], type, payment.order_id, Number.isSafeInteger(payment.amount) ? payment.amount : null, payment.currency)
  },
  transfer: ({ ref, recipient, amount, currency, mode }) => ({ api: mode === 'on_capture' ? 'POST /v1/orders (transfers, on_hold=1), then PATCH /v1/transfers/:id on_hold=0' : 'POST /v1/payments/:id/transfers',
    order_id: ref, transfers: [{ account: 'acc_' + recipient, amount, currency, on_hold: mode === 'on_capture' ? 1 : 0 }] }),
}

const cashfree = {
  id: 'cashfree_split', name: 'Cashfree Easy Split', kind: 'split', docs: 'https://www.cashfree.com/docs/payments/easy-split/',
  capabilities: { split_at_order: true, split_after_capture: true, hold_and_release: true, transfer_reversal: true,
    partial_refund: true, upi: true, cards: true, netbanking: true, wallets: true, emi: true },
  webhook: 'Base64 HMAC-SHA256 of x-webhook-timestamp + raw body with the secret key, header x-webhook-signature',
  orderRef: attempt => 'cf_order_' + short(attempt),
  buildWebhook({ type, ref, amount, currency, eventId }, secret) {
    const body = JSON.stringify({ type: type === 'captured' ? 'PAYMENT_SUCCESS_WEBHOOK' : 'PAYMENT_FAILED_WEBHOOK', event_time: new Date(0).toISOString(),
      data: { order: { order_id: ref, order_amount: paiseToRupees(amount), order_currency: currency },
        payment: { cf_payment_id: short(eventId), payment_status: type === 'captured' ? 'SUCCESS' : 'FAILED', payment_amount: paiseToRupees(amount), payment_currency: currency } } })
    const timestamp = '1765000000000'
    return { body, headers: { 'content-type': 'application/json', 'x-webhook-timestamp': timestamp, 'x-webhook-signature': hmac(secret, timestamp + body, 'base64') } }
  },
  verify: (raw, headers, secret) => same(headers['x-webhook-signature'], hmac(secret, String(headers['x-webhook-timestamp'] ?? '') + raw, 'base64')),
  parse(raw) {
    const data = JSON.parse(raw)
    const type = data.type === 'PAYMENT_SUCCESS_WEBHOOK' ? 'captured' : data.type === 'PAYMENT_FAILED_WEBHOOK' ? 'failed' : data.type === 'REFUND_STATUS_WEBHOOK' ? 'refunded' : 'other'
    const payment = data?.data?.payment ?? {}
    return neutral(`${payment.cf_payment_id}:${data.type}`, type, data?.data?.order?.order_id, rupeesToPaise(payment.payment_amount), payment.payment_currency)
  },
  transfer: ({ ref, recipient, amount, mode }) => ({ api: 'POST /pg/easy-split/orders/:order_id/split', order_id: ref,
    split: [{ vendor_id: recipient, amount: paiseToRupees(amount) }], disable_split: false, settle_on_hold: mode === 'on_capture' }),
}

// PayU posts the payment outcome as a form; the reverse hash covers the fields that matter.
const payuHash = (salt, f) => createHash('sha512').update([salt, f.status, '', '', '', '', '', f.udf5 ?? '', f.udf4 ?? '', f.udf3 ?? '', f.udf2 ?? '', f.udf1 ?? '',
  f.email ?? '', f.firstname ?? '', f.productinfo ?? '', f.amount, f.txnid, f.key].join('|')).digest('hex')
const payu = {
  id: 'payu_split', name: 'PayU Split Payments', kind: 'split', docs: 'https://docs.payu.in/docs/split-payments',
  capabilities: { split_at_order: true, split_after_capture: true, hold_and_release: true, transfer_reversal: true,
    partial_refund: true, upi: true, cards: true, netbanking: true, wallets: true, emi: true },
  webhook: 'SHA-512 reverse hash: salt|status||||||udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key, in the form field hash',
  orderRef: attempt => 'txn_' + short(attempt),
  buildWebhook({ type, ref, amount, eventId }, secret, key) {
    const fields = { mihpayid: short(eventId), status: type === 'captured' ? 'success' : 'failure', txnid: ref, amount: paiseToRupees(amount),
      productinfo: 'Get It All order', firstname: 'Customer', email: 'customer@example.invalid', key }
    fields.hash = payuHash(secret, fields)
    return { body: new URLSearchParams(fields).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } }
  },
  verify(raw, headers, secret, key) {
    const fields = Object.fromEntries(new URLSearchParams(raw))
    return fields.key === key && same(fields.hash, payuHash(secret, fields))
  },
  parse(raw) {
    const f = Object.fromEntries(new URLSearchParams(raw))
    return neutral(f.mihpayid, f.status === 'success' ? 'captured' : f.status === 'failure' ? 'failed' : 'other', f.txnid, rupeesToPaise(f.amount), 'INR')
  },
  transfer: ({ ref, recipient, amount }) => ({ api: 'POST /split-settlement (splitRequest)', txnid: ref,
    splitRequest: { type: 'absolute', splitInfo: { [recipient]: { aggregatorSubTxnId: ref + '-' + recipient, aggregatorSubAmt: paiseToRupees(amount) } } } }),
}

const juspay = {
  id: 'juspay', name: 'Juspay (orchestration)', kind: 'orchestrator', docs: 'https://docs.juspay.io/',
  capabilities: { split_at_order: true, split_after_capture: true, hold_and_release: true, transfer_reversal: true,
    partial_refund: true, upi: true, cards: true, netbanking: true, wallets: true, emi: true, routes_across_gateways: true },
  // Basic auth proves the sender, not the body: before live use a webhook must be confirmed with the order status API.
  bodySigned: false,
  webhook: 'HTTP Basic authorization with the username and password set in the Juspay dashboard (secret = "username:password"); the body is not signed, so live use must confirm each event with the order status API',
  orderRef: attempt => 'jp_' + short(attempt),
  buildWebhook({ type, ref, amount, currency, eventId }, secret) {
    const body = JSON.stringify({ id: 'evt_' + short(eventId), event_name: type === 'captured' ? 'ORDER_SUCCEEDED' : 'ORDER_FAILED',
      content: { order: { order_id: ref, amount: paiseToRupees(amount), currency, status: type === 'captured' ? 'CHARGED' : 'AUTHORIZATION_FAILED' } } })
    return { body, headers: { 'content-type': 'application/json', authorization: 'Basic ' + Buffer.from(secret).toString('base64') } }
  },
  verify: (raw, headers, secret) => same(headers.authorization, 'Basic ' + Buffer.from(secret).toString('base64')),
  parse(raw) {
    const data = JSON.parse(raw)
    const order = data?.content?.order ?? {}
    const type = data.event_name === 'ORDER_SUCCEEDED' ? 'captured' : data.event_name === 'ORDER_FAILED' ? 'failed' : data.event_name === 'ORDER_REFUNDED' ? 'refunded' : 'other'
    return neutral(data.id, type, order.order_id, rupeesToPaise(order.amount), order.currency)
  },
  transfer: ({ ref, recipient, amount }) => ({ api: 'POST /orders (metadata.split_settlement_details)', order_id: ref,
    split_settlement_details: { marketplace: { amount: null }, mdr_borne_by: 'MARKETPLACE', vendor: { split: [{ sub_mid: recipient, amount: paiseToRupees(amount) }] } } }),
}

const nodal = {
  id: 'nodal_escrow', name: 'Nodal or escrow bank account (self-managed)', kind: 'self', docs: 'RBI payment-aggregator rules: escrow with a scheduled commercial bank',
  capabilities: { split_at_order: false, split_after_capture: true, hold_and_release: true, transfer_reversal: false,
    partial_refund: true, upi: true, cards: false, netbanking: true, wallets: false, emi: false, bank_payout_file: true },
  webhook: 'Bank credit notification, HMAC-SHA256 (hex) of the raw body in x-bank-signature (the bank\'s own scheme replaces this)',
  orderRef: attempt => 'esc_' + short(attempt),
  buildWebhook({ type, ref, amount, currency, eventId }, secret) {
    const body = JSON.stringify({ event_id: 'bank_' + short(eventId), type: type === 'captured' ? 'credit.received' : 'credit.failed', reference: ref, amount_paise: amount, currency })
    return { body, headers: { 'content-type': 'application/json', 'x-bank-signature': hmac(secret, body) } }
  },
  verify: (raw, headers, secret) => same(headers['x-bank-signature'], hmac(secret, raw)),
  parse(raw) {
    const data = JSON.parse(raw)
    const type = data.type === 'credit.received' ? 'captured' : data.type === 'credit.failed' ? 'failed' : 'other'
    return neutral(data.event_id, type, data.reference, Number.isSafeInteger(data.amount_paise) ? data.amount_paise : null, data.currency)
  },
  transfer: ({ ref, recipient, amount, currency }) => ({ api: 'Bank payout file row (NEFT/IMPS/RTGS)', debit: 'escrow', beneficiary: recipient,
    amount: paiseToRupees(amount), currency, narration: 'Get It All settlement ' + ref }),
}

const simulator = {
  id: 'simulator', name: 'Sandbox simulator', kind: 'sandbox', docs: 'Built in: operators record captures by hand',
  capabilities: { split_at_order: false, split_after_capture: true, hold_and_release: true, transfer_reversal: true,
    partial_refund: true, upi: true, cards: true, netbanking: true, wallets: true, emi: false },
  webhook: 'None: an operator records the capture on the order or booking page',
  orderRef: attempt => 'sim_' + short(attempt),
  buildWebhook: null, verify: () => false, parse: null,
  transfer: ({ ref, recipient, amount }) => ({ api: 'Simulated transfer', reference: ref, to: recipient, amount }),
}

export const PROVIDERS = Object.freeze(Object.fromEntries([razorpay, cashfree, payu, juspay, nodal, simulator].map(item => [item.id, Object.freeze(item)])))
export const providerIds = Object.keys(PROVIDERS)
