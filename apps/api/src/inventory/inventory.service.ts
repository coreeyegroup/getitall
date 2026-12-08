/**
 * Inventory module: stock locations of GETITALL and partners, the append-only stock ledger, current levels and
 * reservations that hold stock for a checkout.
 *
 * Why it exists: a customer must never pay for stock that is not there, and every unit must be traceable from
 *   receipt to dispatch or return (blueprint Phase 3, "stock locations and ledger, reservations"; AGENTS.md: every
 *   stock change is an append-only ledger entry written with its audit row in the same transaction).
 * Purpose: manage locations (a location serves its own place and every place below it, plus listed extra places);
 *   receive, adjust and write off stock (large write-offs wait for a second person, setting
 *   `inventory.write_off_approval_units`); answer how much a seller can sell at a place; reserve stock for a
 *   reference (a checkout), release it, dispatch it and take returns back; release reservations that expired.
 * Must never: change a level without writing its movement in the same transaction, let stock or reservations go
 *   below zero or reserve more than is on hand (database checks), update or delete a movement (trigger), or let a
 *   caller see or move stock outside their places or partner.
 * Dependencies: core (db, access, errors), audit, approvals, settings. Consumers: inventory.controller, cart and
 *   checkout (stock answer, reservations), fulfilment (dispatch, returns).
 */
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import { scopesFor } from '@getitall/permissions';
import type { PoolClient } from 'pg';
import type { Actor, AnyActor, RequestMeta } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService, type Db } from '../core/db.service';
import { badRequest, conflict, forbidden, notFound, stale } from '../core/errors';
import { AuditService } from '../audit/audit.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { SettingsService } from '../settings/settings.service';

export const LOCATION_KINDS = ['warehouse', 'dark_store', 'shop', 'partner_store', 'supplier'] as const;
export type MovementKind = 'receive' | 'adjust' | 'write_off' | 'reserve' | 'release' | 'dispatch' | 'return';
export interface LocationInput {
  code: string; name: string; kind: (typeof LOCATION_KINDS)[number]; partnerId?: string | null; nodeId: string; servesNodeIds?: string[];
  address?: string | null; pincode?: string | null; priority?: number;
}
export type LocationChange = Partial<Omit<LocationInput, 'code' | 'partnerId' | 'nodeId'>> & { version: number; status?: 'active' | 'paused' | 'closed' };
export interface StockAnswer {
  /** A stock record exists for the variant at a location of this seller serving the place. */
  tracked: boolean;
  /** Units that may be sold now (on hand less reserved) across those locations. */
  units: number;
  /** Untracked stock sells (setting inventory.untracked_sells). */
  untrackedSells: boolean;
}

const LOCATION = `l.id, l.code, l.name, l.kind, l.partner_id as "partnerId", coalesce(p.trade_name, p.legal_name) as "partnerName", l.node_id as "nodeId", n.name as "nodeName",
  n.path as "nodePath", l.serves_node_ids as "servesNodeIds", l.address, l.pincode, l.priority, l.status, l.version, l.created_at as "createdAt", l.updated_at as "updatedAt"`;
const LOCATION_FROM = `inventory.locations l join geography.nodes n on n.id = l.node_id left join partners.partners p on p.id = l.partner_id`;
const PARTNER_STOCK_ROLES = ['owner', 'catalogue_manager', 'accounts'];

@Injectable()
export class InventoryService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly settings: SettingsService,
  ) {}

  onModuleInit(): void {
    this.approvals.register('inventory.adjust', async (client, request, checker, meta) => {
      const p = request.payload as { locationId: string; variantId: string; delta: number; kind: 'adjust' | 'write_off'; reason: string };
      return this.writeAdjustment(client, checker, meta, p, request.id);
    });
  }

  // ── who may act on a location ────────────────────────────────────────────────────────────────────────────────
  private async loadLocation(db: Db, id: string, lock = false) {
    const row = (await db.query(`select ${LOCATION} from ${LOCATION_FROM} where l.id = $1 ${lock ? 'for update of l' : ''}`, [id])).rows[0];
    if (!row) throw notFound('Stock location');
    return row;
  }

  private async partnerRoles(db: Db, partnerId: string | null, personId: string): Promise<string[]> {
    if (!partnerId) return [];
    return (await db.query(`select role from partners.staff where partner_id = $1 and person_id = $2 and status = 'active'`, [partnerId, personId])).rows.map((r) => r.role);
  }

  /** Staff holding the permission over the location's place, or the location partner's own staff (any role reads; stock roles write). */
  private async authorise(db: Db, actor: Actor, location: { partnerId: string | null; nodePath: string[] }, permission: 'inventory:read' | 'inventory:manage') {
    if (this.access.can(actor, permission, { path: location.nodePath })) return 'staff' as const;
    const roles = await this.partnerRoles(db, location.partnerId, actor.personId);
    if (roles.length && (permission === 'inventory:read' || roles.some((r) => PARTNER_STOCK_ROLES.includes(r)))) return 'partner' as const;
    throw forbidden();
  }

  // ── locations ────────────────────────────────────────────────────────────────────────────────────────────────
  async listLocations(actor: Actor, filter: { partnerId?: string; nodeId?: string; status?: string }) {
    const scopes = scopesFor(actor.assignments, 'inventory:read');
    const mine = (await this.db.pool.query(`select distinct partner_id from partners.staff where person_id = $1 and status = 'active'`, [actor.personId])).rows.map((r) => r.partner_id as string);
    if (!scopes.length && !mine.length) throw forbidden();
    const params: unknown[] = [];
    const where: string[] = [];
    const add = (sql: string, value: unknown) => { params.push(value); where.push(sql.replace('?', `$${params.length}`)); };
    if (filter.partnerId) add('l.partner_id = ?', filter.partnerId);
    if (filter.status) add('l.status = ?', filter.status);
    if (filter.nodeId) add('l.node_id in (select id from geography.nodes where ? = any(path))', filter.nodeId);
    const rows = (await this.db.pool.query(
      `select ${LOCATION}, (select coalesce(sum(on_hand), 0)::int from inventory.levels lv where lv.location_id = l.id) as "onHand",
              (select coalesce(sum(reserved), 0)::int from inventory.levels lv where lv.location_id = l.id) as "reserved"
         from ${LOCATION_FROM} ${where.length ? 'where ' + where.join(' and ') : ''} order by l.name limit 2000`, params)).rows;
    const visible = rows.filter((r) => this.access.can(actor, 'inventory:read', { path: r.nodePath }) || (r.partnerId && mine.includes(r.partnerId)));
    return { data: visible.map(({ nodePath: _p, ...r }) => r) };
  }

  async getLocation(actor: Actor, id: string) {
    const location = await this.loadLocation(this.db.pool, id);
    const as = await this.authorise(this.db.pool, actor, location, 'inventory:read');
    const levels = (await this.db.pool.query(
      `select lv.variant_id as "variantId", v.code as "variantCode", v.name as "variantName", i.id as "itemId", i.name as "itemName", lv.on_hand as "onHand", lv.reserved,
              lv.on_hand - lv.reserved as "available", lv.reorder_level as "reorderLevel", lv.updated_at as "updatedAt"
         from inventory.levels lv join catalogue.variants v on v.id = lv.variant_id join catalogue.items i on i.id = v.item_id
        where lv.location_id = $1 order by i.name, v.name`, [id])).rows;
    const { nodePath: _p, ...rest } = location;
    return { ...rest, levels, as, canManage: as === 'partner' ? (await this.partnerRoles(this.db.pool, location.partnerId, actor.personId)).some((r) => PARTNER_STOCK_ROLES.includes(r)) : this.access.can(actor, 'inventory:manage', { path: location.nodePath }) };
  }

  async createLocation(actor: Actor, meta: RequestMeta, input: LocationInput) {
    return this.db.tx(async (client) => {
      const place = (await client.query(`select path, level from geography.nodes where id = $1`, [input.nodeId])).rows[0];
      if (!place) throw notFound('Place');
      if (input.partnerId) {
        const partner = (await client.query(`select status from partners.partners where id = $1`, [input.partnerId])).rows[0];
        if (!partner) throw notFound('Partner');
        if (partner.status === 'closed') throw conflict('The partner is closed.');
      }
      await this.authorise(client, actor, { partnerId: input.partnerId ?? null, nodePath: place.path }, 'inventory:manage');
      if (!input.partnerId && input.kind === 'partner_store') throw badRequest('A partner store belongs to a partner: choose the partner.');
      await this.checkPlaces(client, input.servesNodeIds ?? []);
      const id = uuidv7();
      await client.query(
        `insert into inventory.locations (id, code, name, kind, partner_id, node_id, serves_node_ids, address, pincode, priority, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
        [id, input.code, input.name, input.kind, input.partnerId ?? null, input.nodeId, input.servesNodeIds ?? [], input.address ?? null, input.pincode ?? null, input.priority ?? 100, actor.personId],
      );
      await this.audit.write(client, actor, meta, { action: 'inventory.location.created', subjectType: 'inventory.location', subjectId: id, scopeNodeId: input.nodeId, detail: { code: input.code, kind: input.kind, partnerId: input.partnerId ?? null } });
      return { id };
    });
  }

  private async checkPlaces(db: Db, ids: string[]) {
    if (!ids.length) return;
    const found = (await db.query(`select count(*)::int as n from geography.nodes where id = any($1::uuid[])`, [ids])).rows[0].n;
    if (found !== ids.length) throw badRequest('A place it serves was not found.');
  }

  async updateLocation(actor: Actor, meta: RequestMeta, id: string, change: LocationChange) {
    return this.db.tx(async (client) => {
      const location = await this.loadLocation(client, id, true);
      await this.authorise(client, actor, location, 'inventory:manage');
      if (location.version !== change.version) throw stale();
      if (change.servesNodeIds) await this.checkPlaces(client, change.servesNodeIds);
      if (change.status === 'closed') {
        const held = (await client.query(`select coalesce(sum(on_hand), 0)::int as n from inventory.levels where location_id = $1`, [id])).rows[0].n;
        if (held > 0) throw conflict(`${held} units are still recorded here: move or write them off before closing the location.`);
      }
      await client.query(
        `update inventory.locations set name = coalesce($2, name), kind = coalesce($3, kind), serves_node_ids = coalesce($4, serves_node_ids),
                address = case when $5::boolean then $6 else address end, pincode = case when $7::boolean then $8 else pincode end, priority = coalesce($9, priority),
                status = coalesce($10, status), version = version + 1, updated_at = now(), updated_by = $11 where id = $1`,
        [id, change.name ?? null, change.kind ?? null, change.servesNodeIds ?? null, change.address !== undefined, change.address ?? null, change.pincode !== undefined, change.pincode ?? null,
          change.priority ?? null, change.status ?? null, actor.personId],
      );
      await this.audit.write(client, actor, meta, { action: 'inventory.location.changed', subjectType: 'inventory.location', subjectId: id, scopeNodeId: location.nodeId, detail: { ...change } });
      return { id, version: change.version + 1 };
    });
  }

  // ── stock in and out by hand ─────────────────────────────────────────────────────────────────────────────────
  private async productVariant(db: Db, variantId: string) {
    const row = (await db.query(`select v.id, v.status, i.kind, i.name from catalogue.variants v join catalogue.items i on i.id = v.item_id where v.id = $1`, [variantId])).rows[0];
    if (!row) throw notFound('Variant');
    if (row.kind !== 'product') throw badRequest('Only products hold stock; services are booked.');
    return row;
  }

  async receive(actor: Actor, meta: RequestMeta, locationId: string, input: { variantId: string; units: number; reason?: string | null; reorderLevel?: number | null }) {
    return this.db.tx(async (client) => {
      const location = await this.loadLocation(client, locationId);
      await this.authorise(client, actor, location, 'inventory:manage');
      if (location.status === 'closed') throw conflict('The location is closed.');
      const variant = await this.productVariant(client, input.variantId);
      if (variant.status !== 'active') throw conflict('The variant is retired.');
      const after = await this.move(client, actor, { locationId, variantId: input.variantId, kind: 'receive', onHand: input.units, reserved: 0, reason: input.reason ?? null, refType: null, refId: null });
      if (input.reorderLevel !== undefined) await client.query(`update inventory.levels set reorder_level = $3 where location_id = $1 and variant_id = $2`, [locationId, input.variantId, input.reorderLevel]);
      await this.audit.write(client, actor, meta, { action: 'inventory.stock.received', subjectType: 'inventory.location', subjectId: locationId, scopeNodeId: location.nodeId, detail: { variantId: input.variantId, units: input.units, reason: input.reason ?? null } });
      return after;
    });
  }

  /** A correction (+ or −) or a write-off (−). Going down by more than the setting waits for a second person. */
  async adjust(actor: Actor, meta: RequestMeta, locationId: string, input: { variantId: string; delta: number; kind: 'adjust' | 'write_off'; reason: string }) {
    return this.db.tx(async (client) => {
      const location = await this.loadLocation(client, locationId);
      await this.authorise(client, actor, location, 'inventory:manage');
      await this.productVariant(client, input.variantId);
      if (input.delta === 0) throw badRequest('The change must not be zero.');
      if (input.kind === 'write_off' && input.delta > 0) throw badRequest('A write-off takes stock away: give a negative number.');
      const limit = await this.settings.value<number>('inventory.write_off_approval_units', null, client);
      if (input.delta < 0 && -input.delta > limit) {
        const variant = (await client.query(`select v.name, i.name as item from catalogue.variants v join catalogue.items i on i.id = v.item_id where v.id = $1`, [input.variantId])).rows[0];
        return this.approvals.create(client, actor, meta, {
          kind: 'inventory.adjust', summary: `${input.kind === 'write_off' ? 'Write off' : 'Correct down'} ${-input.delta} × ${variant.item} (${variant.name}) at ${location.name}: ${input.reason}`,
          payload: { locationId, ...input }, scopeNodeId: location.nodeId, requiredPermission: 'inventory:manage',
        });
      }
      return this.writeAdjustment(client, actor, meta, { locationId, ...input }, null);
    });
  }

  private async writeAdjustment(client: PoolClient, actor: Actor, meta: RequestMeta, p: { locationId: string; variantId: string; delta: number; kind: 'adjust' | 'write_off'; reason: string }, approvalId: string | null) {
    const location = await this.loadLocation(client, p.locationId);
    const after = await this.move(client, actor, { locationId: p.locationId, variantId: p.variantId, kind: p.kind, onHand: p.delta, reserved: 0, reason: p.reason, refType: approvalId ? 'approval' : null, refId: approvalId, approvalId });
    await this.audit.write(client, actor, meta, { action: `inventory.stock.${p.kind === 'write_off' ? 'written_off' : 'adjusted'}`, subjectType: 'inventory.location', subjectId: p.locationId, scopeNodeId: location.nodeId, detail: { variantId: p.variantId, delta: p.delta, reason: p.reason, approvalId } });
    return after;
  }

  async movements(actor: Actor, filter: { locationId: string; variantId?: string; before?: Date; limit: number }) {
    const location = await this.loadLocation(this.db.pool, filter.locationId);
    await this.authorise(this.db.pool, actor, location, 'inventory:read');
    const params: unknown[] = [filter.locationId];
    let extra = '';
    if (filter.variantId) { params.push(filter.variantId); extra += ` and m.variant_id = $${params.length}`; }
    if (filter.before) { params.push(filter.before); extra += ` and m.at < $${params.length}`; }
    params.push(filter.limit);
    const rows = (await this.db.pool.query(
      `select m.id, m.at, m.kind, m.variant_id as "variantId", v.name as "variantName", i.name as "itemName", m.on_hand_delta as "onHandDelta", m.reserved_delta as "reservedDelta",
              m.on_hand_after as "onHandAfter", m.reserved_after as "reservedAfter", m.reason, m.ref_type as "refType", m.ref_id as "refId", pe.name as "actorName"
         from inventory.movements m join catalogue.variants v on v.id = m.variant_id join catalogue.items i on i.id = v.item_id left join identity.persons pe on pe.id = m.actor_id
        where m.location_id = $1 ${extra} order by m.at desc, m.id desc limit $${params.length}`, params)).rows;
    return { data: rows, nextBefore: rows.length === filter.limit ? rows[rows.length - 1].at : null };
  }

  /**
   * The one writer of stock: locks (or creates) the level row, applies the change, and writes the movement. The
   * database refuses negative stock, negative reservations and reserving more than is on hand.
   */
  async move(client: PoolClient, actor: AnyActor | null, m: { locationId: string; variantId: string; kind: MovementKind; onHand: number; reserved: number; reason: string | null; refType: string | null; refId: string | null; approvalId?: string | null }) {
    await client.query(`insert into inventory.levels (location_id, variant_id) values ($1, $2) on conflict do nothing`, [m.locationId, m.variantId]);
    const level = (await client.query(`select on_hand, reserved from inventory.levels where location_id = $1 and variant_id = $2 for update`, [m.locationId, m.variantId])).rows[0];
    const onHand = level.on_hand + m.onHand;
    const reserved = level.reserved + m.reserved;
    if (onHand < 0) throw conflict(`Only ${level.on_hand} units are on hand here.`, 'insufficient_stock');
    if (reserved < 0 || reserved > onHand) throw conflict(`Only ${level.on_hand - level.reserved} units are free here (${level.reserved} held for orders).`, 'insufficient_stock');
    await client.query(`update inventory.levels set on_hand = $3, reserved = $4, updated_at = now() where location_id = $1 and variant_id = $2`, [m.locationId, m.variantId, onHand, reserved]);
    await client.query(
      `insert into inventory.movements (id, location_id, variant_id, kind, on_hand_delta, reserved_delta, on_hand_after, reserved_after, reason, ref_type, ref_id, actor_id, approval_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [uuidv7(), m.locationId, m.variantId, m.kind, m.onHand, m.reserved, onHand, reserved, m.reason, m.refType, m.refId, actor && 'personId' in actor ? actor.personId : null, m.approvalId ?? null],
    );
    return { locationId: m.locationId, variantId: m.variantId, onHand, reserved, available: onHand - reserved };
  }

  // ── what may be sold, and holding it ────────────────────────────────────────────────────────────────────────
  /** Active locations of the seller (null: GETITALL) that serve the place, nearest (deepest) first, then priority. */
  private async servingLocations(db: Db, sellerId: string | null, nodeId: string) {
    return (await db.query(
      `select l.id, l.name, l.priority, coalesce(array_position(t.path, l.node_id), 0) as depth
         from inventory.locations l, (select path from geography.nodes where id = $2) t
        where l.status = 'active' and l.partner_id is not distinct from $1::uuid and (l.node_id = any(t.path) or l.serves_node_ids && t.path)
        order by depth desc, l.priority, l.created_at`, [sellerId, nodeId])).rows as Array<{ id: string; name: string; priority: number; depth: number }>;
  }

  async stockAt(db: Db, sellerId: string | null, nodeId: string, variantId: string): Promise<StockAnswer> {
    const locations = await this.servingLocations(db, sellerId, nodeId);
    const untrackedSells = await this.settings.value<boolean>('inventory.untracked_sells', nodeId, db);
    if (!locations.length) return { tracked: false, units: 0, untrackedSells };
    const rows = (await db.query(`select on_hand, reserved from inventory.levels where variant_id = $1 and location_id = any($2::uuid[])`, [variantId, locations.map((l) => l.id)])).rows;
    if (!rows.length) return { tracked: false, units: 0, untrackedSells };
    return { tracked: true, units: rows.reduce((sum, r) => sum + r.on_hand - r.reserved, 0), untrackedSells };
  }

  /** Why the stock answer refuses `units`, or null when they may be sold. */
  static stockProblem(stock: StockAnswer, units: number): string | null {
    if (!stock.tracked) return stock.untrackedSells ? null : 'This seller has no stock of it here (setting inventory.untracked_sells is off).';
    if (stock.units <= 0) return 'Out of stock with this seller here.';
    if (stock.units < units) return `Only ${stock.units} units are in stock with this seller here.`;
    return null;
  }

  /**
   * Holds `units` for a reference, from the nearest locations first (several when one is not enough). Untracked
   * stock (no record) holds nothing when the setting allows it. Throws 409 insufficient_stock otherwise.
   */
  async reserve(client: PoolClient, actor: AnyActor | null, r: { sellerId: string | null; nodeId: string; variantId: string; units: number; refType: string; refId: string; expiresAt: Date | null }) {
    const locations = await this.servingLocations(client, r.sellerId, r.nodeId);
    const levels = locations.length
      ? (await client.query(`select location_id, on_hand, reserved from inventory.levels where variant_id = $1 and location_id = any($2::uuid[]) for update`, [r.variantId, locations.map((l) => l.id)])).rows
      : [];
    if (!levels.length) {
      if (await this.settings.value<boolean>('inventory.untracked_sells', r.nodeId, client)) return [];
      throw conflict('This seller has no stock of it here.', 'insufficient_stock');
    }
    const free = new Map(levels.map((l) => [l.location_id as string, (l.on_hand - l.reserved) as number]));
    const total = [...free.values()].reduce((a, b) => a + b, 0);
    if (total < r.units) throw conflict(`Only ${Math.max(0, total)} units are in stock with this seller here.`, 'insufficient_stock');
    const held: Array<{ reservationId: string; locationId: string; units: number }> = [];
    let left = r.units;
    for (const location of locations) {
      const take = Math.min(left, free.get(location.id) ?? 0);
      if (take <= 0) continue;
      const id = uuidv7();
      await this.move(client, actor, { locationId: location.id, variantId: r.variantId, kind: 'reserve', onHand: 0, reserved: take, reason: null, refType: r.refType, refId: r.refId });
      await client.query(`insert into inventory.reservations (id, location_id, variant_id, units, ref_type, ref_id, expires_at) values ($1, $2, $3, $4, $5, $6, $7)`,
        [id, location.id, r.variantId, take, r.refType, r.refId, r.expiresAt]);
      held.push({ reservationId: id, locationId: location.id, units: take });
      left -= take;
      if (left === 0) break;
    }
    return held;
  }

  /** Releases every held reservation of a reference (payment failed or expired, order cancelled). */
  async releaseRef(client: PoolClient, actor: AnyActor | null, refType: string, refId: string, reason: string) {
    const rows = (await client.query(`select id, location_id, variant_id, units from inventory.reservations where ref_type = $1 and ref_id = $2 and status = 'held' for update`, [refType, refId])).rows;
    for (const row of rows) {
      await this.move(client, actor, { locationId: row.location_id, variantId: row.variant_id, kind: 'release', onHand: 0, reserved: -row.units, reason, refType, refId });
      await client.query(`update inventory.reservations set status = 'released', closed_at = now() where id = $1`, [row.id]);
    }
    return rows.length;
  }

  /** Keeps a reference's reservations until dispatch (payment received): clears the expiry. */
  async keep(client: PoolClient, refType: string, refId: string) {
    await client.query(`update inventory.reservations set expires_at = null where ref_type = $1 and ref_id = $2 and status = 'held'`, [refType, refId]);
  }

  /** Moves reservations to another reference (a checkout's holds become each order's). */
  async transfer(client: PoolClient, from: { refType: string; refId: string }, to: { refType: string; refId: string }, variantId: string) {
    await client.query(`update inventory.reservations set ref_type = $3, ref_id = $4 where ref_type = $1 and ref_id = $2 and variant_id = $5 and status = 'held'`, [from.refType, from.refId, to.refType, to.refId, variantId]);
  }

  /** Ships held stock: on hand and reserved both go down. Returns the locations used. */
  async dispatchRef(client: PoolClient, actor: AnyActor | null, refType: string, refId: string, variantId?: string) {
    const params: unknown[] = [refType, refId];
    if (variantId) params.push(variantId);
    const rows = (await client.query(`select id, location_id, variant_id, units from inventory.reservations where ref_type = $1 and ref_id = $2 and status = 'held' ${variantId ? 'and variant_id = $3' : ''} for update`, params)).rows;
    for (const row of rows) {
      await this.move(client, actor, { locationId: row.location_id, variantId: row.variant_id, kind: 'dispatch', onHand: -row.units, reserved: -row.units, reason: null, refType, refId });
      await client.query(`update inventory.reservations set status = 'dispatched', closed_at = now() where id = $1`, [row.id]);
    }
    return rows.map((r) => ({ locationId: r.location_id as string, variantId: r.variant_id as string, units: r.units as number }));
  }

  /** Puts returned units back on hand at a location (a sellable return). */
  async restock(client: PoolClient, actor: AnyActor | null, r: { locationId: string; variantId: string; units: number; refType: string; refId: string; reason: string }) {
    return this.move(client, actor, { locationId: r.locationId, variantId: r.variantId, kind: 'return', onHand: r.units, reserved: 0, reason: r.reason, refType: r.refType, refId: r.refId });
  }

  /** Releases reservations whose time ran out (unpaid checkouts). Run by the worker and before each checkout. */
  async releaseExpired(limit = 500): Promise<number> {
    return this.db.tx(async (client) => {
      const rows = (await client.query(`select distinct ref_type, ref_id from inventory.reservations where status = 'held' and expires_at < now() limit $1`, [limit])).rows;
      let released = 0;
      for (const row of rows) released += await this.releaseRef(client, { system: 'reservation-expiry' }, row.ref_type, row.ref_id, 'Time to pay ran out');
      return released;
    });
  }
}
