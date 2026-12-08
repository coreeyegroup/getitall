/**
 * Payments module: the one payment of each checkout, its gateway order, the gateway events and the money ledger.
 *
 * Why it exists: money is only real when a gateway says so in a signed message or a status answer, and every rupee
 *   must trace to an entry (blueprint Phase 3, "two payment gateways behind one adapter"; AGENTS.md money guardrails;
 *   threat T3).
 * Purpose: choose the gateway for a place (setting `payments.gateway`, falling back to `payments.gateway_fallback`
 *   when the first has no keys here or does not answer); record the payment with a checkout; open the gateway order
 *   after the checkout commits; take webhooks (raw body, signature first, each event stored once, amount and order
 *   matched against our record); ask the gateway when the customer returns; tell the orders module when money is
 *   captured; expire unpaid payments; let a tester pay in the sandbox (never in production).
 * Must never: mark a payment captured without a verified event or a gateway status answer for the same order and
 *   amount, process the same gateway event twice, write an entry outside the transaction that changes the payment,
 *   or hold money as a floating-point number.
 * Dependencies: core (db, access, errors), audit, settings, ./gateways, @getitall/env. Consumers:
 *   payments.controller, orders (checkout).
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import { scopesFor } from '@getitall/permissions';
import type { RuntimeEnv } from '@getitall/env';
import type { PoolClient } from 'pg';
import { RUNTIME_ENV } from '../tokens';
import type { Actor, RequestMeta } from '../core/actor';
import { DbService, type Db } from '../core/db.service';
import { conflict, forbidden, notFound, ProblemError, unavailable } from '../core/errors';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { GatewayError, gatewaysFrom, SandboxGateway, type GatewayEvent, type GatewayName, type PaymentGateway } from './gateways';

export interface CapturedPayment { paymentId: string; checkoutId: string; amountPaise: number; gateway: string; gatewayPaymentId: string | null }
type CaptureHandler = (client: PoolClient, payment: CapturedPayment) => Promise<void>;

const PAYMENT = `p.id, p.checkout_id as "checkoutId", p.method, p.gateway, p.gateway_order_id as "gatewayOrderId", p.gateway_payment_id as "gatewayPaymentId",
  p.amount_paise::int as "amountPaise", p.captured_paise::int as "capturedPaise", p.status, p.failure_reason as "failureReason", p.created_at as "createdAt", p.updated_at as "updatedAt"`;

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger('payments');
  private readonly gateways: Map<GatewayName, PaymentGateway>;
  private onCaptured: CaptureHandler | null = null;

  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    @Inject(RUNTIME_ENV) private readonly env: RuntimeEnv,
  ) {
    this.gateways = gatewaysFrom(env);
  }

  /** The orders module registers what happens when a checkout's money is captured (same transaction). */
  handleCaptured(handler: CaptureHandler): void {
    if (this.onCaptured) throw new Error('capture handler registered twice');
    this.onCaptured = handler;
  }

  /** Which gateways this server has keys for (for the console and the settings screen). */
  available(): GatewayName[] { return [...this.gateways.keys()]; }

  /** The gateway to use at a place, and the fallback when there is one. Throws 503 when neither is usable here. */
  async choose(db: Db, nodeId: string): Promise<{ primary: GatewayName; fallback: GatewayName | null }> {
    const first = await this.settings.value<GatewayName>('payments.gateway', nodeId, db);
    const second = await this.settings.value<GatewayName | 'none'>('payments.gateway_fallback', nodeId, db);
    const usable = [first, second].filter((g): g is GatewayName => g !== 'none' && this.gateways.has(g as GatewayName));
    if (!usable.length) throw unavailable(`Online payment is not connected here yet (gateway ${first}${second !== 'none' ? ` or ${second}` : ''} has no keys on this server).`);
    return { primary: usable[0], fallback: usable[1] ?? null };
  }

  async create(client: PoolClient, input: { checkoutId: string; method: 'online' | 'cod'; amountPaise: number; gateway: GatewayName | 'cod' }) {
    const id = uuidv7();
    await client.query(`insert into payments.payments (id, checkout_id, method, gateway, amount_paise, status) values ($1, $2, $3, $4, $5, $6)`,
      [id, input.checkoutId, input.method, input.gateway, input.amountPaise, input.method === 'cod' ? 'cod_pending' : 'created']);
    return id;
  }

  /** Opens the gateway order after the checkout committed; tries the fallback once if the first gateway fails. */
  async openGatewayOrder(paymentId: string, input: { reference: string; customerId: string; phone: string; name: string; fallback: GatewayName | null }) {
    const payment = await this.load(this.db.pool, paymentId);
    const tries: GatewayName[] = [payment.gateway as GatewayName, ...(input.fallback && input.fallback !== payment.gateway ? [input.fallback] : [])];
    let lastError: unknown = null;
    for (const name of tries) {
      const gateway = this.gateways.get(name);
      if (!gateway) continue;
      try {
        const order = await gateway.createOrder({ reference: input.reference, amountPaise: payment.amountPaise, customerId: input.customerId, phone: input.phone, name: input.name });
        await this.db.pool.query(`update payments.payments set gateway = $2, gateway_order_id = $3, version = version + 1, updated_at = now() where id = $1`, [paymentId, name, order.gatewayOrderId]);
        return order.client;
      } catch (error) {
        lastError = error;
        this.logger.warn(`gateway ${name} could not open an order for ${input.reference}: ${(error as Error).message}`);
      }
    }
    throw unavailable(`The payment gateway could not start the payment${lastError instanceof GatewayError ? ` (${lastError.message})` : ''}. Try again in a minute.`);
  }

  private async load(db: Db, id: string, lock = false) {
    const row = (await db.query(`select ${PAYMENT} from payments.payments p where p.id = $1 ${lock ? 'for update' : ''}`, [id])).rows[0];
    if (!row) throw notFound('Payment');
    return row;
  }

  async forCheckout(db: Db, checkoutId: string) {
    return (await db.query(`select ${PAYMENT} from payments.payments p where p.checkout_id = $1`, [checkoutId])).rows[0] ?? null;
  }

  // ── gateway messages ─────────────────────────────────────────────────────────────────────────────────────────
  /** A webhook: verified against the raw body first, stored once, then applied. */
  async webhook(gatewayName: string, rawBody: string, headers: Record<string, string | undefined>, meta: RequestMeta) {
    const gateway = this.gateways.get(gatewayName as GatewayName);
    if (!gateway) throw notFound('Payment gateway');
    if (!gateway.verify(rawBody, headers)) {
      this.logger.warn(`rejected a ${gatewayName} webhook with a bad signature (request ${meta.requestId ?? '?'})`);
      throw new ProblemError(401, 'bad_signature', 'The signature does not match.');
    }
    let event: GatewayEvent;
    try { event = gateway.parse(rawBody, headers); } catch { throw new ProblemError(400, 'invalid_request', 'The message could not be read.'); }
    return this.apply(gateway.name, event, JSON.parse(rawBody), meta);
  }

  /** The customer is back from the gateway: ask the gateway (never the browser) whether it is paid. */
  async confirm(db: Db, checkoutId: string, meta: RequestMeta) {
    const payment = await this.forCheckout(db, checkoutId);
    if (!payment || payment.method !== 'online' || !payment.gatewayOrderId) return payment;
    if (payment.status === 'captured') return payment;
    const gateway = this.gateways.get(payment.gateway as GatewayName);
    if (!gateway) return payment;
    const status = await gateway.status(payment.gatewayOrderId).catch((error) => { this.logger.warn(`status of ${payment.gatewayOrderId} failed: ${(error as Error).message}`); return null; });
    if (status?.state === 'paid') {
      await this.apply(gateway.name, { eventId: `status:${status.gatewayPaymentId}`, kind: 'captured', gatewayOrderId: payment.gatewayOrderId, gatewayPaymentId: status.gatewayPaymentId, amountPaise: status.amountPaise }, { source: 'status', ...status }, meta);
    }
    return this.forCheckout(this.db.pool, checkoutId);
  }

  private async apply(gateway: GatewayName, event: GatewayEvent, payload: unknown, meta: RequestMeta) {
    return this.db.tx(async (client) => {
      const eventRowId = uuidv7();
      const inserted = await client.query(`insert into payments.events (id, gateway, event_id, kind, payload) values ($1, $2, $3, $4, $5) on conflict (gateway, event_id) do nothing`,
        [eventRowId, gateway, event.eventId.slice(0, 200), event.kind, payload]);
      if (!inserted.rowCount) return { duplicate: true, outcome: 'already processed' };
      const outcome = async (text: string, paymentId: string | null = null) => {
        await client.query(`update payments.events set outcome = $2, payment_id = $3 where id = $1`, [eventRowId, text, paymentId]);
        return { duplicate: false, outcome: text };
      };
      if (!event.gatewayOrderId) return outcome('no order in the message');
      const payment = (await client.query(`select ${PAYMENT} from payments.payments p where p.gateway = $1 and p.gateway_order_id = $2 for update`, [gateway, event.gatewayOrderId])).rows[0];
      if (!payment) return outcome('unknown order');
      if (event.kind === 'failed') {
        if (payment.status === 'created') await client.query(`update payments.payments set failure_reason = $2, version = version + 1, updated_at = now() where id = $1`, [payment.id, (event.reason ?? 'payment failed').slice(0, 300)]);
        return outcome('attempt failed; the customer may try again until the checkout expires', payment.id);
      }
      if (event.kind !== 'captured') return outcome('ignored', payment.id);
      if (event.amountPaise !== payment.amountPaise) {
        this.logger.error(`amount mismatch on ${gateway} order ${event.gatewayOrderId}: expected ${payment.amountPaise}, got ${event.amountPaise}`);
        return outcome(`amount mismatch: expected ${payment.amountPaise}, got ${event.amountPaise}`, payment.id);
      }
      if (payment.status === 'captured') return outcome('already captured', payment.id);
      await client.query(`update payments.payments set status = 'captured', captured_paise = $2, gateway_payment_id = $3, failure_reason = null, version = version + 1, updated_at = now() where id = $1`,
        [payment.id, payment.amountPaise, event.gatewayPaymentId]);
      await client.query(`insert into payments.entries (id, payment_id, kind, amount_paise, reference) values ($1, $2, 'captured', $3, $4)`, [uuidv7(), payment.id, payment.amountPaise, event.gatewayPaymentId]);
      await this.audit.write(client, { system: `gateway:${gateway}` }, meta, { action: 'payments.payment.captured', subjectType: 'payments.payment', subjectId: payment.id, detail: { checkoutId: payment.checkoutId, amountPaise: payment.amountPaise, gatewayPaymentId: event.gatewayPaymentId } });
      if (this.onCaptured) await this.onCaptured(client, { paymentId: payment.id, checkoutId: payment.checkoutId, amountPaise: payment.amountPaise, gateway, gatewayPaymentId: event.gatewayPaymentId });
      return outcome('captured', payment.id);
    });
  }

  /** Pays (or fails) a sandbox payment the way the gateway would: a signed webhook. Refused outside the sandbox. */
  async sandboxPay(db: Db, checkoutId: string, outcome: 'success' | 'failure', meta: RequestMeta) {
    const payment = await this.forCheckout(db, checkoutId);
    if (!payment || payment.gateway !== 'sandbox' || !payment.gatewayOrderId) throw conflict('This checkout is not paid through the sandbox.');
    const sandbox = this.gateways.get('sandbox');
    if (!(sandbox instanceof SandboxGateway)) throw forbidden('The sandbox gateway is not available on this server.');
    const body = JSON.stringify({ id: `sbx_evt_${uuidv7()}`, event: outcome === 'success' ? 'payment.captured' : 'payment.failed', orderId: payment.gatewayOrderId, paymentId: `sbx_pay_${uuidv7().slice(-12)}`, amountPaise: payment.amountPaise, reason: outcome === 'failure' ? 'Declined in the sandbox' : undefined });
    return this.webhook('sandbox', body, { 'x-sandbox-signature': sandbox.sign(body) }, meta);
  }

  /** The checkout expired or was cancelled before payment. */
  async close(client: PoolClient, checkoutId: string, status: 'expired' | 'cancelled') {
    await client.query(`update payments.payments set status = $2, version = version + 1, updated_at = now() where checkout_id = $1 and status in ('created', 'cod_pending')`, [checkoutId, status]);
  }

  // ── reading ──────────────────────────────────────────────────────────────────────────────────────────────────
  async ledger(actor: Actor, filter: { checkoutId?: string; limit: number }) {
    const scopes = scopesFor(actor.assignments, 'payments:read');
    if (!scopes.length) throw forbidden();
    const params: unknown[] = [];
    const where: string[] = [];
    if (!scopes.includes(null)) { params.push(scopes); where.push(`c.node_id in (select id from geography.nodes where path && $${params.length}::uuid[])`); }
    if (filter.checkoutId) { params.push(filter.checkoutId); where.push(`c.id = $${params.length}`); }
    params.push(filter.limit);
    const rows = (await this.db.pool.query(
      `select e.id, e.at, e.kind, e.amount_paise::int as "amountPaise", e.reference, p.gateway, c.number as "checkoutNumber", o.number as "orderNumber"
         from payments.entries e join payments.payments p on p.id = e.payment_id join orders.checkouts c on c.id = p.checkout_id left join orders.orders o on o.id = e.order_id
        ${where.length ? 'where ' + where.join(' and ') : ''} order by e.at desc limit $${params.length}`, params)).rows;
    return { data: rows, gateways: this.available() };
  }

  /** Payment facts for a checkout the caller may already see (orders module checks that). */
  async view(db: Db, checkoutId: string, withEvents: boolean) {
    const payment = await this.forCheckout(db, checkoutId);
    if (!payment || !withEvents) return payment;
    const events = (await db.query(`select event_id as "eventId", kind, outcome, received_at as "receivedAt" from payments.events where payment_id = $1 order by received_at`, [payment.id])).rows;
    const entries = (await db.query(`select kind, amount_paise::int as "amountPaise", reference, at from payments.entries where payment_id = $1 order by at`, [payment.id])).rows;
    return { ...payment, events, entries };
  }
}
