/**
 * Payment gateway adapters: one contract, three implementations (sandbox, Razorpay, Cashfree).
 *
 * Why it exists: every provider sits behind an adapter and no provider SDK is called from business modules
 *   (AGENTS.md); GETITALL must be able to switch or fall back between gateways by a setting, and a forged webhook
 *   must never mark an order paid (threat T3).
 * Purpose: create a gateway order for a checkout; verify a webhook against the raw body (Razorpay: hex HMAC-SHA256 of
 *   the body with the webhook secret, header X-Razorpay-Signature; Cashfree: base64 HMAC-SHA256 of timestamp + body
 *   with the client secret, headers x-webhook-timestamp and x-webhook-signature; sandbox: hex HMAC-SHA256 with a key
 *   derived from GETITALL_SECRET_KEY); turn a webhook into one normalised event; ask a gateway for an order's state;
 *   refund a captured payment. Amounts are integer paise inside GETITALL; Cashfree's rupee amounts are converted digit
 *   by digit.
 * Must never: trust a webhook whose signature does not match the raw body, compare signatures in non-constant time,
 *   log keys or full payloads with personal data, use floating-point money, or let the sandbox run in production.
 * Dependencies: node:crypto, fetch, @getitall/env (keys). Consumers: payments.service.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { RuntimeEnv } from '@getitall/env';

export type GatewayName = 'sandbox' | 'razorpay' | 'cashfree';
export const GATEWAYS: readonly GatewayName[] = ['sandbox', 'razorpay', 'cashfree'];

export interface GatewayOrder {
  gatewayOrderId: string;
  /** What the customer's browser or app needs to open the gateway's payment page. Never a secret. */
  client: Record<string, string | number>;
}
export interface GatewayEvent {
  eventId: string;
  kind: 'captured' | 'failed' | 'refunded' | 'refund_failed' | 'other';
  gatewayOrderId: string | null;
  gatewayPaymentId: string | null;
  amountPaise: number | null;
  reason?: string;
  /** Refund events: the gateway's refund id, and our own reference (RF-…) when the gateway echoes it. */
  gatewayRefundId?: string | null;
  refundReference?: string | null;
}
export interface GatewayStatus { state: 'paid' | 'pending' | 'failed'; gatewayPaymentId: string | null; amountPaise: number | null }
export interface GatewayRefund { gatewayRefundId: string; state: 'processed' | 'pending' | 'failed' }

export interface PaymentGateway {
  readonly name: GatewayName;
  createOrder(input: { reference: string; amountPaise: number; customerId: string; phone: string; name: string }): Promise<GatewayOrder>;
  verify(rawBody: string, headers: Record<string, string | undefined>): boolean;
  parse(rawBody: string, headers: Record<string, string | undefined>): GatewayEvent;
  status(gatewayOrderId: string): Promise<GatewayStatus | null>;
  refund(input: { gatewayOrderId: string; gatewayPaymentId: string; amountPaise: number; reference: string }): Promise<GatewayRefund>;
}

export class GatewayError extends Error {}
/** The request may or may not have reached the gateway (network error or timeout): never assume either. */
export class GatewayNoAnswer extends GatewayError {}

/** 12345 → "123.45" (integer arithmetic only). */
export function paiseToRupees(paise: number): string {
  if (!Number.isSafeInteger(paise) || paise < 0) throw new GatewayError('amount must be whole paise');
  return `${Math.trunc(paise / 100)}.${String(paise % 100).padStart(2, '0')}`;
}

/** 123.45, "123.4" or 123 → paise, read digit by digit; null when it is not an amount. */
export function rupeesToPaise(value: unknown): number | null {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const hmacHex = (key: string | Buffer, text: string) => createHmac('sha256', key).update(text, 'utf8').digest('hex');
export const hmacBase64 = (key: string | Buffer, text: string) => createHmac('sha256', key).update(text, 'utf8').digest('base64');

async function http(url: string, init: { method: string; headers: Record<string, string>; body?: unknown }): Promise<any> {
  let response: Response;
  try {
    response = await fetch(url, { method: init.method, headers: { 'content-type': 'application/json', ...init.headers }, body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    throw new GatewayNoAnswer(`the gateway did not answer (${(error as Error).name})`);
  }
  const text = await response.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!response.ok) throw new GatewayError(`the gateway answered ${response.status}${data?.error?.description ? `: ${String(data.error.description).slice(0, 200)}` : data?.message ? `: ${String(data.message).slice(0, 200)}` : ''}`);
  return data;
}

// ── sandbox: no money moves; for tests and staging only ─────────────────────────────────────────────────────────
export class SandboxGateway implements PaymentGateway {
  readonly name = 'sandbox' as const;
  constructor(private readonly key: Buffer) {}

  /** Signs a sandbox webhook (used by the sandbox pay screen and tests). */
  sign(rawBody: string): string { return hmacHex(this.key, rawBody); }

  async createOrder(input: { reference: string }): Promise<GatewayOrder> {
    return { gatewayOrderId: `sbx_${input.reference}`, client: { gateway: 'sandbox', orderId: `sbx_${input.reference}` } };
  }
  verify(rawBody: string, headers: Record<string, string | undefined>): boolean {
    const given = headers['x-sandbox-signature'];
    return !!given && sameText(given, this.sign(rawBody));
  }
  parse(rawBody: string): GatewayEvent {
    const body = JSON.parse(rawBody);
    return {
      eventId: String(body.id), kind: body.event === 'payment.captured' ? 'captured' : body.event === 'payment.failed' ? 'failed' : 'other',
      gatewayOrderId: body.orderId ?? null, gatewayPaymentId: body.paymentId ?? null, amountPaise: Number.isSafeInteger(body.amountPaise) ? body.amountPaise : null, reason: body.reason,
    };
  }
  async status(): Promise<GatewayStatus | null> { return null; }
  async refund(input: { reference: string }): Promise<GatewayRefund> { return { gatewayRefundId: `sbx_rfnd_${input.reference}`, state: 'processed' }; }
}

// ── Razorpay: Orders API, webhooks signed with the webhook secret ──────────────────────────────────────────────
export class RazorpayGateway implements PaymentGateway {
  readonly name = 'razorpay' as const;
  private readonly base = 'https://api.razorpay.com/v1';
  constructor(private readonly keys: NonNullable<RuntimeEnv['razorpay']>) {}

  private get auth() { return { authorization: `Basic ${Buffer.from(`${this.keys.keyId}:${this.keys.keySecret}`).toString('base64')}` }; }

  async createOrder(input: { reference: string; amountPaise: number; customerId: string }): Promise<GatewayOrder> {
    const order = await http(`${this.base}/orders`, { method: 'POST', headers: this.auth, body: { amount: input.amountPaise, currency: 'INR', receipt: input.reference, notes: { checkout: input.reference } } });
    if (!order?.id || order.amount !== input.amountPaise) throw new GatewayError('Razorpay created an order for a different amount');
    return { gatewayOrderId: order.id, client: { gateway: 'razorpay', keyId: this.keys.keyId, orderId: order.id, amount: input.amountPaise, currency: 'INR' } };
  }
  verify(rawBody: string, headers: Record<string, string | undefined>): boolean {
    const given = headers['x-razorpay-signature'];
    return !!given && sameText(given, hmacHex(this.keys.webhookSecret, rawBody));
  }
  parse(rawBody: string, headers: Record<string, string | undefined>): GatewayEvent {
    const body = JSON.parse(rawBody);
    const payment = body?.payload?.payment?.entity ?? null;
    const refund = body?.payload?.refund?.entity ?? null;
    const kind = body.event === 'payment.captured' || body.event === 'order.paid' ? 'captured' : body.event === 'payment.failed' ? 'failed'
      : body.event === 'refund.processed' ? 'refunded' : body.event === 'refund.failed' ? 'refund_failed' : 'other';
    return {
      eventId: headers['x-razorpay-event-id'] ?? `${body.event}:${payment?.id ?? refund?.id ?? body.created_at}`, kind,
      gatewayOrderId: payment?.order_id ?? body?.payload?.order?.entity?.id ?? null, gatewayPaymentId: payment?.id ?? refund?.payment_id ?? null,
      amountPaise: Number.isSafeInteger(refund?.amount ?? payment?.amount) ? (refund?.amount ?? payment?.amount) : null, reason: payment?.error_description ?? undefined,
      gatewayRefundId: refund?.id ?? null, refundReference: refund?.receipt ?? refund?.notes?.refund ?? null,
    };
  }
  async status(gatewayOrderId: string): Promise<GatewayStatus> {
    const list = await http(`${this.base}/orders/${encodeURIComponent(gatewayOrderId)}/payments`, { method: 'GET', headers: this.auth });
    const items: any[] = Array.isArray(list?.items) ? list.items : [];
    const captured = items.find((p) => p.status === 'captured');
    if (captured) return { state: 'paid', gatewayPaymentId: captured.id, amountPaise: captured.amount };
    return { state: items.length && items.every((p) => p.status === 'failed') ? 'failed' : 'pending', gatewayPaymentId: null, amountPaise: null };
  }
  async refund(input: { gatewayPaymentId: string; amountPaise: number; reference: string }): Promise<GatewayRefund> {
    const refund = await http(`${this.base}/payments/${encodeURIComponent(input.gatewayPaymentId)}/refund`, { method: 'POST', headers: this.auth, body: { amount: input.amountPaise, receipt: input.reference, notes: { refund: input.reference } } });
    return { gatewayRefundId: refund.id, state: refund.status === 'processed' ? 'processed' : refund.status === 'failed' ? 'failed' : 'pending' };
  }
}

// ── Cashfree Payments (PG API 2023-08-01): webhooks signed with the client secret over timestamp + body ─────────
export class CashfreeGateway implements PaymentGateway {
  readonly name = 'cashfree' as const;
  private readonly base: string;
  constructor(private readonly keys: NonNullable<RuntimeEnv['cashfree']>) {
    this.base = keys.environment === 'production' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg';
  }

  private get headers() { return { 'x-client-id': this.keys.appId, 'x-client-secret': this.keys.secretKey, 'x-api-version': '2023-08-01' }; }

  async createOrder(input: { reference: string; amountPaise: number; customerId: string; phone: string; name: string }): Promise<GatewayOrder> {
    const order = await http(`${this.base}/orders`, {
      method: 'POST', headers: this.headers,
      body: { order_id: input.reference, order_amount: Number(paiseToRupees(input.amountPaise)), order_currency: 'INR', customer_details: { customer_id: input.customerId, customer_phone: input.phone.replace(/^\+91/, ''), customer_name: input.name } },
    });
    if (rupeesToPaise(order?.order_amount) !== input.amountPaise) throw new GatewayError('Cashfree created an order for a different amount');
    return { gatewayOrderId: order.order_id, client: { gateway: 'cashfree', orderId: order.order_id, paymentSessionId: order.payment_session_id, mode: this.keys.environment } };
  }
  verify(rawBody: string, headers: Record<string, string | undefined>): boolean {
    const given = headers['x-webhook-signature'];
    const timestamp = headers['x-webhook-timestamp'];
    return !!given && !!timestamp && sameText(given, hmacBase64(this.keys.secretKey, timestamp + rawBody));
  }
  parse(rawBody: string, headers: Record<string, string | undefined>): GatewayEvent {
    const body = JSON.parse(rawBody);
    const payment = body?.data?.payment ?? {};
    const refund = body?.data?.refund ?? null;
    const kind = body.type === 'PAYMENT_SUCCESS_WEBHOOK' ? 'captured' : body.type === 'PAYMENT_FAILED_WEBHOOK' ? 'failed'
      : body.type === 'REFUND_STATUS_WEBHOOK' && refund?.refund_status === 'SUCCESS' ? 'refunded'
        : body.type === 'REFUND_STATUS_WEBHOOK' && ['CANCELLED', 'FAILED'].includes(refund?.refund_status) ? 'refund_failed' : 'other';
    return {
      eventId: headers['x-idempotency-key'] ?? `${body.type}:${payment.cf_payment_id ?? refund?.cf_refund_id ?? headers['x-webhook-timestamp']}`, kind,
      gatewayOrderId: body?.data?.order?.order_id ?? refund?.order_id ?? null, gatewayPaymentId: payment.cf_payment_id !== undefined ? String(payment.cf_payment_id) : null,
      amountPaise: rupeesToPaise(refund?.refund_amount ?? payment.payment_amount), reason: payment.payment_message ?? refund?.status_description ?? undefined,
      gatewayRefundId: refund?.cf_refund_id !== undefined && refund?.cf_refund_id !== null ? String(refund.cf_refund_id) : null, refundReference: refund?.refund_id ?? null,
    };
  }
  async status(gatewayOrderId: string): Promise<GatewayStatus> {
    const payments = await http(`${this.base}/orders/${encodeURIComponent(gatewayOrderId)}/payments`, { method: 'GET', headers: this.headers });
    const items: any[] = Array.isArray(payments) ? payments : [];
    const paid = items.find((p) => p.payment_status === 'SUCCESS');
    if (paid) return { state: 'paid', gatewayPaymentId: String(paid.cf_payment_id), amountPaise: rupeesToPaise(paid.payment_amount) };
    return { state: items.length && items.every((p) => p.payment_status === 'FAILED') ? 'failed' : 'pending', gatewayPaymentId: null, amountPaise: null };
  }
  async refund(input: { gatewayOrderId: string; amountPaise: number; reference: string }): Promise<GatewayRefund> {
    const refund = await http(`${this.base}/orders/${encodeURIComponent(input.gatewayOrderId)}/refunds`, { method: 'POST', headers: this.headers, body: { refund_amount: Number(paiseToRupees(input.amountPaise)), refund_id: input.reference } });
    return { gatewayRefundId: String(refund.cf_refund_id ?? input.reference), state: refund.refund_status === 'SUCCESS' ? 'processed' : refund.refund_status === 'CANCELLED' ? 'failed' : 'pending' };
  }
}

/** The gateways this server can use: sandbox outside production (and when a secret key exists), others when their keys are set. */
export function gatewaysFrom(env: RuntimeEnv): Map<GatewayName, PaymentGateway> {
  const map = new Map<GatewayName, PaymentGateway>();
  if (env.environment !== 'production' && env.secretKey) map.set('sandbox', new SandboxGateway(createHmac('sha256', env.secretKey).update('getitall-sandbox-gateway').digest()));
  if (env.razorpay) map.set('razorpay', new RazorpayGateway(env.razorpay));
  if (env.cashfree) map.set('cashfree', new CashfreeGateway(env.cashfree));
  return map;
}
