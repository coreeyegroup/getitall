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
 *   captured; expire unpaid payments; let a tester pay in the sandbox (never in production); record cash collected
 *   on delivery; refund (0.28.0): a refund is asked for inside the caller's transaction, waits for a second person
 *   above `payments.refund_approval_paise` when a person chose it (returns, late payments), is claimed ("sending")
 *   before the gateway is called so it can never be sent twice, and is finished by the gateway's answer or its signed
 *   refund webhook; cash-on-delivery money goes back by bank transfer, recorded with its bank reference.
 * Must never: mark a payment captured without a verified event or a gateway status answer for the same order and
 *   amount, process the same gateway event twice, write an entry outside the transaction that changes the payment,
 *   refund more than was received, send a refund to the gateway twice, or hold money as a floating-point number.
 * Dependencies: core (db, access, errors), audit, approvals, settings, ./gateways, @getitall/env. Consumers:
 *   payments.controller, orders (checkout, cancel), fulfilment (reject, delivery, returns).
 */
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import { scopesFor } from '@getitall/permissions';
import type { RuntimeEnv } from '@getitall/env';
import type { PoolClient } from 'pg';
import { RUNTIME_ENV } from '../tokens';
import type { Actor, AnyActor, RequestMeta } from '../core/actor';
import { isSystem } from '../core/actor';
import { AccessService } from '../core/access.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { DbService, type Db } from '../core/db.service';
import { conflict, forbidden, notFound, ProblemError, unavailable } from '../core/errors';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { GatewayError, GatewayNoAnswer, gatewaysFrom, SandboxGateway, type GatewayEvent, type GatewayName, type PaymentGateway } from './gateways';

export type RefundCause = 'rejected' | 'cancelled' | 'returned' | 'late_payment';
export interface RefundRequest { checkoutId: string; orderId: string | null; returnId: string | null; cause: RefundCause; amountPaise: number; nodeId: string; note: string }
const REFUND = `r.id, r.number, r.payment_id as "paymentId", r.order_id as "orderId", r.return_id as "returnId", r.cause, r.amount_paise::int as "amountPaise", r.route, r.status,
  r.gateway_refund_id as "gatewayRefundId", r.reference, r.failure_reason as "failureReason", r.approval_id as "approvalId", r.created_at as "createdAt", r.updated_at as "updatedAt"`;
export interface CapturedPayment { paymentId: string; checkoutId: string; amountPaise: number; gateway: string; gatewayPaymentId: string | null }
type CaptureHandler = (client: PoolClient, payment: CapturedPayment) => Promise<void>;

const PAYMENT = `p.id, p.checkout_id as "checkoutId", p.method, p.gateway, p.gateway_order_id as "gatewayOrderId", p.gateway_payment_id as "gatewayPaymentId",
  p.amount_paise::int as "amountPaise", p.captured_paise::int as "capturedPaise", p.status, p.failure_reason as "failureReason", p.created_at as "createdAt", p.updated_at as "updatedAt"`;

@Injectable()
export class PaymentsService implements OnModuleInit {
  private readonly logger = new Logger('payments');
  private readonly gateways: Map<GatewayName, PaymentGateway>;
  private onCaptured: CaptureHandler | null = null;

  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly access: AccessService,
    private readonly approvals: ApprovalsService,
    @Inject(RUNTIME_ENV) private readonly env: RuntimeEnv,
  ) {
    this.gateways = gatewaysFrom(env);
  }

  onModuleInit(): void {
    this.approvals.register('payments.refund', async (client, request, checker, meta) => {
      const { refundId } = request.payload as { refundId: string };
      const refund = (await client.query(`select ${REFUND} from payments.refunds r where r.id = $1 for update`, [refundId])).rows[0];
      if (!refund || refund.status !== 'pending_approval') throw conflict('This refund is no longer waiting for approval.');
      const status = refund.route === 'gateway' ? 'queued' : 'awaiting_transfer';
      await client.query(`update payments.refunds set status = $2, version = version + 1, updated_at = now() where id = $1`, [refundId, status]);
      await this.audit.write(client, checker, meta, { action: 'payments.refund.approved', subjectType: 'payments.refund', subjectId: refundId, scopeNodeId: request.scopeNodeId, detail: { number: refund.number, amountPaise: refund.amountPaise } });
      // Sent once the approval commits (and by the minute sweep if this process stops first).
      if (status === 'queued') setTimeout(() => { void this.runQueued().catch(() => undefined); }, 1_000).unref();
      return { refundId, status };
    });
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
      if (event.kind === 'refunded' || event.kind === 'refund_failed') {
        const refund = (await client.query(`select ${REFUND} from payments.refunds r where r.payment_id = $1 and (r.gateway_refund_id = $2 or r.number = $3) for update`,
          [payment.id, event.gatewayRefundId ?? '', event.refundReference ?? ''])).rows[0];
        if (!refund) return outcome('unknown refund', payment.id);
        if (!['sending', 'processing'].includes(refund.status)) return outcome(`refund already ${refund.status}`, payment.id);
        if (event.kind === 'refund_failed') {
          await client.query(`update payments.refunds set status = 'failed', failure_reason = $2, version = version + 1, updated_at = now() where id = $1`, [refund.id, (event.reason ?? 'the gateway could not refund').slice(0, 300)]);
          return outcome('refund failed', payment.id);
        }
        if (event.amountPaise !== null && event.amountPaise !== refund.amountPaise) return outcome(`refund amount mismatch: expected ${refund.amountPaise}, got ${event.amountPaise}`, payment.id);
        await this.finishRefund(client, { system: `gateway:${gateway}` }, meta, refund, event.gatewayRefundId ?? refund.gatewayRefundId);
        return outcome('refunded', payment.id);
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

  // ── cash on delivery ─────────────────────────────────────────────────────────────────────────────────────────
  /** Cash collected for one delivered order; the payment reads cod_collected once nothing more is due. */
  async codCollected(client: PoolClient, actor: AnyActor, meta: RequestMeta, input: { checkoutId: string; orderId: string; amountPaise: number; reference: string; complete: boolean }) {
    const payment = (await client.query(`select ${PAYMENT} from payments.payments p where p.checkout_id = $1 for update`, [input.checkoutId])).rows[0];
    if (!payment || payment.method !== 'cod') return;
    await client.query(`insert into payments.entries (id, payment_id, order_id, kind, amount_paise, reference) values ($1, $2, $3, 'cod_collected', $4, $5)`, [uuidv7(), payment.id, input.orderId, input.amountPaise, input.reference]);
    await client.query(`update payments.payments set captured_paise = captured_paise + $2, status = case when $3 then 'cod_collected' else status end, version = version + 1, updated_at = now() where id = $1`,
      [payment.id, input.amountPaise, input.complete]);
    await this.audit.write(client, actor, meta, { action: 'payments.cod.collected', subjectType: 'payments.payment', subjectId: payment.id, detail: { orderId: input.orderId, amountPaise: input.amountPaise } });
  }

  // ── refunds ──────────────────────────────────────────────────────────────────────────────────────────────────
  /** Money received for a checkout and not yet refunded (or on its way back). */
  async refundable(db: Db, paymentId: string): Promise<number> {
    const row = (await db.query(
      `select p.captured_paise::bigint - coalesce((select sum(amount_paise) from payments.refunds where payment_id = p.id and status not in ('failed', 'rejected')), 0) as left
         from payments.payments p where p.id = $1`, [paymentId])).rows[0];
    return row ? Number(row.left) : 0;
  }

  /**
   * Asks for a refund inside the caller's transaction. Returns null when nothing was received (unpaid, or cash not yet
   * collected). Gateway refunds are queued (sent after commit by `runQueued`); cash goes back by bank transfer. A
   * refund a person chose (return, late payment) above the limit waits for a second person.
   */
  async requestRefund(client: PoolClient, actor: AnyActor, meta: RequestMeta, input: RefundRequest) {
    const payment = (await client.query(`select ${PAYMENT} from payments.payments p where p.checkout_id = $1 for update`, [input.checkoutId])).rows[0];
    if (!payment || payment.capturedPaise === 0) return null;
    const left = await this.refundable(client, payment.id);
    const amount = Math.min(input.amountPaise, left);
    if (amount <= 0) return null;
    const route = payment.method === 'online' ? 'gateway' : 'bank_transfer';
    const limit = await this.settings.value<number>('payments.refund_approval_paise', input.nodeId, client);
    const needsApproval = (input.cause === 'returned' || input.cause === 'late_payment') && amount > limit && !isSystem(actor);
    const id = uuidv7();
    const number = `RF-${(await client.query(`select nextval('payments.refund_numbers') as n`)).rows[0].n}`;
    const status = needsApproval ? 'pending_approval' : route === 'gateway' ? 'queued' : 'awaiting_transfer';
    await client.query(
      `insert into payments.refunds (id, number, payment_id, order_id, return_id, cause, amount_paise, route, status, requested_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, number, payment.id, input.orderId, input.returnId, input.cause, amount, route, status, isSystem(actor) ? null : actor.personId]);
    await this.audit.write(client, actor, meta, { action: 'payments.refund.requested', subjectType: 'payments.refund', subjectId: id, scopeNodeId: input.nodeId, detail: { number, cause: input.cause, amountPaise: amount, route, note: input.note } });
    if (needsApproval && !isSystem(actor)) {
      const approval = await this.approvals.create(client, actor, meta, {
        kind: 'payments.refund', summary: `Refund ${number} of ₹${Math.trunc(amount / 100)} (${input.cause.replace('_', ' ')}): ${input.note}`.slice(0, 300),
        payload: { refundId: id }, scopeNodeId: input.nodeId, requiredPermission: 'payments:refund',
      });
      await client.query(`update payments.refunds set approval_id = $2 where id = $1`, [id, approval.approvalId]);
    }
    return { id, number, status, amountPaise: amount, route };
  }

  /** Sends every queued gateway refund: claimed first ("sending"), so a refund is never sent twice. */
  async runQueued(limit = 50): Promise<number> {
    const queued = (await this.db.pool.query(`select id from payments.refunds where status = 'queued' order by created_at limit $1`, [limit])).rows;
    let sent = 0;
    for (const { id } of queued) {
      const claimed = (await this.db.pool.query(
        `update payments.refunds r set status = 'sending', version = r.version + 1, updated_at = now() from payments.payments p
          where r.id = $1 and r.status = 'queued' and p.id = r.payment_id returning r.number, r.amount_paise::int as amount, p.gateway, p.gateway_order_id as "orderId", p.gateway_payment_id as "paymentId"`, [id])).rows[0];
      if (!claimed) continue;
      const gateway = this.gateways.get(claimed.gateway as GatewayName);
      let answer: { gatewayRefundId: string; state: 'processed' | 'pending' | 'failed' } | null = null;
      let failure: string | null = null;
      try {
        if (!gateway) throw new GatewayError(`gateway ${claimed.gateway} has no keys on this server`);
        answer = await gateway.refund({ gatewayOrderId: claimed.orderId, gatewayPaymentId: claimed.paymentId, amountPaise: claimed.amount, reference: claimed.number });
      } catch (error) {
        if (error instanceof GatewayError && !(error instanceof GatewayNoAnswer)) failure = error.message;
        else {
          // No clear answer: it may or may not have reached the gateway. Left "sending" for a person to check there.
          this.logger.error(`refund ${claimed.number}: no clear answer from ${claimed.gateway}: ${(error as Error).message}`);
          await this.db.pool.query(`update payments.refunds set failure_reason = $2, updated_at = now() where id = $1`, [id, `No clear answer from the gateway; check it there before retrying: ${(error as Error).message}`.slice(0, 300)]);
          continue;
        }
      }
      await this.db.tx(async (client) => {
        const refund = (await client.query(`select ${REFUND} from payments.refunds r where r.id = $1 for update`, [id])).rows[0];
        if (refund.status !== 'sending') return;
        if (!answer || answer.state === 'failed') {
          await client.query(`update payments.refunds set status = 'failed', gateway_refund_id = $3, failure_reason = $2, version = version + 1, updated_at = now() where id = $1`, [id, (failure ?? 'the gateway refused the refund').slice(0, 300), answer?.gatewayRefundId ?? null]);
          await this.audit.write(client, { system: `gateway:${claimed.gateway}` }, {}, { action: 'payments.refund.failed', subjectType: 'payments.refund', subjectId: id, detail: { number: refund.number, reason: failure } });
        } else if (answer.state === 'pending') {
          await client.query(`update payments.refunds set status = 'processing', gateway_refund_id = $2, version = version + 1, updated_at = now() where id = $1`, [id, answer.gatewayRefundId]);
        } else {
          await this.finishRefund(client, { system: `gateway:${claimed.gateway}` }, {}, refund, answer.gatewayRefundId);
        }
      });
      sent++;
    }
    return sent;
  }

  private async finishRefund(client: PoolClient, actor: AnyActor, meta: RequestMeta, refund: { id: string; number: string; paymentId: string; orderId: string | null; amountPaise: number }, gatewayRefundId: string | null, reference: string | null = null) {
    await client.query(`update payments.refunds set status = 'refunded', gateway_refund_id = coalesce($2, gateway_refund_id), reference = coalesce($3, reference), failure_reason = null, version = version + 1, updated_at = now() where id = $1`,
      [refund.id, gatewayRefundId, reference]);
    await client.query(`insert into payments.entries (id, payment_id, order_id, kind, amount_paise, reference) values ($1, $2, $3, 'refunded', $4, $5)`,
      [uuidv7(), refund.paymentId, refund.orderId, -refund.amountPaise, reference ?? gatewayRefundId ?? refund.number]);
    await this.audit.write(client, actor, meta, { action: 'payments.refund.refunded', subjectType: 'payments.refund', subjectId: refund.id, detail: { number: refund.number, amountPaise: refund.amountPaise, gatewayRefundId, reference } });
  }

  private async loadRefundForStaff(client: PoolClient, actor: Actor, id: string, permission: 'payments:refund' | 'payments:read') {
    const refund = (await client.query(`select ${REFUND}, c.node_id as "nodeId", n.path as "nodePath" from payments.refunds r join payments.payments p on p.id = r.payment_id
      join orders.checkouts c on c.id = p.checkout_id join geography.nodes n on n.id = c.node_id where r.id = $1 for update of r`, [id])).rows[0];
    if (!refund) throw notFound('Refund');
    if (!this.access.can(actor, permission, { path: refund.nodePath })) throw forbidden();
    return refund;
  }

  /** A bank transfer was made for a cash-on-delivery refund: record it with its bank reference (UTR). */
  async markTransferred(actor: Actor, meta: RequestMeta, id: string, reference: string) {
    return this.db.tx(async (client) => {
      const refund = await this.loadRefundForStaff(client, actor, id, 'payments:refund');
      if (refund.status !== 'awaiting_transfer') throw conflict(`This refund is ${refund.status.replace('_', ' ')}.`);
      await this.finishRefund(client, actor, meta, refund, null, reference);
      return { id, status: 'refunded' };
    });
  }

  /** A failed gateway refund is sent again. */
  async retry(actor: Actor, meta: RequestMeta, id: string) {
    await this.db.tx(async (client) => {
      const refund = await this.loadRefundForStaff(client, actor, id, 'payments:refund');
      if (refund.status !== 'failed') throw conflict(`Only a failed refund is sent again; this one is ${refund.status.replace('_', ' ')}.`);
      await client.query(`update payments.refunds set status = 'queued', failure_reason = null, version = version + 1, updated_at = now() where id = $1`, [id]);
      await this.audit.write(client, actor, meta, { action: 'payments.refund.retried', subjectType: 'payments.refund', subjectId: id, scopeNodeId: refund.nodeId, detail: { number: refund.number } });
    });
    await this.runQueued();
    return this.db.pool.query(`select ${REFUND} from payments.refunds r where r.id = $1`, [id]).then((r) => r.rows[0]);
  }

  /** Refunds still in progress: queued again, sent again, or asked about (for the minute sweep). */
  async sweep(): Promise<void> {
    await this.runQueued();
    const processing = (await this.db.pool.query(`select r.id from payments.refunds r where r.status = 'processing' and r.updated_at < now() - interval '1 hour' limit 20`)).rows;
    if (processing.length) this.logger.warn(`${processing.length} refunds have been processing at the gateway for over an hour`);
  }

  async refundsFor(db: Db, filter: { orderId?: string; checkoutId?: string }) {
    if (filter.orderId) return (await db.query(`select ${REFUND} from payments.refunds r where r.order_id = $1 order by r.created_at`, [filter.orderId])).rows;
    return (await db.query(`select ${REFUND} from payments.refunds r join payments.payments p on p.id = r.payment_id where p.checkout_id = $1 order by r.created_at`, [filter.checkoutId])).rows;
  }

  async listRefunds(actor: Actor, filter: { status?: string; limit: number }) {
    const scopes = scopesFor(actor.assignments, 'payments:read');
    if (!scopes.length) throw forbidden();
    const params: unknown[] = [];
    const where: string[] = [];
    if (!scopes.includes(null)) { params.push(scopes); where.push(`c.node_id in (select id from geography.nodes where path && $${params.length}::uuid[])`); }
    if (filter.status) { params.push(filter.status); where.push(`r.status = $${params.length}`); }
    params.push(filter.limit);
    const rows = (await this.db.pool.query(
      `select ${REFUND}, p.gateway, c.number as "checkoutNumber", o.number as "orderNumber" from payments.refunds r join payments.payments p on p.id = r.payment_id
         join orders.checkouts c on c.id = p.checkout_id left join orders.orders o on o.id = r.order_id
        ${where.length ? 'where ' + where.join(' and ') : ''} order by r.created_at desc limit $${params.length}`, params)).rows;
    return { data: rows };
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
