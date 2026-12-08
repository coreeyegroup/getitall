/**
 * Orders module: checkout (a cart becomes one order per seller under one payment), the orders themselves, their
 * history, and the expiry of checkouts that were not paid in time.
 *
 * Why it exists: a customer pays once for a cart with several sellers, and each seller must get only its own order
 *   with the price, tax and stock frozen at that moment (blueprint Phase 3, "checkout", "order split by seller").
 * Purpose: check out the caller's cart (same idempotency key: same checkout; the cart must not have changed since it
 *   was shown; ordering must be open at the place; cash on delivery only where switched on and under the limit); freeze
 *   each line from the resolver; hold the stock per order until payment (online, `checkout.payment_minutes`) or until
 *   dispatch (cash on delivery); create the payment and open the gateway order after commit; on capture, place the
 *   orders and keep the stock (a payment that arrives after expiry places the orders if the stock can be held again,
 *   otherwise marks the checkout for refund); expire unpaid checkouts and release their stock; show orders to their
 *   buyer, their seller's staff and staff in scope (other modules add their facts to the order page through
 *   `addDetail`); cancel an order before dispatch (money paid online goes back automatically); refund a checkout that
 *   was paid too late to be placed.
 * Must never: take a price from the client, place an order whose payment was not captured (except cash on delivery),
 *   let a seller see another seller's order, or change an order without writing its history in the same transaction.
 * Dependencies: core (db, access, errors, validate), audit, settings, cart, inventory, payments. Consumers:
 *   orders.controller, fulfilment.
 */
import { Inject, Injectable, Logger, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import { scopesFor } from '@getitall/permissions';
import type { RuntimeEnv } from '@getitall/env';
import type { PoolClient } from 'pg';
import { RUNTIME_ENV } from '../tokens';
import type { Actor, AnyActor, RequestMeta } from '../core/actor';
import { isSystem } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService, type Db } from '../core/db.service';
import { conflict, forbidden, notFound } from '../core/errors';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { CartService } from '../cart/cart.service';
import { InventoryService } from '../inventory/inventory.service';
import { PaymentsService, type CapturedPayment } from '../payments/payments.service';

export interface CheckoutInput {
  organisationId: string | null; address: string; contactName?: string | null; contactPhone: string; paymentMethod: 'online' | 'cod'; idempotencyKey: string; cartVersion?: number;
}
type DetailSource = (db: Db, actor: Actor, order: any, as: 'buyer' | 'seller' | 'staff') => Promise<Record<string, unknown>>;
export const ORDER_STATUSES = ['awaiting_payment', 'placed', 'accepted', 'rejected', 'packed', 'dispatched', 'delivered', 'cancelled', 'returned'] as const;

const ORDER = `o.id, o.number, o.checkout_id as "checkoutId", c.number as "checkoutNumber", o.person_id as "personId", pe.name as "buyerName", o.organisation_id as "organisationId",
  org.legal_name as "organisationName", o.seller_id as "sellerId", coalesce(sp.trade_name, sp.legal_name, 'GETITALL') as "sellerName", o.node_id as "nodeId", n.name as "nodeName", n.path as "nodePath",
  o.payment_method as "paymentMethod", o.status, o.status_reason as "statusReason", o.total_gross_paise::int as "totalGrossPaise", o.total_net_paise::int as "totalNetPaise",
  c.address, c.pincode, c.contact_name as "contactName", c.contact_phone as "contactPhone", o.version, o.created_at as "createdAt", o.updated_at as "updatedAt"`;
const ORDER_FROM = `orders.orders o join orders.checkouts c on c.id = o.checkout_id join identity.persons pe on pe.id = o.person_id join geography.nodes n on n.id = o.node_id
  left join accounts.organisations org on org.id = o.organisation_id left join partners.partners sp on sp.id = o.seller_id`;
const LINE = `l.id, l.variant_id as "variantId", l.pack_id as "packId", l.quantity, l.units, l.item_name as "itemName", l.variant_name as "variantName", l.pack_name as "packName",
  l.hsn_sac as "hsnSac", l.gst_rate_bp as "gstRateBp", l.unit_gross_paise::int as "unitGrossPaise", l.unit_net_paise::int as "unitNetPaise", l.total_gross_paise::int as "totalGrossPaise",
  l.total_net_paise::int as "totalNetPaise", l.return_days as "returnDays"`;

@Injectable()
export class OrdersService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('orders');
  private timer: NodeJS.Timeout | null = null;
  private readonly details: DetailSource[] = [];

  constructor(
    private readonly db: DbService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly cart: CartService,
    private readonly inventory: InventoryService,
    private readonly payments: PaymentsService,
    @Inject(RUNTIME_ENV) private readonly env: RuntimeEnv,
  ) {}

  onModuleInit(): void {
    this.payments.handleCaptured((client, payment) => this.captured(client, payment));
    // Unpaid checkouts expire on the API's own clock (every minute) and before every checkout.
    if (this.db.configured && this.env.environment !== 'test') {
      this.timer = setInterval(() => {
        void this.expireDue().catch((error) => this.logger.warn(`expiry sweep failed: ${(error as Error).message}`));
        void this.payments.sweep().catch((error) => this.logger.warn(`refund sweep failed: ${(error as Error).message}`));
      }, 60_000);
      this.timer.unref();
    }
  }

  onApplicationShutdown(): void { if (this.timer) clearInterval(this.timer); }

  /** Another module (fulfilment) adds its facts to the order page. */
  addDetail(source: DetailSource): void { this.details.push(source); }

  // ── who may see an order ─────────────────────────────────────────────────────────────────────────────────────
  private async sellerStaffOf(db: Db, personId: string): Promise<string[]> {
    return (await db.query(`select distinct partner_id from partners.staff where person_id = $1 and status = 'active'`, [personId])).rows.map((r) => r.partner_id);
  }

  private async accountsOf(db: Db, personId: string): Promise<string[]> {
    return (await db.query(`select distinct organisation_id from accounts.members where person_id = $1 and status = 'active'`, [personId])).rows.map((r) => r.organisation_id);
  }

  /** 'buyer', 'seller' or 'staff' (with orders:read or orders:manage over the delivery place); 403 otherwise. */
  async role(db: Db, actor: Actor, order: { personId: string; organisationId: string | null; sellerId: string | null; nodePath: string[] }, permission: 'orders:read' | 'orders:manage' = 'orders:read') {
    if (this.access.can(actor, permission, { path: order.nodePath })) return 'staff' as const;
    if (order.personId === actor.personId) return 'buyer' as const;
    if (order.organisationId && (await this.accountsOf(db, actor.personId)).includes(order.organisationId)) return 'buyer' as const;
    if (order.sellerId && (await this.sellerStaffOf(db, actor.personId)).includes(order.sellerId)) return 'seller' as const;
    throw notFound('Order');
  }

  async loadOrder(db: Db, id: string, lock = false) {
    const row = (await db.query(`select ${ORDER} from ${ORDER_FROM} where o.id = $1 ${lock ? 'for update of o' : ''}`, [id])).rows[0];
    if (!row) throw notFound('Order');
    return row;
  }

  async event(client: PoolClient, actor: AnyActor | null, orderId: string, status: string, note: string | null) {
    await client.query(`insert into orders.events (id, order_id, status, note, actor_id, actor_label) values ($1, $2, $3, $4, $5, $6)`,
      [uuidv7(), orderId, status, note, actor && !isSystem(actor) ? actor.personId : null, actor ? (isSystem(actor) ? actor.system : actor.name) : null]);
  }

  async setStatus(client: PoolClient, actor: AnyActor | null, meta: RequestMeta, order: { id: string; nodeId: string; status: string }, status: (typeof ORDER_STATUSES)[number], note: string | null) {
    await client.query(`update orders.orders set status = $2, status_reason = $3, version = version + 1, updated_at = now() where id = $1`, [order.id, status, note]);
    await this.event(client, actor, order.id, status, note);
    await this.audit.write(client, actor ?? { system: 'orders' }, meta, { action: `orders.order.${status}`, subjectType: 'orders.order', subjectId: order.id, scopeNodeId: order.nodeId, detail: { from: order.status, note } });
  }

  // ── checkout ─────────────────────────────────────────────────────────────────────────────────────────────────
  async checkout(actor: Actor, meta: RequestMeta, input: CheckoutInput) {
    const earlier = (await this.db.pool.query(`select id from orders.checkouts where person_id = $1 and idempotency_key = $2`, [actor.personId, input.idempotencyKey])).rows[0];
    if (earlier) return this.getCheckout(actor, earlier.id);
    await this.expireDue();
    await this.cart.requireBuyer(this.db.pool, actor, input.organisationId);
    const open = await this.cart.openCartFor(this.db.pool, actor, input.organisationId);
    if (!open) throw conflict('The cart is empty.', 'cart_not_ready');
    const priced = await this.cart.price(this.db.pool, actor, open, input.organisationId);
    if (input.cartVersion !== undefined && input.cartVersion !== priced.version) throw conflict('The cart changed since you looked at it. Check it again before paying.', 'cart_changed');
    if (!priced.ready || !priced.nodeId) throw conflict(`The cart cannot be checked out yet: ${priced.problems.join(' ')}`, 'cart_not_ready');
    const nodeId = priced.nodeId;
    if (!(await this.settings.value<boolean>('feature.customer_ordering', nodeId))) throw conflict(`Ordering is not open in ${priced.nodeName} yet (setting feature.customer_ordering).`, 'ordering_closed');
    let gateways: { primary: string; fallback: string | null } | null = null;
    if (input.paymentMethod === 'cod') {
      if (!(await this.settings.value<boolean>('payments.cod_enabled', nodeId))) throw conflict('Cash on delivery is not offered here.', 'cod_not_offered');
      const max = await this.settings.value<number>('payments.cod_max_paise', nodeId);
      if (priced.totalGrossPaise > max) throw conflict(`Cash on delivery is offered up to ₹${Math.trunc(max / 100)}; pay this one online.`, 'cod_limit');
    } else {
      gateways = await this.payments.choose(this.db.pool, nodeId);
    }
    const minutes = await this.settings.value<number>('checkout.payment_minutes', null);
    const expiresAt = input.paymentMethod === 'online' ? new Date(Date.now() + minutes * 60_000) : null;
    const returnDays = new Map((await this.db.pool.query(
      `select v.id, c.return_days from catalogue.variants v join catalogue.items i on i.id = v.item_id join catalogue.categories c on c.id = i.category_id where v.id = any($1::uuid[])`,
      [priced.lines.map((l) => l.variantId)])).rows.map((r) => [r.id as string, r.return_days as number | null]));
    const hsn = new Map((await this.db.pool.query(
      `select v.id, coalesce(i.content ->> 'hsnSac', c.hsn_sac) as hsn from catalogue.variants v join catalogue.items i on i.id = v.item_id join catalogue.categories c on c.id = i.category_id where v.id = any($1::uuid[])`,
      [priced.lines.map((l) => l.variantId)])).rows.map((r) => [r.id as string, r.hsn as string | null]));

    const created = await this.db.tx(async (client) => {
      const cart = (await client.query(`select id, version, status from cart.carts where id = $1 for update`, [open.id])).rows[0];
      if (cart.status !== 'open' || cart.version !== priced.version) throw conflict('The cart changed while checking out. Check it again before paying.', 'cart_changed');
      const again = (await client.query(`select id from orders.checkouts where person_id = $1 and idempotency_key = $2`, [actor.personId, input.idempotencyKey])).rows[0];
      if (again) return { checkoutId: again.id as string, paymentId: null, reference: '', fresh: false };
      const checkoutId = uuidv7();
      const number = `CO-${(await client.query(`select nextval('orders.checkout_numbers') as n`)).rows[0].n}`;
      await client.query(
        `insert into orders.checkouts (id, number, person_id, organisation_id, cart_id, node_id, pincode, address, contact_name, contact_phone, payment_method, total_gross_paise, total_net_paise, status, idempotency_key, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [checkoutId, number, actor.personId, input.organisationId, open.id, nodeId, priced.pincode, input.address, input.contactName || actor.name, input.contactPhone, input.paymentMethod,
          priced.totalGrossPaise, priced.totalNetPaise, input.paymentMethod === 'cod' ? 'placed' : 'awaiting_payment', input.idempotencyKey, expiresAt],
      );
      for (const group of priced.sellers) {
        const orderId = uuidv7();
        const orderNumber = `OD-${(await client.query(`select nextval('orders.order_numbers') as n`)).rows[0].n}`;
        const status = input.paymentMethod === 'cod' ? 'placed' : 'awaiting_payment';
        await client.query(
          `insert into orders.orders (id, number, checkout_id, person_id, organisation_id, seller_id, node_id, payment_method, status, total_gross_paise, total_net_paise)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [orderId, orderNumber, checkoutId, actor.personId, input.organisationId, group.sellerId, nodeId, input.paymentMethod, status, group.totalGrossPaise, group.totalNetPaise],
        );
        for (const line of group.lines) {
          await client.query(
            `insert into orders.lines (id, order_id, variant_id, pack_id, quantity, units, item_name, variant_name, pack_name, hsn_sac, gst_rate_bp, unit_gross_paise, unit_net_paise,
                                       total_gross_paise, total_net_paise, price_list_id, offer_id, return_days)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
            [uuidv7(), orderId, line.variantId, line.packId, line.quantity, line.units, line.itemName, line.variantName, line.packName, hsn.get(line.variantId) ?? null, line.gstRateBp ?? 0,
              line.unitGrossPaise, line.unitNetPaise, line.totalGrossPaise, line.totalNetPaise, line.priceListId, line.offerId, returnDays.get(line.variantId) ?? null],
          );
          await this.inventory.reserve(client, actor, { sellerId: group.sellerId, nodeId, variantId: line.variantId, units: line.units, refType: 'order', refId: orderId, expiresAt });
        }
        await this.event(client, actor, orderId, status, input.paymentMethod === 'cod' ? 'Placed: cash on delivery' : 'Waiting for payment');
        await this.audit.write(client, actor, meta, { action: 'orders.order.created', subjectType: 'orders.order', subjectId: orderId, scopeNodeId: nodeId, detail: { number: orderNumber, checkout: number, seller: group.sellerName, totalGrossPaise: group.totalGrossPaise } });
      }
      const paymentId = await this.payments.create(client, { checkoutId, method: input.paymentMethod, amountPaise: priced.totalGrossPaise, gateway: input.paymentMethod === 'cod' ? 'cod' : (gateways!.primary as 'sandbox') });
      if (input.paymentMethod === 'cod') await this.cart.removeOrdered(client, open.id, priced.lines);
      await this.audit.write(client, actor, meta, { action: 'orders.checkout.created', subjectType: 'orders.checkout', subjectId: checkoutId, scopeNodeId: nodeId, detail: { number, method: input.paymentMethod, totalGrossPaise: priced.totalGrossPaise, orders: priced.sellers.length } });
      return { checkoutId, paymentId, reference: number, fresh: true };
    });

    let client: Record<string, string | number> | null = null;
    if (created.fresh && input.paymentMethod === 'online') {
      try {
        client = await this.payments.openGatewayOrder(created.paymentId!, { reference: created.reference, customerId: actor.personId, phone: input.contactPhone, name: input.contactName || actor.name, fallback: (gateways!.fallback as 'sandbox') ?? null });
      } catch (error) {
        await this.db.tx(async (tx) => this.closeCheckout(tx, { system: 'checkout' }, meta, created.checkoutId, 'failed', 'The payment gateway could not start the payment'));
        throw error;
      }
    }
    return { ...(await this.getCheckout(actor, created.checkoutId)), paymentClient: client };
  }

  /** Money captured: place the orders and keep their stock (same transaction as the capture). */
  private async captured(client: PoolClient, payment: CapturedPayment) {
    const checkout = (await client.query(`select id, number, status, cart_id, node_id from orders.checkouts where id = $1 for update`, [payment.checkoutId])).rows[0];
    if (!checkout || checkout.status === 'paid' || checkout.status === 'placed') return;
    const meta = {};
    const orders = (await client.query(`select id, status, node_id as "nodeId", seller_id as "sellerId" from orders.orders where checkout_id = $1 for update`, [checkout.id])).rows;
    const lines = (await client.query(`select l.order_id, l.variant_id as "variantId", l.pack_id as "packId", l.units from orders.lines l join orders.orders o on o.id = l.order_id where o.checkout_id = $1`, [checkout.id])).rows;
    const actor = { system: `gateway:${payment.gateway}` };
    if (checkout.status === 'awaiting_payment') {
      for (const order of orders) {
        await this.inventory.keep(client, 'order', order.id);
        await this.setStatus(client, actor, meta, order, 'placed', 'Paid');
      }
      await client.query(`update orders.checkouts set status = 'paid', expires_at = null, updated_at = now() where id = $1`, [checkout.id]);
      await this.cart.removeOrdered(client, checkout.cart_id, lines);
      return;
    }
    // Paid after the checkout expired or was cancelled: hold the stock again if it is still there.
    await client.query('savepoint late_payment');
    try {
      for (const order of orders) {
        for (const line of lines.filter((l) => l.order_id === order.id)) {
          await this.inventory.reserve(client, actor, { sellerId: order.sellerId, nodeId: order.nodeId, variantId: line.variantId, units: line.units, refType: 'order', refId: order.id, expiresAt: null });
        }
        await this.setStatus(client, actor, meta, order, 'placed', `Paid after the checkout had ${checkout.status === 'expired' ? 'expired' : 'been cancelled'}; stock held again`);
      }
      await client.query(`update orders.checkouts set status = 'paid', expires_at = null, updated_at = now() where id = $1`, [checkout.id]);
      await this.cart.removeOrdered(client, checkout.cart_id, lines);
      await client.query('release savepoint late_payment');
    } catch {
      await client.query('rollback to savepoint late_payment');
      await client.query(`update orders.checkouts set status = 'needs_refund', updated_at = now() where id = $1`, [checkout.id]);
      await this.audit.write(client, actor, meta, { action: 'orders.checkout.needs_refund', subjectType: 'orders.checkout', subjectId: checkout.id, scopeNodeId: checkout.node_id, detail: { reason: 'paid after expiry and the stock is gone', amountPaise: payment.amountPaise } });
    }
  }

  /** Expires one checkout (or fails it): orders cancelled, stock released, payment closed. */
  private async closeCheckout(client: PoolClient, actor: AnyActor, meta: RequestMeta, checkoutId: string, status: 'expired' | 'failed' | 'cancelled', note: string) {
    const checkout = (await client.query(`select id, status from orders.checkouts where id = $1 for update`, [checkoutId])).rows[0];
    if (!checkout || checkout.status !== 'awaiting_payment') return false;
    const orders = (await client.query(`select id, status, node_id as "nodeId" from orders.orders where checkout_id = $1 for update`, [checkoutId])).rows;
    for (const order of orders) {
      await this.inventory.releaseRef(client, actor, 'order', order.id, note);
      await this.setStatus(client, actor, meta, order, 'cancelled', note);
    }
    await client.query(`update orders.checkouts set status = $2, updated_at = now() where id = $1`, [checkoutId, status]);
    await this.payments.close(client, checkoutId, status === 'failed' ? 'cancelled' : status === 'expired' ? 'expired' : 'cancelled');
    return true;
  }

  /** Unpaid checkouts past their time: expired, stock released. */
  async expireDue(): Promise<number> {
    const due = (await this.db.pool.query(`select id from orders.checkouts where status = 'awaiting_payment' and expires_at < now() order by expires_at limit 200`)).rows;
    let count = 0;
    for (const row of due) {
      if (await this.db.tx((client) => this.closeCheckout(client, { system: 'checkout-expiry' }, {}, row.id, 'expired', 'Not paid in time'))) count++;
    }
    return count;
  }

  // ── reading ──────────────────────────────────────────────────────────────────────────────────────────────────
  async getCheckout(actor: Actor, id: string) {
    const checkout = (await this.db.pool.query(
      `select c.id, c.number, c.person_id as "personId", c.organisation_id as "organisationId", c.node_id as "nodeId", n.name as "nodeName", n.path as "nodePath", c.pincode, c.address,
              c.contact_name as "contactName", c.contact_phone as "contactPhone", c.payment_method as "paymentMethod", c.total_gross_paise::int as "totalGrossPaise",
              c.total_net_paise::int as "totalNetPaise", c.status, c.expires_at as "expiresAt", c.created_at as "createdAt"
         from orders.checkouts c join geography.nodes n on n.id = c.node_id where c.id = $1`, [id])).rows[0];
    if (!checkout) throw notFound('Checkout');
    const as = await this.role(this.db.pool, actor, { personId: checkout.personId, organisationId: checkout.organisationId, sellerId: null, nodePath: checkout.nodePath });
    const orders = (await this.db.pool.query(`select ${ORDER} from ${ORDER_FROM} where o.checkout_id = $1 order by o.number`, [id])).rows;
    const payment = await this.payments.view(this.db.pool, id, as === 'staff' && this.access.can(actor, 'payments:read', { path: checkout.nodePath }));
    const refunds = await this.payments.refundsFor(this.db.pool, { checkoutId: id });
    const { nodePath: _p, ...rest } = checkout;
    return { ...rest, orders: orders.map(({ nodePath: _n, ...o }) => o), payment, refunds };
  }

  async confirmPayment(actor: Actor, meta: RequestMeta, checkoutId: string) {
    await this.getCheckout(actor, checkoutId);
    await this.payments.confirm(this.db.pool, checkoutId, meta);
    return this.getCheckout(actor, checkoutId);
  }

  async sandboxPay(actor: Actor, meta: RequestMeta, checkoutId: string, outcome: 'success' | 'failure') {
    const checkout = await this.getCheckout(actor, checkoutId);
    if (checkout.personId !== actor.personId) throw forbidden('Only the buyer pays.');
    const result = await this.payments.sandboxPay(this.db.pool, checkoutId, outcome, meta);
    return { ...(await this.getCheckout(actor, checkoutId)), outcome: result.outcome };
  }

  async listMine(actor: Actor, limit: number) {
    const accounts = await this.accountsOf(this.db.pool, actor.personId);
    const { rows } = await this.db.pool.query(
      `select ${ORDER} from ${ORDER_FROM} where o.person_id = $1 or o.organisation_id = any($2::uuid[]) order by o.created_at desc limit $3`, [actor.personId, accounts, limit]);
    return { data: rows.map(({ nodePath: _p, ...r }) => r) };
  }

  /** Orders for staff in scope, or a seller's own orders (sellerId given and the caller is its staff). */
  async list(actor: Actor, filter: { status?: string; sellerId?: string; nodeId?: string; q?: string; limit: number }) {
    const params: unknown[] = [];
    const where: string[] = [];
    const add = (sql: string, value: unknown) => { params.push(value); where.push(sql.replace(/\?/g, `$${params.length}`)); };
    const mine = await this.sellerStaffOf(this.db.pool, actor.personId);
    const scopes = scopesFor(actor.assignments, 'orders:read');
    if (filter.sellerId && mine.includes(filter.sellerId)) add('o.seller_id = ?', filter.sellerId);
    else {
      if (!scopes.length) throw forbidden();
      if (!scopes.includes(null)) add('o.node_id in (select id from geography.nodes where path && ?::uuid[])', scopes);
      if (filter.sellerId) add('o.seller_id = ?', filter.sellerId);
    }
    if (filter.status) add('o.status = ?', filter.status);
    if (filter.nodeId) add('? = any(n.path)', filter.nodeId);
    if (filter.q) add('(o.number ilike ? or c.number ilike ? or pe.name ilike ?)', `%${filter.q.replace(/[%_\\]/g, '')}%`);
    params.push(filter.limit);
    const { rows } = await this.db.pool.query(`select ${ORDER} from ${ORDER_FROM} ${where.length ? 'where ' + where.join(' and ') : ''} order by o.created_at desc limit $${params.length}`, params);
    return { data: rows.map(({ nodePath: _p, ...r }) => r), sellers: mine };
  }

  async getOrder(actor: Actor, id: string) {
    const order = await this.loadOrder(this.db.pool, id);
    const as = await this.role(this.db.pool, actor, order);
    const [lines, events] = await Promise.all([
      this.db.pool.query(`select ${LINE} from orders.lines l where l.order_id = $1 order by l.item_name, l.variant_name`, [id]),
      this.db.pool.query(`select status, note, actor_label as "actorLabel", at from orders.events where order_id = $1 order by at, id`, [id]),
    ]);
    const extra = await Promise.all(this.details.map((source) => source(this.db.pool, actor, order, as)));
    const { nodePath: _p, ...rest } = order;
    return { ...rest, as, lines: lines.rows, events: events.rows, ...Object.assign({}, ...extra) };
  }

  async orderLines(db: Db, orderId: string) {
    return (await db.query(`select ${LINE} from orders.lines l where l.order_id = $1 order by l.item_name, l.variant_name`, [orderId])).rows;
  }

  /** When every order of a checkout is cancelled or rejected before payment or delivery, the checkout closes too. */
  async closeIfNothingLeft(client: PoolClient, checkoutId: string) {
    const left = (await client.query(`select count(*)::int as n from orders.orders where checkout_id = $1 and status not in ('cancelled', 'rejected')`, [checkoutId])).rows[0].n;
    if (left > 0) return;
    await client.query(`update orders.checkouts set status = 'cancelled', updated_at = now() where id = $1 and status in ('awaiting_payment', 'placed')`, [checkoutId]);
    await this.payments.close(client, checkoutId, 'cancelled');
  }

  /** The buyer (or staff with orders:manage) cancels an order before dispatch; money paid online goes back. */
  async cancel(actor: Actor, meta: RequestMeta, id: string, reason: string) {
    const result = await this.db.tx(async (client) => {
      const order = await this.loadOrder(client, id, true);
      const as = await this.role(client, actor, order, 'orders:manage').catch(() => this.role(client, actor, order));
      if (as === 'seller') throw forbidden('A seller rejects an order instead of cancelling it.');
      if (as === 'staff' && !this.access.can(actor, 'orders:manage', { path: order.nodePath })) throw forbidden();
      if (!['awaiting_payment', 'placed', 'accepted', 'packed'].includes(order.status)) throw conflict(`An order that is ${order.status} cannot be cancelled.`, 'not_cancellable');
      await this.inventory.releaseRef(client, actor, 'order', id, `Cancelled: ${reason}`);
      await this.setStatus(client, actor, meta, order, 'cancelled', reason);
      const refund = await this.payments.requestRefund(client, actor, meta, { checkoutId: order.checkoutId, orderId: id, returnId: null, cause: 'cancelled', amountPaise: order.totalGrossPaise, nodeId: order.nodeId, note: reason });
      await this.closeIfNothingLeft(client, order.checkoutId);
      return { id, status: 'cancelled', refund };
    });
    if (result.refund) await this.payments.runQueued();
    return result;
  }

  /** A checkout paid after it expired whose stock was gone: its money goes back (a second person above the limit). */
  async refundCheckout(actor: Actor, meta: RequestMeta, checkoutId: string, note: string) {
    const refund = await this.db.tx(async (client) => {
      const checkout = (await client.query(`select c.id, c.number, c.status, c.node_id as "nodeId", n.path from orders.checkouts c join geography.nodes n on n.id = c.node_id where c.id = $1 for update of c`, [checkoutId])).rows[0];
      if (!checkout) throw notFound('Checkout');
      if (!this.access.can(actor, 'payments:refund', { path: checkout.path })) throw forbidden();
      if (checkout.status !== 'needs_refund') throw conflict(`This checkout is ${checkout.status.replace(/_/g, ' ')}; only one marked for refund is refunded here.`, 'wrong_status');
      const paid = await this.payments.forCheckout(client, checkoutId);
      const asked = await this.payments.requestRefund(client, actor, meta, { checkoutId, orderId: null, returnId: null, cause: 'late_payment', amountPaise: paid?.capturedPaise ?? 0, nodeId: checkout.nodeId, note });
      if (!asked) throw conflict('Nothing is left to refund on this checkout.', 'nothing_to_refund');
      await client.query(`update orders.checkouts set status = 'cancelled', updated_at = now() where id = $1`, [checkoutId]);
      await this.audit.write(client, actor, meta, { action: 'orders.checkout.refunded', subjectType: 'orders.checkout', subjectId: checkoutId, scopeNodeId: checkout.nodeId, detail: { number: checkout.number, refund: asked.number, note } });
      return asked;
    });
    await this.payments.runQueued();
    return { ...(await this.getCheckout(actor, checkoutId)), refund };
  }
}
