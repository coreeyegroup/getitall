/**
 * Fulfilment module: what happens to an order after it is placed: the seller accepts or rejects it, packs it and
 * dispatches it through a courier; tracking until delivery; returns; and the invoice, credit note and refund each
 * step causes.
 *
 * Why it exists: the blueprint's Phase 3 exit gate is an order that goes from search to delivered to returned to
 *   refunded with correct stock, invoice and credit note; each of those facts is written here, in the same transaction
 *   as the order change that causes it.
 * Purpose: accept, reject (stock released, online money refunded automatically), pack, dispatch (stock leaves the
 *   location it was held at, shipment booked through the courier adapter, GST invoice issued), track (delivered:
 *   cash on delivery recorded as collected; returned to seller: stock back, credit note, refund), returns (the buyer
 *   asks within each line's return days while `returns.open` is on; the seller or staff approve or reject, then
 *   receive it: restocked to the location it left from or not, credit note issued, refund asked for, the order marked
 *   returned when every unit is back), and the order's fulfilment facts for the order page.
 * Must never: let one seller act on another seller's order, ship stock that was not held for the order, issue an
 *   invoice or credit note outside the transaction that dispatches or receives, refund more than was paid, or take an
 *   amount from the client.
 * Dependencies: core (db, access, errors), audit, settings, orders, inventory, invoicing, payments, ./couriers.
 * Consumers: fulfilment.controller.
 */
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import { scopesFor } from '@getitall/permissions';
import type { RuntimeEnv } from '@getitall/env';
import type { PoolClient } from 'pg';
import { RUNTIME_ENV } from '../tokens';
import type { Actor, AnyActor, RequestMeta } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService, type Db } from '../core/db.service';
import { badRequest, conflict, forbidden, notFound } from '../core/errors';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { OrdersService } from '../orders/orders.service';
import { InventoryService } from '../inventory/inventory.service';
import { InvoicingService, type DocumentLine } from '../invoicing/invoicing.service';
import { PaymentsService } from '../payments/payments.service';
import { courierFor, type CourierInput, type CourierName } from './couriers';

/** Partner staff roles that may fulfil their partner's orders. */
const PARTNER_ORDER_ROLES = ['owner', 'catalogue_manager', 'accounts'];
export const TRACKING_STATUSES = ['in_transit', 'out_for_delivery', 'delivered', 'failed', 'returned_to_seller'] as const;
type TrackingStatus = (typeof TRACKING_STATUSES)[number];
const NEXT: Record<string, readonly string[]> = {
  booked: ['in_transit', 'out_for_delivery', 'delivered', 'failed'],
  in_transit: ['out_for_delivery', 'delivered', 'failed'],
  out_for_delivery: ['in_transit', 'delivered', 'failed'],
  failed: ['in_transit', 'out_for_delivery', 'delivered', 'returned_to_seller'],
};
const SHIPMENT = `s.id, s.number, s.order_id as "orderId", s.courier, s.courier_name as "courierName", s.awb, s.tracking_url as "trackingUrl", s.status,
  s.cod_amount_paise::int as "codAmountPaise", s.delivered_at as "deliveredAt", s.created_at as "createdAt", s.version`;
const RETURN = `r.id, r.number, r.order_id as "orderId", r.status, r.reason, r.decision_note as "decisionNote", r.restocked, r.total_gross_paise::int as "totalGrossPaise",
  r.total_net_paise::int as "totalNetPaise", r.created_at as "createdAt", r.updated_at as "updatedAt", r.version`;

type Order = Awaited<ReturnType<OrdersService['loadOrder']>>;

@Injectable()
export class FulfilmentService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly orders: OrdersService,
    private readonly inventory: InventoryService,
    private readonly invoicing: InvoicingService,
    private readonly payments: PaymentsService,
    @Inject(RUNTIME_ENV) private readonly env: RuntimeEnv,
  ) {}

  onModuleInit(): void {
    this.orders.addDetail(async (db, actor, order, as) => this.detail(db, actor, order, as));
  }

  // ── who may act ──────────────────────────────────────────────────────────────────────────────────────────────
  /** Staff with orders:manage over the delivery place, or the selling partner's staff. Strangers get 404. */
  private async authorise(db: Db, actor: Actor, order: Order): Promise<'staff' | 'seller'> {
    if (this.access.can(actor, 'orders:manage', { path: order.nodePath })) return 'staff';
    await this.orders.role(db, actor, order);
    if (order.sellerId) {
      const roles = (await db.query(`select role from partners.staff where partner_id = $1 and person_id = $2 and status = 'active'`, [order.sellerId, actor.personId])).rows.map((r) => r.role as string);
      if (roles.some((r) => PARTNER_ORDER_ROLES.includes(r))) return 'seller';
    }
    throw forbidden('Only the seller or the operations team act on this order.');
  }

  private async canManage(db: Db, actor: Actor, order: Order): Promise<boolean> {
    return this.authorise(db, actor, order).then(() => true, () => false);
  }

  private async step(actor: Actor, meta: RequestMeta, id: string, from: readonly string[], work: (client: PoolClient, order: Order, as: 'staff' | 'seller') => Promise<void>) {
    await this.db.tx(async (client) => {
      const order = await this.orders.loadOrder(client, id, true);
      const as = await this.authorise(client, actor, order);
      if (!from.includes(order.status)) throw conflict(`This order is ${order.status.replace(/_/g, ' ')}.`, 'wrong_status');
      await work(client, order, as);
    });
    await this.payments.runQueued();
    return this.orders.getOrder(actor, id);
  }

  // ── the seller's steps ───────────────────────────────────────────────────────────────────────────────────────
  accept(actor: Actor, meta: RequestMeta, id: string) {
    return this.step(actor, meta, id, ['placed'], (client, order) => this.orders.setStatus(client, actor, meta, order, 'accepted', 'Accepted by the seller'));
  }

  /** Rejected: stock released, money paid online goes back automatically (no second person: nothing is chosen). */
  reject(actor: Actor, meta: RequestMeta, id: string, reason: string) {
    return this.step(actor, meta, id, ['placed', 'accepted', 'packed'], async (client, order) => {
      await this.inventory.releaseRef(client, actor, 'order', id, `Rejected: ${reason}`);
      await this.orders.setStatus(client, actor, meta, order, 'rejected', reason);
      await this.payments.requestRefund(client, actor, meta, { checkoutId: order.checkoutId, orderId: id, returnId: null, cause: 'rejected', amountPaise: order.totalGrossPaise, nodeId: order.nodeId, note: reason });
      await this.orders.closeIfNothingLeft(client, order.checkoutId);
    });
  }

  pack(actor: Actor, meta: RequestMeta, id: string) {
    return this.step(actor, meta, id, ['accepted'], (client, order) => this.orders.setStatus(client, actor, meta, order, 'packed', 'Packed'));
  }

  /** Dispatched: the held stock leaves its location, the shipment is booked, the GST invoice is issued. */
  dispatch(actor: Actor, meta: RequestMeta, id: string, input: { courier: CourierName } & Omit<CourierInput, 'orderNumber'>) {
    return this.step(actor, meta, id, ['packed'], async (client, order, as) => {
      const booking = await courierFor(input.courier, this.env).book({ ...input, orderNumber: order.number });
      const left = await this.inventory.dispatchRef(client, actor, 'order', id);
      const locationIds = [...new Set(left.map((l) => l.locationId))];
      const fromNodeId = locationIds.length ? (await client.query(`select node_id from inventory.locations where id = $1`, [locationIds[0]])).rows[0].node_id as string : null;
      const shipmentId = uuidv7();
      const number = `SH-${(await client.query(`select nextval('fulfilment.shipment_numbers') as n`)).rows[0].n}`;
      const duplicate = (await client.query(`select 1 from fulfilment.shipments where courier = $1 and courier_name = $2 and awb = $3`, [input.courier, booking.courierName, booking.awb])).rowCount;
      if (duplicate) throw conflict(`AWB ${booking.awb} is already used for another shipment with ${booking.courierName}.`, 'awb_used');
      await client.query(
        `insert into fulfilment.shipments (id, number, order_id, courier, courier_name, awb, tracking_url, location_ids, cod_amount_paise, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [shipmentId, number, id, input.courier, booking.courierName, booking.awb, booking.trackingUrl, locationIds, order.paymentMethod === 'cod' ? order.totalGrossPaise : 0, actor.personId]);
      await this.track(client, actor, shipmentId, 'booked', `Booked with ${booking.courierName}, AWB ${booking.awb}`, as);
      const invoice = await this.invoicing.issueInvoice(client, { orderId: id, fromNodeId });
      await this.orders.setStatus(client, actor, meta, order, 'dispatched', `Shipped by ${booking.courierName}, AWB ${booking.awb}; invoice ${invoice.number}`);
      await this.audit.write(client, actor, meta, { action: 'fulfilment.shipment.booked', subjectType: 'fulfilment.shipment', subjectId: shipmentId, scopeNodeId: order.nodeId, detail: { number, order: order.number, courier: booking.courierName, awb: booking.awb, invoice: invoice.number } });
    });
  }

  private async track(client: PoolClient, actor: AnyActor, shipmentId: string, status: string, note: string | null, source: 'seller' | 'staff' | 'courier') {
    await client.query(`insert into fulfilment.tracking (id, shipment_id, status, note, source, actor_id) values ($1, $2, $3, $4, $5, $6)`,
      [uuidv7(), shipmentId, status, note, source, 'personId' in actor ? actor.personId : null]);
  }

  /** A tracking update from the seller, staff or (later) a courier webhook. */
  async updateTracking(actor: Actor, meta: RequestMeta, orderId: string, input: { status: TrackingStatus; note: string | null }) {
    await this.db.tx(async (client) => {
      const order = await this.orders.loadOrder(client, orderId, true);
      const as = await this.authorise(client, actor, order);
      const shipment = (await client.query(`select ${SHIPMENT}, s.location_ids as "locationIds" from fulfilment.shipments s where s.order_id = $1 for update`, [orderId])).rows[0];
      if (!shipment) throw conflict('This order has not been dispatched.', 'wrong_status');
      if (!(NEXT[shipment.status] ?? []).includes(input.status)) throw conflict(`A shipment that is ${shipment.status.replace(/_/g, ' ')} cannot become ${input.status.replace(/_/g, ' ')}.`, 'wrong_status');
      await client.query(`update fulfilment.shipments set status = $2, delivered_at = case when $2 = 'delivered' then now() else delivered_at end, version = version + 1, updated_at = now() where id = $1`, [shipment.id, input.status]);
      await this.track(client, actor, shipment.id, input.status, input.note, as === 'staff' ? 'staff' : 'seller');
      if (input.status === 'delivered') {
        await this.orders.setStatus(client, actor, meta, order, 'delivered', input.note ?? 'Delivered');
        if (order.paymentMethod === 'cod') {
          const open = (await client.query(`select count(*)::int as n from orders.orders where checkout_id = $1 and id <> $2 and status in ('placed', 'accepted', 'packed', 'dispatched')`, [order.checkoutId, orderId])).rows[0].n;
          await this.payments.codCollected(client, actor, meta, { checkoutId: order.checkoutId, orderId, amountPaise: shipment.codAmountPaise, reference: shipment.awb, complete: open === 0 });
        }
      } else if (input.status === 'returned_to_seller') {
        // Never delivered: everything comes back as one return, received, with a credit note and a refund.
        const lines = await this.orders.orderLines(client, orderId);
        const ret = await this.createReturn(client, actor, order, lines.map((l) => ({ line: l, quantity: l.quantity, already: { quantity: 0, gross: 0, net: 0 } })), input.note ?? 'Returned to the seller undelivered', 'approved');
        await this.receive(client, actor, meta, order, ret, true, 'Returned to the seller undelivered', 'cancelled');
      }
      await this.audit.write(client, actor, meta, { action: `fulfilment.shipment.${input.status}`, subjectType: 'fulfilment.shipment', subjectId: shipment.id, scopeNodeId: order.nodeId, detail: { order: order.number, note: input.note } });
    });
    await this.payments.runQueued();
    return this.orders.getOrder(actor, orderId);
  }

  // ── returns ──────────────────────────────────────────────────────────────────────────────────────────────────
  private async returned(db: Db, orderId: string) {
    const rows = (await db.query(
      `select rl.order_line_id, sum(rl.quantity)::int as quantity, sum(rl.total_gross_paise)::bigint as gross, sum(rl.total_net_paise)::bigint as net
         from fulfilment.return_lines rl join fulfilment.returns r on r.id = rl.return_id where r.order_id = $1 and r.status not in ('rejected', 'cancelled') group by rl.order_line_id`, [orderId])).rows;
    return new Map(rows.map((r) => [r.order_line_id as string, { quantity: r.quantity as number, gross: Number(r.gross), net: Number(r.net) }]));
  }

  private async createReturn(client: PoolClient, actor: Actor, order: Order, picks: Array<{ line: Record<string, any>; quantity: number; already: { quantity: number; gross: number; net: number } }>, reason: string, status: 'requested' | 'approved') {
    const priced = picks.map(({ line, quantity, already }) => {
      const last = already.quantity + quantity === line.quantity;
      // Whole lines come back at exactly what was paid; part of a line at its share, the last part taking the remainder.
      const gross = last ? line.totalGrossPaise - already.gross : Math.floor((line.totalGrossPaise * quantity) / line.quantity);
      const net = last ? line.totalNetPaise - already.net : Math.floor((line.totalNetPaise * quantity) / line.quantity);
      return { line, quantity, units: (line.units / line.quantity) * quantity, gross, net };
    });
    const id = uuidv7();
    const number = `RT-${(await client.query(`select nextval('fulfilment.return_numbers') as n`)).rows[0].n}`;
    const totalGross = priced.reduce((a, p) => a + p.gross, 0);
    const totalNet = priced.reduce((a, p) => a + p.net, 0);
    await client.query(`insert into fulfilment.returns (id, number, order_id, status, reason, total_gross_paise, total_net_paise, requested_by, decided_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, number, order.id, status, reason, totalGross, totalNet, actor.personId, status === 'approved' ? actor.personId : null]);
    for (const p of priced) {
      await client.query(`insert into fulfilment.return_lines (id, return_id, order_line_id, quantity, units, total_gross_paise, total_net_paise) values ($1, $2, $3, $4, $5, $6, $7)`,
        [uuidv7(), id, p.line.id, p.quantity, p.units, p.gross, p.net]);
    }
    await this.orders.event(client, actor, order.id, order.status, `Return ${number} ${status === 'requested' ? 'asked for' : 'opened'}: ${reason}`);
    return { id, number, orderId: order.id, totalGrossPaise: totalGross, totalNetPaise: totalNet };
  }

  /** The buyer asks to return lines of a delivered order, each within its return days. */
  async requestReturn(actor: Actor, meta: RequestMeta, orderId: string, input: { lines: Array<{ lineId: string; quantity: number }>; reason: string }) {
    const result = await this.db.tx(async (client) => {
      const order = await this.orders.loadOrder(client, orderId, true);
      const as = await this.orders.role(client, actor, order);
      if (as === 'seller') throw forbidden('The buyer asks for a return.');
      if (as === 'staff' && !this.access.can(actor, 'orders:manage', { path: order.nodePath })) throw forbidden();
      if (order.status !== 'delivered') throw conflict('Only a delivered order can be returned.', 'wrong_status');
      if (!(await this.settings.value<boolean>('returns.open', order.nodeId, client))) throw conflict('Returns are not taken here at the moment.', 'returns_closed');
      const delivered = (await client.query(`select delivered_at from fulfilment.shipments where order_id = $1`, [orderId])).rows[0]?.delivered_at as Date | undefined;
      const lines = new Map((await this.orders.orderLines(client, orderId)).map((l) => [l.id as string, l]));
      const already = await this.returned(client, orderId);
      const seen = new Set<string>();
      const picks = input.lines.map((pick) => {
        const line = lines.get(pick.lineId);
        if (!line || seen.has(pick.lineId)) throw badRequest('Choose lines of this order, each once.', [{ field: 'lines', message: 'unknown or repeated line' }]);
        seen.add(pick.lineId);
        if (line.returnDays === null || line.returnDays === undefined) throw conflict(`${line.itemName} cannot be returned.`, 'not_returnable');
        if (!delivered || Date.now() > delivered.getTime() + line.returnDays * 86_400_000) throw conflict(`The ${line.returnDays}-day return window for ${line.itemName} has closed.`, 'return_window_closed');
        const before = already.get(pick.lineId) ?? { quantity: 0, gross: 0, net: 0 };
        if (pick.quantity > line.quantity - before.quantity) throw conflict(`Only ${line.quantity - before.quantity} of ${line.itemName} can still be returned.`, 'too_many');
        return { line, quantity: pick.quantity, already: before };
      });
      const ret = await this.createReturn(client, actor, order, picks, input.reason, 'requested');
      await this.audit.write(client, actor, meta, { action: 'fulfilment.return.requested', subjectType: 'fulfilment.return', subjectId: ret.id, scopeNodeId: order.nodeId, detail: { number: ret.number, order: order.number, totalGrossPaise: ret.totalGrossPaise } });
      return ret;
    });
    return this.getReturn(actor, result.id);
  }

  private async loadReturn(client: PoolClient, actor: Actor, id: string) {
    const ret = (await client.query(`select ${RETURN} from fulfilment.returns r where r.id = $1 for update`, [id])).rows[0];
    if (!ret) throw notFound('Return');
    const order = await this.orders.loadOrder(client, ret.orderId, true);
    await this.authorise(client, actor, order);
    return { ret, order };
  }

  async decideReturn(actor: Actor, meta: RequestMeta, id: string, input: { decision: 'approved' | 'rejected'; note: string | null }) {
    await this.db.tx(async (client) => {
      const { ret, order } = await this.loadReturn(client, actor, id);
      if (ret.status !== 'requested') throw conflict(`This return is ${ret.status}.`, 'wrong_status');
      await client.query(`update fulfilment.returns set status = $2, decision_note = $3, decided_by = $4, version = version + 1, updated_at = now() where id = $1`, [id, input.decision, input.note, actor.personId]);
      await this.orders.event(client, actor, order.id, order.status, `Return ${ret.number} ${input.decision}${input.note ? `: ${input.note}` : ''}`);
      await this.audit.write(client, actor, meta, { action: `fulfilment.return.${input.decision}`, subjectType: 'fulfilment.return', subjectId: id, scopeNodeId: order.nodeId, detail: { number: ret.number, note: input.note } });
    });
    return this.getReturn(actor, id);
  }

  /** The goods are back: restocked (or not), credit note issued, refund asked for. */
  async receiveReturn(actor: Actor, meta: RequestMeta, id: string, input: { restock: boolean; note: string | null }) {
    await this.db.tx(async (client) => {
      const { ret, order } = await this.loadReturn(client, actor, id);
      if (ret.status !== 'approved') throw conflict(ret.status === 'requested' ? 'Approve the return before receiving it.' : `This return is ${ret.status}.`, 'wrong_status');
      await this.receive(client, actor, meta, order, ret, input.restock, input.note, 'returned');
    });
    await this.payments.runQueued();
    return this.getReturn(actor, id);
  }

  private async receive(client: PoolClient, actor: Actor, meta: RequestMeta, order: Order, ret: { id: string; number: string; totalGrossPaise: number }, restock: boolean, note: string | null, cause: 'returned' | 'cancelled') {
    const lines = (await client.query(
      `select rl.order_line_id as "orderLineId", rl.quantity, rl.units, rl.total_gross_paise::int as gross, rl.total_net_paise::int as net, l.variant_id as "variantId",
              l.item_name || ' · ' || l.variant_name || coalesce(' · ' || l.pack_name, '') as description, l.hsn_sac as "hsnSac", l.gst_rate_bp as "gstRateBp"
         from fulfilment.return_lines rl join orders.lines l on l.id = rl.order_line_id where rl.return_id = $1`, [ret.id])).rows;
    if (restock) {
      for (const line of lines) {
        const from = (await client.query(`select location_id from inventory.movements where ref_type = 'order' and ref_id = $1 and variant_id = $2 and kind = 'dispatch' order by at limit 1`, [order.id, line.variantId])).rows[0];
        if (from) await this.inventory.restock(client, actor, { locationId: from.location_id, variantId: line.variantId, units: line.units, refType: 'return', refId: ret.id, reason: `Return ${ret.number}` });
      }
    }
    await client.query(`update fulfilment.returns set status = 'received', restocked = $2, decision_note = coalesce($3, decision_note), received_by = $4, version = version + 1, updated_at = now() where id = $1`,
      [ret.id, restock, note, actor.personId]);
    const docLines: DocumentLine[] = lines.map((l) => ({ orderLineId: l.orderLineId, description: l.description, hsnSac: l.hsnSac, quantity: l.quantity, gstRateBp: l.gstRateBp, grossPaise: l.gross, netPaise: l.net }));
    const credit = await this.invoicing.issueCreditNote(client, { orderId: order.id, returnId: ret.id, lines: docLines });
    const refund = await this.payments.requestRefund(client, actor, meta, { checkoutId: order.checkoutId, orderId: order.id, returnId: ret.id, cause, amountPaise: ret.totalGrossPaise, nodeId: order.nodeId, note: `Return ${ret.number}` });
    const units = (await client.query(
      `select (select sum(units) from orders.lines where order_id = $1)::int as sold,
              (select coalesce(sum(rl.units), 0) from fulfilment.return_lines rl join fulfilment.returns r on r.id = rl.return_id where r.order_id = $1 and r.status = 'received')::int as back`, [order.id])).rows[0];
    const text = `Return ${ret.number} received${restock ? ' and restocked' : ''}; credit note ${credit.number}${refund ? `; refund ${refund.number} ${refund.status.replace(/_/g, ' ')}` : ''}`;
    if (units.back >= units.sold) await this.orders.setStatus(client, actor, meta, order, 'returned', text);
    else await this.orders.event(client, actor, order.id, order.status, text);
    await this.audit.write(client, actor, meta, { action: 'fulfilment.return.received', subjectType: 'fulfilment.return', subjectId: ret.id, scopeNodeId: order.nodeId, detail: { number: ret.number, restock, creditNote: credit.number, refund: refund?.number ?? null } });
  }

  async getReturn(actor: Actor, id: string) {
    const ret = (await this.db.pool.query(`select ${RETURN}, o.number as "orderNumber" from fulfilment.returns r join orders.orders o on o.id = r.order_id where r.id = $1`, [id])).rows[0];
    if (!ret) throw notFound('Return');
    const order = await this.orders.loadOrder(this.db.pool, ret.orderId);
    await this.orders.role(this.db.pool, actor, order);
    const lines = (await this.db.pool.query(
      `select rl.order_line_id as "lineId", l.item_name as "itemName", l.variant_name as "variantName", rl.quantity, rl.units, rl.total_gross_paise::int as "totalGrossPaise"
         from fulfilment.return_lines rl join orders.lines l on l.id = rl.order_line_id where rl.return_id = $1 order by l.item_name`, [id])).rows;
    return { ...ret, lines };
  }

  /** Returns waiting for the caller: as a seller (their partners) or as staff in scope. */
  async listReturns(actor: Actor, filter: { status?: string; limit: number }) {
    const sellers = (await this.db.pool.query(`select partner_id from partners.staff where person_id = $1 and status = 'active' and role = any($2)`, [actor.personId, PARTNER_ORDER_ROLES])).rows.map((r) => r.partner_id);
    const scopes = scopesFor(actor.assignments, 'orders:read');
    const params: unknown[] = [sellers, scopes.includes(null), scopes.filter(Boolean)];
    let where = `(o.seller_id = any($1::uuid[]) or $2 or o.node_id in (select id from geography.nodes where path && $3::uuid[]))`;
    if (filter.status) { params.push(filter.status); where += ` and r.status = $${params.length}`; }
    params.push(filter.limit);
    const rows = (await this.db.pool.query(
      `select ${RETURN}, o.number as "orderNumber", coalesce(sp.trade_name, sp.legal_name, 'GETITALL') as "sellerName" from fulfilment.returns r join orders.orders o on o.id = r.order_id
         left join partners.partners sp on sp.id = o.seller_id where ${where} order by r.created_at desc limit $${params.length}`, params)).rows;
    return { data: rows };
  }

  // ── reading ──────────────────────────────────────────────────────────────────────────────────────────────────
  /** Added to every order page: shipment, tracking, returns, invoice and credit notes, refunds, what the caller may do. */
  private async detail(db: Db, actor: Actor, order: Order, as: string) {
    const shipment = (await db.query(`select ${SHIPMENT} from fulfilment.shipments s where s.order_id = $1`, [order.id])).rows[0] ?? null;
    const [tracking, returns, documents, refunds, manage] = await Promise.all([
      shipment ? db.query(`select status, note, source, at from fulfilment.tracking where shipment_id = $1 order by at, id`, [shipment.id]).then((r) => r.rows) : Promise.resolve([]),
      db.query(`select ${RETURN} from fulfilment.returns r where r.order_id = $1 order by r.created_at`, [order.id]).then((r) => r.rows),
      this.invoicing.forOrder(db, order.id),
      this.payments.refundsFor(db, { orderId: order.id }),
      as === 'buyer' ? Promise.resolve(false) : this.canManage(db, actor, order),
    ]);
    const returnable = order.status === 'delivered' && as !== 'seller' && shipment?.deliveredAt
      ? (await this.orders.orderLines(db, order.id)).some((l) => l.returnDays !== null && Date.now() <= new Date(shipment.deliveredAt).getTime() + l.returnDays * 86_400_000)
      : false;
    return { shipment, tracking, returns, documents, refunds, canManage: manage, canReturn: returnable };
  }

  /** An invoice or credit note, for anyone who may see its order. */
  async document(actor: Actor, id: string) {
    const doc = await this.invoicing.document(id);
    const order = await this.orders.loadOrder(this.db.pool, doc.orderId);
    await this.orders.role(this.db.pool, actor, order);
    return { ...doc, orderNumber: order.number };
  }
}
