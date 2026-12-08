/**
 * Cart module: one open cart per person (and per account they buy for), its lines, and the priced view that groups
 * lines by seller exactly as checkout will split them into orders.
 *
 * Why it exists: customers and institutional buyers collect products from several sellers in one cart (setting
 *   `cart.unified_multi_seller`), and must see before paying who sells each line, at what price and why, and whether
 *   it is in stock at their place (blueprint Phase 3, "unified cart").
 * Purpose: set the delivery place (an area, or a pincode that finds one); add, change and remove lines; price every
 *   line through the one price resolver (seller, price with and without GST, volume breaks, quantity rules,
 *   availability, assortments); check stock with the seller at the place; group lines by seller with totals; list
 *   every problem that would stop checkout. The priced view is what checkout re-computes and freezes.
 * Must never: trust a price, seller or stock figure sent by the client, hold money as a floating-point number, let
 *   a person use another person's cart, or let someone buy for an account they are not a buyer of.
 * Dependencies: core (db, errors), audit, settings, pricing (resolver), inventory (stock answer). Consumers:
 *   cart.controller, checkout.
 */
import { Injectable } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import type { PoolClient } from 'pg';
import type { Actor, RequestMeta } from '../core/actor';
import { DbService, type Db } from '../core/db.service';
import { badRequest, conflict, forbidden, notFound } from '../core/errors';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { PricingService } from '../pricing/pricing.service';
import { InventoryService } from '../inventory/inventory.service';

export const BUYING_ROLES = ['admin', 'buyer'] as const;

export interface PricedLine {
  id: string; variantId: string; packId: string | null; quantity: number; units: number;
  itemId: string; itemName: string; variantName: string; packName: string | null; kind: string;
  sellerId: string | null; sellerName: string | null; offerId: string | null; priceListId: string | null;
  unitGrossPaise: number | null; unitNetPaise: number | null; totalGrossPaise: number | null; totalNetPaise: number | null; gstRateBp: number | null; mrpPaise: number | null;
  stock: { tracked: boolean; units: number } | null; problems: string[]; steps: string[];
}
export interface SellerGroup { sellerId: string | null; sellerName: string; lines: PricedLine[]; totalGrossPaise: number; totalNetPaise: number; gstPaise: number }
export interface PricedCart {
  id: string | null; organisationId: string | null; organisationName: string | null; nodeId: string | null; nodeName: string | null; pincode: string | null; version: number;
  lines: PricedLine[]; sellers: SellerGroup[]; totalGrossPaise: number; totalNetPaise: number; gstPaise: number; problems: string[]; ready: boolean;
}

@Injectable()
export class CartService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly pricing: PricingService,
    private readonly inventory: InventoryService,
  ) {}

  /** The caller may buy for the account: an active buyer or admin of it. */
  async requireBuyer(db: Db, actor: Actor, organisationId: string | null) {
    if (!organisationId) return null;
    const row = (await db.query(
      `select o.id, o.legal_name as name, o.status from accounts.organisations o join accounts.members m on m.organisation_id = o.id
        where o.id = $1 and m.person_id = $2 and m.status = 'active' and m.role = any($3::text[]) limit 1`, [organisationId, actor.personId, BUYING_ROLES])).rows[0];
    if (!row) throw forbidden('You are not a buyer for this account.');
    return row as { id: string; name: string; status: string };
  }

  private async openCart(db: Db, actor: Actor, organisationId: string | null, lock = false) {
    return (await db.query(
      `select id, organisation_id as "organisationId", node_id as "nodeId", pincode, version from cart.carts
        where person_id = $1 and organisation_id is not distinct from $2::uuid and status = 'open' ${lock ? 'for update' : ''}`, [actor.personId, organisationId])).rows[0] as
      { id: string; organisationId: string | null; nodeId: string | null; pincode: string | null; version: number } | undefined;
  }

  private async ensureCart(client: PoolClient, actor: Actor, organisationId: string | null) {
    const found = await this.openCart(client, actor, organisationId, true);
    if (found) return found;
    const id = uuidv7();
    await client.query(`insert into cart.carts (id, person_id, organisation_id) values ($1, $2, $3) on conflict do nothing`, [id, actor.personId, organisationId]);
    return (await this.openCart(client, actor, organisationId, true))!;
  }

  async get(actor: Actor, organisationId: string | null) {
    await this.requireBuyer(this.db.pool, actor, organisationId);
    const cart = await this.openCart(this.db.pool, actor, organisationId);
    return this.price(this.db.pool, actor, cart ?? null, organisationId);
  }

  /** Every open cart of the caller (for themselves and each account), with its line count. */
  async mine(actor: Actor) {
    const { rows } = await this.db.pool.query(
      `select c.id, c.organisation_id as "organisationId", o.legal_name as "organisationName", (select count(*)::int from cart.lines l where l.cart_id = c.id) as lines
         from cart.carts c left join accounts.organisations o on o.id = c.organisation_id where c.person_id = $1 and c.status = 'open' order by c.updated_at desc`, [actor.personId]);
    const accounts = (await this.db.pool.query(
      `select distinct o.id, o.legal_name as name, o.status from accounts.members m join accounts.organisations o on o.id = m.organisation_id
        where m.person_id = $1 and m.status = 'active' and m.role = any($2::text[]) order by o.legal_name`, [actor.personId, BUYING_ROLES])).rows;
    return { data: rows, accounts };
  }

  async setPlace(actor: Actor, meta: RequestMeta, input: { organisationId: string | null; nodeId?: string | null; pincode?: string | null }) {
    const cart = await this.db.tx(async (client) => {
      await this.requireBuyer(client, actor, input.organisationId);
      const place = await this.findPlace(client, input);
      const cart = await this.ensureCart(client, actor, input.organisationId);
      await client.query(`update cart.carts set node_id = $2, pincode = $3, version = version + 1, updated_at = now() where id = $1`, [cart.id, place.id, input.pincode ?? null]);
      await this.audit.write(client, actor, meta, { action: 'cart.place.set', subjectType: 'cart.cart', subjectId: cart.id, scopeNodeId: place.id, detail: { pincode: input.pincode ?? null } });
      return cart;
    });
    // Priced after commit, on the pool: the resolver runs several reads at once.
    return this.price(this.db.pool, actor, await this.openCart(this.db.pool, actor, input.organisationId) ?? cart, input.organisationId);
  }

  /** An area (or centre) by id, or the served area holding the pincode. */
  async findPlace(db: Db, input: { nodeId?: string | null; pincode?: string | null }) {
    if (input.nodeId) {
      const row = (await db.query(`select id, name, level, pincodes from geography.nodes where id = $1`, [input.nodeId])).rows[0];
      if (!row) throw notFound('Place');
      if (!['area', 'centre'].includes(row.level)) throw badRequest('Choose an area to deliver to (or give the pincode).');
      if (input.pincode && row.level === 'area' && row.pincodes.length && !row.pincodes.includes(input.pincode)) throw badRequest(`Pincode ${input.pincode} is not in ${row.name}.`);
      return row as { id: string; name: string };
    }
    if (!input.pincode) throw badRequest('Give the area or the pincode to deliver to.');
    const rows = (await db.query(`select id, name from geography.nodes where level = 'area' and $1 = any(pincodes) and status not in ('closed') order by created_at limit 2`, [input.pincode])).rows;
    if (!rows.length) throw conflict(`We do not deliver to pincode ${input.pincode} yet.`, 'not_served');
    return rows[0] as { id: string; name: string };
  }

  /** Adds, changes (quantity) or removes (quantity 0) a line. */
  async setLine(actor: Actor, meta: RequestMeta, input: { organisationId: string | null; variantId: string; packId?: string | null; quantity: number; add?: boolean }) {
    const cart = await this.db.tx(async (client) => {
      await this.requireBuyer(client, actor, input.organisationId);
      const variant = (await client.query(
        `select v.id, v.status, i.kind, i.name, p.id as "packId", p.status as "packStatus" from catalogue.variants v join catalogue.items i on i.id = v.item_id
           left join catalogue.packs p on p.id = $2 and p.variant_id = v.id where v.id = $1`, [input.variantId, input.packId ?? null])).rows[0];
      if (!variant) throw notFound('Variant');
      if (input.packId && !variant.packId) throw notFound('Pack');
      if (variant.kind !== 'product') throw badRequest(`${variant.name} is a service: services are booked with a time slot (Phase 4), not added to the cart yet.`);
      const cart = await this.ensureCart(client, actor, input.organisationId);
      const existing = (await client.query(`select id, quantity from cart.lines where cart_id = $1 and variant_id = $2 and pack_id is not distinct from $3::uuid for update`, [cart.id, input.variantId, input.packId ?? null])).rows[0];
      const quantity = input.add && existing ? existing.quantity + input.quantity : input.quantity;
      if (quantity > 100000) throw badRequest('At most 100,000 of one item in a cart.');
      if (quantity <= 0) {
        if (existing) await client.query(`delete from cart.lines where id = $1`, [existing.id]);
      } else if (existing) {
        await client.query(`update cart.lines set quantity = $2, updated_at = now() where id = $1`, [existing.id, quantity]);
      } else {
        if (variant.status !== 'active' || (input.packId && variant.packStatus !== 'active')) throw conflict(`${variant.name} is no longer sold in this form.`);
        const max = await this.settings.value<number>('cart.max_lines', null, client);
        const count = (await client.query(`select count(*)::int as n from cart.lines where cart_id = $1`, [cart.id])).rows[0].n;
        if (count >= max) throw conflict(`A cart holds at most ${max} different items (setting cart.max_lines).`);
        await client.query(`insert into cart.lines (id, cart_id, variant_id, pack_id, quantity) values ($1, $2, $3, $4, $5)`, [uuidv7(), cart.id, input.variantId, input.packId ?? null, quantity]);
      }
      await client.query(`update cart.carts set version = version + 1, updated_at = now() where id = $1`, [cart.id]);
      await this.audit.write(client, actor, meta, { action: 'cart.line.set', subjectType: 'cart.cart', subjectId: cart.id, scopeNodeId: cart.nodeId, detail: { variantId: input.variantId, packId: input.packId ?? null, quantity } });
      return cart;
    });
    return this.price(this.db.pool, actor, await this.openCart(this.db.pool, actor, input.organisationId) ?? null, input.organisationId);
  }

  async clear(actor: Actor, organisationId: string | null) {
    await this.db.tx(async (client) => {
      const cart = await this.openCart(client, actor, organisationId, true);
      if (cart) {
        await client.query(`delete from cart.lines where cart_id = $1`, [cart.id]);
        await client.query(`update cart.carts set version = version + 1, updated_at = now() where id = $1`, [cart.id]);
      }
    });
    return this.price(this.db.pool, actor, await this.openCart(this.db.pool, actor, organisationId) ?? null, organisationId);
  }

  /** After an order is paid or placed: take the ordered lines out of the cart (other lines stay). */
  async removeOrdered(client: PoolClient, cartId: string, lines: Array<{ variantId: string; packId: string | null }>) {
    for (const line of lines) await client.query(`delete from cart.lines where cart_id = $1 and variant_id = $2 and pack_id is not distinct from $3::uuid`, [cartId, line.variantId, line.packId]);
    await client.query(`update cart.carts set version = version + 1, updated_at = now() where id = $1`, [cartId]);
  }

  async openCartFor(db: Db, actor: Actor, organisationId: string | null) {
    return this.openCart(db, actor, organisationId);
  }

  /** The priced view: every line through the price resolver and the stock answer, grouped by seller. */
  async price(db: Db, actor: Actor, cart: { id: string; nodeId: string | null; pincode: string | null; version: number } | null, organisationId: string | null): Promise<PricedCart> {
    const organisation = organisationId ? (await db.query(`select id, legal_name as name, status from accounts.organisations where id = $1`, [organisationId])).rows[0] : null;
    const node = cart?.nodeId ? (await db.query(`select id, name from geography.nodes where id = $1`, [cart.nodeId])).rows[0] : null;
    const rows = cart ? (await db.query(
      `select l.id, l.variant_id as "variantId", l.pack_id as "packId", l.quantity, v.name as "variantName", i.id as "itemId", i.name as "itemName", i.kind, p.name as "packName", coalesce(p.units, 1) as "packUnits"
         from cart.lines l join catalogue.variants v on v.id = l.variant_id join catalogue.items i on i.id = v.item_id left join catalogue.packs p on p.id = l.pack_id
        where l.cart_id = $1 order by l.added_at, l.id`, [cart.id])).rows : [];
    const problems: string[] = [];
    if (!cart?.nodeId) problems.push('Choose where to deliver (area or pincode).');
    if (organisation && organisation.status !== 'active') problems.push(`The account ${organisation.name} is ${organisation.status}, so it cannot order yet.`);
    if (!rows.length) problems.push('The cart is empty.');
    const lines: PricedLine[] = [];
    for (const r of rows) {
      const units = r.quantity * r.packUnits;
      const base: PricedLine = {
        id: r.id, variantId: r.variantId, packId: r.packId, quantity: r.quantity, units, itemId: r.itemId, itemName: r.itemName, variantName: r.variantName, packName: r.packName, kind: r.kind,
        sellerId: null, sellerName: null, offerId: null, priceListId: null, unitGrossPaise: null, unitNetPaise: null, totalGrossPaise: null, totalNetPaise: null, gstRateBp: null, mrpPaise: null,
        stock: null, problems: [], steps: [],
      };
      if (!cart?.nodeId) { lines.push(base); continue; }
      const answer = await this.pricing.resolvePrice(db, {
        variantId: r.variantId, packId: r.packId, nodeId: cart.nodeId, quantity: r.quantity, organisationId, personId: actor.personId,
      }) as Record<string, any>;
      base.steps = answer.steps ?? [];
      base.mrpPaise = answer.item?.mrpPaise ?? null;
      base.gstRateBp = answer.item?.gstRateBp ?? null;
      if (answer.priceOnRequest) {
        base.problems.push('No price for you here: ask for a quote.', ...(answer.reasons ?? []));
        lines.push(base);
        continue;
      }
      base.problems.push(...(answer.reasons ?? []));
      const source = answer.source ?? {};
      base.sellerId = source.type === 'list' ? source.sellerId ?? null : null;
      base.sellerName = source.type === 'list' ? source.sellerName ?? 'GETITALL' : 'GETITALL';
      base.offerId = source.offerId ?? null;
      base.priceListId = source.type === 'list' ? source.id : null;
      base.unitGrossPaise = answer.price.unitGrossPaise;
      base.unitNetPaise = answer.price.unitNetPaise;
      base.totalGrossPaise = answer.price.totalGrossPaise;
      base.totalNetPaise = answer.price.totalNetPaise;
      const stock = await this.inventory.stockAt(db, base.sellerId, cart.nodeId, r.variantId);
      base.stock = { tracked: stock.tracked, units: stock.units };
      const stockProblem = InventoryService.stockProblem(stock, units);
      if (stockProblem) base.problems.push(stockProblem);
      lines.push(base);
    }
    const bySeller = new Map<string, SellerGroup>();
    for (const line of lines) {
      if (line.totalGrossPaise === null) continue;
      const key = line.sellerId ?? 'getitall';
      const group = bySeller.get(key) ?? { sellerId: line.sellerId, sellerName: line.sellerName ?? 'GETITALL', lines: [], totalGrossPaise: 0, totalNetPaise: 0, gstPaise: 0 };
      group.lines.push(line);
      group.totalGrossPaise += line.totalGrossPaise;
      group.totalNetPaise += line.totalNetPaise ?? 0;
      group.gstPaise = group.totalGrossPaise - group.totalNetPaise;
      bySeller.set(key, group);
    }
    const sellers = [...bySeller.values()];
    if (cart?.nodeId && sellers.length > 1 && !(await this.settings.value<boolean>('cart.unified_multi_seller', cart.nodeId, db))) {
      problems.push(`This cart has items from ${sellers.length} sellers; here each seller checks out separately (setting cart.unified_multi_seller is off).`);
    }
    for (const line of lines) for (const p of line.problems) problems.push(`${line.itemName} (${line.variantName}): ${p}`);
    const totalGrossPaise = sellers.reduce((s, g) => s + g.totalGrossPaise, 0);
    const totalNetPaise = sellers.reduce((s, g) => s + g.totalNetPaise, 0);
    return {
      id: cart?.id ?? null, organisationId, organisationName: organisation?.name ?? null, nodeId: node?.id ?? null, nodeName: node?.name ?? null, pincode: cart?.pincode ?? null, version: cart?.version ?? 0,
      lines, sellers, totalGrossPaise, totalNetPaise, gstPaise: totalGrossPaise - totalNetPaise, problems, ready: problems.length === 0,
    };
  }
}
