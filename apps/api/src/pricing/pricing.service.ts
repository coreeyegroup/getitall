/**
 * Pricing module: price lists by buyer and place, their lines with volume breaks, rules that generate lines, the
 * history of every price, quotes, and the one resolver that answers "which price, and why".
 *
 * Why it exists: retail, business and institutional buyers see different prices for the same catalogue record, and
 *   every price must be explainable (Phase 2 specification, "Pricing"). One fixed rule picks exactly one price.
 * Purpose: manage lists (target everyone, a buyer type, a buyer group or one account; a place; GST included or not;
 *   validity dates for scheduled changes) and lines; refuse prices above MRP; send large changes to live prices
 *   and large quote discounts to a second person (settings); apply rules (business = retail − 8%, rounded) without
 *   touching lines set by hand; record history; build and send quotes; resolve a price with every step explained.
 * Must never: use floating-point money, sell above MRP, apply a change a checker did not see, or let a caller change
 *   prices outside their places.
 * Dependencies: core (db, access, errors), audit, approvals, settings, catalogue (availability, assortments), accounts (buyer
 *   context), partners (offers that may sell here), ./rules. Consumers: pricing.controller, later checkout and booking.
 */
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import type { PoolClient } from 'pg';
import type { Actor, RequestMeta } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService, type Db } from '../core/db.service';
import { badRequest, conflict, forbidden, notFound, stale } from '../core/errors';
import { AuditService } from '../audit/audit.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { SettingsService } from '../settings/settings.service';
import { CatalogueService } from '../catalogue/catalogue.service';
import { AccountsService } from '../accounts/accounts.service';
import { PartnersService } from '../partners/partners.service';
import { AssortmentsService } from '../catalogue/assortments.service';
import { chooseSeller, type OfferRanking } from '../partners/rules';
import { applyAdjustment, breakProblems, inr, quantityProblem, rank, unitPrice, withAndWithoutGst, type Break, type BuyerType, type TargetType } from './rules';

export interface ListInput {
  code: string; name: string; targetType: TargetType; targetBuyerType?: BuyerType | null; targetGroupId?: string | null; targetOrganisationId?: string | null;
  nodeId: string | null; includesGst: boolean; validFrom?: Date | null; validTo?: Date | null; note?: string | null; sellerId?: string | null;
}
export interface ListChange { version: number; name?: string; includesGst?: boolean; validFrom?: Date | null; validTo?: Date | null; note?: string | null; status?: 'active' | 'retired' }
export interface LineInput { variantId: string; packId?: string | null; pricePaise: number; strikePaise?: number | null; breaks?: Break[]; minQty?: number; maxQty?: number | null; stepQty?: number }
export interface QuoteLineInput { option: 'single' | 'good' | 'better' | 'best'; variantId?: string | null; packId?: string | null; description: string; quantity: number; pricePaise?: number | null; gstRateBp?: number | null }
export interface ResolveInput { variantId: string; packId?: string | null; nodeId: string; quantity: number; at?: Date; buyerType?: BuyerType | null; organisationId?: string | null; personId?: string | null }

const LIST = `l.id, l.code, l.name, l.target_type as "targetType", l.target_buyer_type as "targetBuyerType", l.target_group_id as "targetGroupId", g.name as "targetGroupName",
  l.target_organisation_id as "targetOrganisationId", o.legal_name as "targetOrganisationName", l.node_id as "nodeId", n.name as "nodeName", n.level as "nodeLevel",
  l.seller_id as "sellerId", sp.number as "sellerNumber", coalesce(sp.trade_name, sp.legal_name) as "sellerName", l.includes_gst as "includesGst", l.valid_from as "validFrom", l.valid_to as "validTo", l.status, l.note, l.version,
  l.created_at as "createdAt", l.updated_at as "updatedAt"`;
const LIST_FROM = `pricing.price_lists l left join accounts.buyer_groups g on g.id = l.target_group_id left join accounts.organisations o on o.id = l.target_organisation_id
  left join geography.nodes n on n.id = l.node_id left join partners.partners sp on sp.id = l.seller_id`;
const LINE = `pl.id, pl.list_id as "listId", pl.variant_id as "variantId", v.code as "variantCode", v.name as "variantName", i.id as "itemId", i.name as "itemName", i.kind as "itemKind",
  pl.pack_id as "packId", pk.name as "packName", pk.units as "packUnits", v.mrp_paise as "mrpPaise", pl.price_paise as "pricePaise", pl.strike_paise as "strikePaise", pl.breaks,
  pl.min_qty as "minQty", pl.max_qty as "maxQty", pl.step_qty as "stepQty", pl.source, pl.rule_id as "ruleId", pl.status, pl.approval_id as "approvalId", pl.version, pl.updated_at as "updatedAt"`;
const LINE_FROM = `pricing.price_lines pl join catalogue.variants v on v.id = pl.variant_id join catalogue.items i on i.id = v.item_id left join catalogue.packs pk on pk.id = pl.pack_id`;
const QUOTE = `q.id, q.number, q.organisation_id as "organisationId", o.legal_name as "organisationName", q.person_id as "personId", p.name as "personName", q.node_id as "nodeId",
  n.name as "nodeName", q.title, q.status, q.valid_until::text as "validUntil", q.terms, q.accepted_option as "acceptedOption", q.accepted_at as "acceptedAt",
  q.approval_id as "approvalId", q.max_discount_bp as "maxDiscountBp", q.version, q.created_at as "createdAt", q.updated_at as "updatedAt"`;
const QUOTE_FROM = `pricing.quotes q left join accounts.organisations o on o.id = q.organisation_id left join identity.persons p on p.id = q.person_id left join geography.nodes n on n.id = q.node_id`;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

interface VariantFacts { variantId: string; itemId: string; itemName: string; variantName: string; itemStatus: string; kind: string; mrpPaise: number | null; gstRateBp: number; packUnits: number | null; retired: string | null }

@Injectable()
export class PricingService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly settings: SettingsService,
    private readonly catalogue: CatalogueService,
    private readonly accounts: AccountsService,
    private readonly partners: PartnersService,
    private readonly assortments: AssortmentsService,
  ) {}

  onModuleInit(): void {
    this.approvals.register('pricing.line.change', async (client, request, checker, meta) => {
      const p = request.payload as { listId: string; lineId: string; line: Required<LineInput> };
      const line = (await client.query(`select approval_id, status from pricing.price_lines where id = $1 for update`, [p.lineId])).rows[0];
      if (!line || line.approval_id !== request.id || line.status !== 'active') throw conflict('This price line changed after the request was made.');
      const list = (await client.query(`select includes_gst, status from pricing.price_lists where id = $1`, [p.listId])).rows[0];
      if (!list || list.status === 'retired') throw conflict('The price list was retired after the request was made.');
      // The MRP may have changed since the request: check again before applying.
      await this.writeLine(client, checker, meta, p.listId, await this.checkLine(client, list.includes_gst, p.line), { approvalId: request.id, source: 'manual' });
      return { lineId: p.lineId };
    });
    this.approvals.register('pricing.rule.apply', async (client, request, checker, meta) => {
      const p = request.payload as { ruleId: string; lines: Array<Required<LineInput>>; targetListId: string };
      await this.writeGenerated(client, checker, meta, p.ruleId, p.targetListId, p.lines, request.id);
      return { ruleId: p.ruleId, lines: p.lines.length };
    });
    this.approvals.register('pricing.quote.send', async (client, request, checker, meta) => {
      const p = request.payload as { quoteId: string };
      const quote = (await client.query(`select status, approval_id from pricing.quotes where id = $1 for update`, [p.quoteId])).rows[0];
      if (!quote || quote.status !== 'pending_approval' || quote.approval_id !== request.id) throw conflict('This quote changed after it was submitted.');
      await client.query(`update pricing.quotes set status = 'sent', version = version + 1, updated_at = now(), updated_by = $2 where id = $1`, [p.quoteId, checker.personId]);
      await this.audit.write(client, checker, meta, { action: 'pricing.quote.sent', subjectType: 'pricing.quote', subjectId: p.quoteId, scopeNodeId: request.scopeNodeId, detail: { approvalId: request.id } });
      return { quoteId: p.quoteId, status: 'sent' };
    });
  }

  // Price lists are read across places (a city team compares with other cities); changes stay scoped.
  /** Whether an approval request is still waiting (a rejected or cancelled one no longer blocks a retry). */
  private async pending(db: Db, approvalId: string): Promise<boolean> {
    return ((await db.query(`select 1 from approvals.requests where id = $1 and status = 'pending'`, [approvalId])).rowCount ?? 0) > 0;
  }

  private requireRead(actor: Actor) { if (!this.access.holdsAnywhere(actor, 'pricing:read')) throw forbidden(); }

  // ── price lists ───────────────────────────────────────────────────────────────────────────────────────────────
  async listLists(actor: Actor, filter: { status?: string; targetType?: string; q?: string; sellerId?: string }) {
    this.requireRead(actor);
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => { params.push(value); where.push(sql.replaceAll('?', `$${params.length}`)); };
    if (filter.status) add('l.status = ?', filter.status);
    if (filter.targetType) add('l.target_type = ?', filter.targetType);
    if (filter.q) add('(l.name ilike ? or l.code ilike ?)', `%${filter.q.replace(/[%_]/g, '')}%`);
    if (filter.sellerId) add('l.seller_id = ?', filter.sellerId);
    const { rows } = await this.db.pool.query(
      `select ${LIST}, (select count(*)::int from pricing.price_lines pl where pl.list_id = l.id and pl.status = 'active') as "lineCount"
         from ${LIST_FROM} ${where.length ? 'where ' + where.join(' and ') : ''} order by l.status, l.name limit 500`, params);
    return { data: rows };
  }

  async getList(actor: Actor, id: string, db: Db = this.db.pool) {
    this.requireRead(actor);
    const list = (await db.query(`select ${LIST} from ${LIST_FROM} where l.id = $1`, [id])).rows[0];
    if (!list) throw notFound('Price list');
    const lines = (await db.query(`select ${LINE} from ${LINE_FROM} where pl.list_id = $1 and pl.status = 'active' order by i.name, v.name, pk.units nulls first`, [id])).rows
      .map((l) => ({ ...l, pricePaise: Number(l.pricePaise), strikePaise: num(l.strikePaise), mrpPaise: num(l.mrpPaise) }));
    const rules = (await db.query(
      `select r.id, r.name, r.source_list_id as "sourceListId", s.name as "sourceListName", r.target_list_id as "targetListId", t.name as "targetListName",
              r.adjustment_bp as "adjustmentBp", r.rounding, r.status, r.last_applied_at as "lastAppliedAt", r.version
         from pricing.price_rules r join pricing.price_lists s on s.id = r.source_list_id join pricing.price_lists t on t.id = r.target_list_id
        where (r.source_list_id = $1 or r.target_list_id = $1) order by r.status, r.name`, [id])).rows;
    return { ...list, lines, rules };
  }

  async createList(actor: Actor, meta: RequestMeta, input: ListInput) {
    return this.db.tx(async (client) => {
      await this.access.require(actor, 'pricing:manage', input.nodeId, client);
      if (input.targetGroupId && !(await client.query(`select 1 from accounts.buyer_groups where id = $1 and status = 'active'`, [input.targetGroupId])).rowCount) throw badRequest('No such active buyer group.');
      if (input.targetOrganisationId && !(await client.query(`select 1 from accounts.organisations where id = $1 and status <> 'closed'`, [input.targetOrganisationId])).rowCount) throw badRequest('No such open account.');
      if (input.sellerId && !(await client.query(`select 1 from partners.partners where id = $1 and status <> 'closed'`, [input.sellerId])).rowCount) throw badRequest('No such open partner.');
      const id = uuidv7();
      await client.query(
        `insert into pricing.price_lists (id, code, name, target_type, target_buyer_type, target_group_id, target_organisation_id, node_id, includes_gst, valid_from, valid_to, note, created_by, updated_by, seller_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13, $14)`,
        [id, input.code, input.name, input.targetType, input.targetBuyerType ?? null, input.targetGroupId ?? null, input.targetOrganisationId ?? null, input.nodeId,
          input.includesGst, input.validFrom ?? null, input.validTo ?? null, input.note ?? null, actor.personId, input.sellerId ?? null],
      ).catch((error: { code?: string }) => { throw error.code === '23505' ? conflict(`A price list with code ${input.code} exists.`) : error; });
      await this.audit.write(client, actor, meta, { action: 'pricing.list.created', subjectType: 'pricing.list', subjectId: id, scopeNodeId: input.nodeId, detail: { ...input } });
      return this.getList(actor, id, client);
    });
  }

  async updateList(actor: Actor, meta: RequestMeta, id: string, change: ListChange) {
    return this.db.tx(async (client) => {
      const list = (await client.query(`select node_id, status, version, name, valid_from, valid_to, includes_gst from pricing.price_lists where id = $1 for update`, [id])).rows[0];
      if (!list) throw notFound('Price list');
      await this.access.require(actor, 'pricing:manage', list.node_id, client);
      if (list.version !== change.version) throw stale();
      if (list.status === 'retired') throw badRequest('A retired price list cannot change; copy it into a new one.');
      if (change.status === 'active' && list.status !== 'draft') throw badRequest('Only a draft list can be made active.');
      if (change.includesGst !== undefined && change.includesGst !== list.includes_gst) {
        const lines = (await client.query(`select 1 from pricing.price_lines where list_id = $1 and status = 'active' limit 1`, [id])).rowCount ?? 0;
        if (lines) throw badRequest('This list already has prices. Make a new list to state prices the other way (with or without GST), so no price changes unseen.');
      }
      const from = change.validFrom !== undefined ? change.validFrom : list.valid_from;
      const to = change.validTo !== undefined ? change.validTo : list.valid_to;
      if (from && to && to <= from) throw badRequest('The list must end after it starts.');
      await client.query(
        `update pricing.price_lists set name = coalesce($2, name), includes_gst = coalesce($3, includes_gst), valid_from = $4, valid_to = $5,
                note = case when $6::boolean then $7 else note end, status = coalesce($8, status), version = version + 1, updated_at = now(), updated_by = $9 where id = $1`,
        [id, change.name ?? null, change.includesGst ?? null, from, to, change.note !== undefined, change.note ?? null, change.status ?? null, actor.personId],
      );
      await this.audit.write(client, actor, meta, { action: 'pricing.list.changed', subjectType: 'pricing.list', subjectId: id, scopeNodeId: list.node_id, detail: { name: list.name, ...change } });
      return this.getList(actor, id, client);
    });
  }

  // ── lines ─────────────────────────────────────────────────────────────────────────────────────────────────────
  /** GST rate (item, else nearest category), MRP and pack size for a variant. */
  private async variantFacts(db: Db, variantId: string, packId?: string | null): Promise<VariantFacts> {
    const row = (await db.query(
      `select v.id, v.name as "variantName", v.mrp_paise as "mrpPaise", v.status as "variantStatus", i.id as "itemId", i.name as "itemName", i.status as "itemStatus", i.kind,
              (i.content->>'gstRateBp')::int as "itemGst", c.path
         from catalogue.variants v join catalogue.items i on i.id = v.item_id join catalogue.categories c on c.id = i.category_id where v.id = $1`, [variantId])).rows[0];
    if (!row) throw notFound('Variant');
    const chain = (await db.query(`select gst_rate_bp from catalogue.categories where id = any($1::uuid[]) and gst_rate_bp is not null order by array_length(path, 1) desc limit 1`, [row.path])).rows[0];
    let packUnits: number | null = null;
    let retired: string | null = row.variantStatus === 'active' ? null : `${row.kind === 'service' ? 'This option' : 'This variant'} was removed from the listing.`;
    if (packId) {
      const pack = (await db.query(`select units, variant_id, status from catalogue.packs where id = $1`, [packId])).rows[0];
      if (!pack || pack.variant_id !== variantId) throw badRequest('That pack does not belong to the variant.');
      packUnits = pack.units;
      if (pack.status !== 'active') retired ??= 'This pack was removed from the listing.';
    }
    return {
      variantId, itemId: row.itemId, itemName: row.itemName, variantName: row.variantName, itemStatus: row.itemStatus, kind: row.kind,
      mrpPaise: num(row.mrpPaise), gstRateBp: row.itemGst ?? chain?.gst_rate_bp ?? 0, packUnits, retired,
    };
  }

  /** Prices above MRP are refused: MRP is per item, inclusive of taxes, so compare the GST-inclusive price per item. */
  private mrpProblems(facts: VariantFacts, includesGst: boolean, prices: number[]): string[] {
    if (facts.mrpPaise === null) return [];
    const units = facts.packUnits ?? 1;
    return prices
      .filter((p) => withAndWithoutGst(p, includesGst, facts.gstRateBp).gross > facts.mrpPaise! * units)
      .map((p) => `${inr(p)} is above the MRP of ${inr((facts.mrpPaise! * units))}${units > 1 ? ` for ${units} units` : ''} once GST is included.`);
  }

  async setLine(actor: Actor, meta: RequestMeta, listId: string, input: LineInput) {
    return this.db.tx(async (client) => {
      const list = (await client.query(`select node_id, status, includes_gst, name from pricing.price_lists where id = $1 for update`, [listId])).rows[0];
      if (!list) throw notFound('Price list');
      await this.access.require(actor, 'pricing:manage', list.node_id, client);
      if (list.status === 'retired') throw badRequest('The price list is retired.');
      const line = await this.checkLine(client, list.includes_gst, input);
      const existing = (await client.query(
        `select id, price_paise, breaks, min_qty, approval_id from pricing.price_lines where list_id = $1 and variant_id = $2 and coalesce(pack_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce($3::uuid, '00000000-0000-0000-0000-000000000000'::uuid) and status = 'active' for update`,
        [listId, line.variantId, line.packId])).rows[0];
      if (existing?.approval_id && (await this.pending(client, existing.approval_id))) throw conflict('A change to this price is already waiting for a second person.', 'pending_approval');
      if (existing && list.status === 'active') {
        const maxBp = await this.settings.value<number>('pricing.max_change_bp', null, client);
        const old = Number(existing.price_paise);
        if (largestChangeBp({ pricePaise: old, breaks: existing.breaks as Break[], minQty: existing.min_qty }, line) > maxBp) {
          const facts = await this.variantFacts(client, line.variantId, line.packId);
          const request = await this.approvals.create(client, actor, meta, {
            kind: 'pricing.line.change', summary: `${facts.itemName} ${facts.variantName}: ${inr(old)} → ${inr(line.pricePaise)} in ${list.name}`,
            payload: { listId, lineId: existing.id, line, oldPricePaise: old }, scopeNodeId: list.node_id, requiredPermission: 'pricing:manage',
          });
          await client.query(`update pricing.price_lines set approval_id = $2 where id = $1`, [existing.id, request.approvalId]);
          return request;
        }
      }
      return this.writeLine(client, actor, meta, listId, line, { source: 'manual' });
    });
  }

  private async checkLine(db: Db, includesGst: boolean, input: LineInput): Promise<Required<LineInput>> {
    const line = { variantId: input.variantId, packId: input.packId ?? null, pricePaise: input.pricePaise, strikePaise: input.strikePaise ?? null, breaks: input.breaks ?? [], minQty: input.minQty ?? 1, maxQty: input.maxQty ?? null, stepQty: input.stepQty ?? 1 };
    const facts = await this.variantFacts(db, line.variantId, line.packId);
    if (facts.retired) throw badRequest(`${facts.retired} It cannot get a new price.`);
    const problems = [...breakProblems(line.pricePaise, line.breaks), ...this.mrpProblems(facts, includesGst, [line.pricePaise, ...line.breaks.map((b) => b.pricePaise)])];
    if (line.strikePaise !== null && line.strikePaise <= line.pricePaise) problems.push('The struck-through price must be above the price.');
    if (line.maxQty !== null && line.maxQty < line.minQty) problems.push('The largest quantity is below the smallest.');
    if (line.breaks.some((b) => b.minQty <= line.minQty)) problems.push('Volume breaks start above the smallest quantity.');
    if (problems.length) throw badRequest(problems.join(' '));
    return line;
  }

  private async writeLine(client: PoolClient, actor: Actor, meta: RequestMeta, listId: string, line: Required<LineInput>, how: { approvalId?: string; source: 'manual' | 'rule'; ruleId?: string }) {
    const existing = (await client.query(
      `select id from pricing.price_lines where list_id = $1 and variant_id = $2 and coalesce(pack_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce($3::uuid, '00000000-0000-0000-0000-000000000000'::uuid) and status = 'active' for update`,
      [listId, line.variantId, line.packId])).rows[0];
    const id = existing?.id ?? uuidv7();
    if (existing) {
      await client.query(
        `update pricing.price_lines set price_paise = $2, strike_paise = $3, breaks = $4, min_qty = $5, max_qty = $6, step_qty = $7, source = $8, rule_id = $9, approval_id = null,
                version = version + 1, updated_at = now(), updated_by = $10 where id = $1`,
        [id, line.pricePaise, line.strikePaise, JSON.stringify(line.breaks), line.minQty, line.maxQty, line.stepQty, how.source, how.ruleId ?? null, actor.personId]);
    } else {
      await client.query(
        `insert into pricing.price_lines (id, list_id, variant_id, pack_id, price_paise, strike_paise, breaks, min_qty, max_qty, step_qty, source, rule_id, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [id, listId, line.variantId, line.packId, line.pricePaise, line.strikePaise, JSON.stringify(line.breaks), line.minQty, line.maxQty, line.stepQty, how.source, how.ruleId ?? null, actor.personId]);
    }
    await client.query(
      `insert into pricing.price_history (id, line_id, list_id, variant_id, pack_id, price_paise, breaks, status, change, approval_id, changed_by) values ($1, $2, $3, $4, $5, $6, $7, 'active', $8, $9, $10)`,
      [uuidv7(), id, listId, line.variantId, line.packId, line.pricePaise, JSON.stringify(line.breaks), existing ? (how.source === 'rule' ? 'generated' : 'changed') : (how.source === 'rule' ? 'generated' : 'created'), how.approvalId ?? null, actor.personId]);
    await this.audit.write(client, actor, meta, { action: existing ? 'pricing.line.changed' : 'pricing.line.created', subjectType: 'pricing.list', subjectId: listId, detail: { lineId: id, ...line, source: how.source, approvalId: how.approvalId ?? null } });
    return { approvalRequired: false as const, id, ...line };
  }

  async retireLine(actor: Actor, meta: RequestMeta, lineId: string) {
    return this.db.tx(async (client) => {
      const line = (await client.query(`select pl.list_id, pl.variant_id, pl.pack_id, pl.status, l.node_id from pricing.price_lines pl join pricing.price_lists l on l.id = pl.list_id where pl.id = $1 for update of pl`, [lineId])).rows[0];
      if (!line) throw notFound('Price line');
      await this.access.require(actor, 'pricing:manage', line.node_id, client);
      if (line.status !== 'active') return { id: lineId, status: line.status };
      await client.query(`update pricing.price_lines set status = 'retired', approval_id = null, version = version + 1, updated_at = now(), updated_by = $2 where id = $1`, [lineId, actor.personId]);
      await client.query(`insert into pricing.price_history (id, line_id, list_id, variant_id, pack_id, status, change, changed_by) values ($1, $2, $3, $4, $5, 'retired', 'retired', $6)`,
        [uuidv7(), lineId, line.list_id, line.variant_id, line.pack_id, actor.personId]);
      await this.audit.write(client, actor, meta, { action: 'pricing.line.retired', subjectType: 'pricing.list', subjectId: line.list_id, scopeNodeId: line.node_id, detail: { lineId } });
      return { id: lineId, status: 'retired' };
    });
  }

  async history(actor: Actor, lineId: string) {
    this.requireRead(actor);
    const { rows } = await this.db.pool.query(
      `select h.id, h.price_paise as "pricePaise", h.breaks, h.status, h.change, h.approval_id as "approvalId", p.name as "changedBy", h.changed_at as "changedAt"
         from pricing.price_history h left join identity.persons p on p.id = h.changed_by where h.line_id = $1 order by h.changed_at desc, h.id desc`, [lineId]);
    return { data: rows.map((r) => ({ ...r, pricePaise: num(r.pricePaise) })) };
  }

  // ── rules ─────────────────────────────────────────────────────────────────────────────────────────────────────
  async createRule(actor: Actor, meta: RequestMeta, input: { name: string; sourceListId: string; targetListId: string; adjustmentBp: number; rounding: 'none' | 'rupee' | 'nine' }) {
    return this.db.tx(async (client) => {
      const lists = (await client.query(`select id, node_id, status, includes_gst from pricing.price_lists where id = any($1::uuid[])`, [[input.sourceListId, input.targetListId]])).rows;
      const target = lists.find((l) => l.id === input.targetListId);
      const source = lists.find((l) => l.id === input.sourceListId);
      if (!target || !source) throw notFound('Price list');
      if (input.sourceListId === input.targetListId) throw badRequest('A rule needs two different lists.');
      if (source.includes_gst !== target.includes_gst) throw badRequest('Both lists must state prices the same way (with GST or without).');
      await this.access.require(actor, 'pricing:manage', target.node_id, client);
      const id = uuidv7();
      await client.query(`insert into pricing.price_rules (id, name, source_list_id, target_list_id, adjustment_bp, rounding, created_by) values ($1, $2, $3, $4, $5, $6, $7)`,
        [id, input.name, input.sourceListId, input.targetListId, input.adjustmentBp, input.rounding, actor.personId]);
      await this.audit.write(client, actor, meta, { action: 'pricing.rule.created', subjectType: 'pricing.list', subjectId: input.targetListId, scopeNodeId: target.node_id, detail: { ruleId: id, ...input } });
      return { id, ...input, status: 'active', version: 1 };
    });
  }

  async retireRule(actor: Actor, meta: RequestMeta, ruleId: string) {
    return this.db.tx(async (client) => {
      const rule = (await client.query(`select r.target_list_id, l.node_id from pricing.price_rules r join pricing.price_lists l on l.id = r.target_list_id where r.id = $1 for update of r`, [ruleId])).rows[0];
      if (!rule) throw notFound('Price rule');
      await this.access.require(actor, 'pricing:manage', rule.node_id, client);
      await client.query(`update pricing.price_rules set status = 'retired', version = version + 1 where id = $1`, [ruleId]);
      await this.audit.write(client, actor, meta, { action: 'pricing.rule.retired', subjectType: 'pricing.list', subjectId: rule.target_list_id, scopeNodeId: rule.node_id, detail: { ruleId } });
      return { id: ruleId, status: 'retired' };
    });
  }

  /**
   * Generates the target list's lines from the source list. Lines set by hand in the target are kept (overrides);
   * generated prices above MRP are skipped and reported. Big changes to a live target wait for a second person.
   */
  async applyRule(actor: Actor, meta: RequestMeta, ruleId: string) {
    return this.db.tx(async (client) => {
      const rule = (await client.query(
        `select r.*, t.node_id as target_node, t.status as target_status, t.includes_gst, t.name as target_name from pricing.price_rules r join pricing.price_lists t on t.id = r.target_list_id where r.id = $1 for update of r`, [ruleId])).rows[0];
      if (!rule) throw notFound('Price rule');
      await this.access.require(actor, 'pricing:manage', rule.target_node, client);
      if (rule.status !== 'active') throw badRequest('The rule is retired.');
      if (rule.target_status === 'retired') throw badRequest('The target list is retired.');
      const source = (await client.query(`select * from pricing.price_lines where list_id = $1 and status = 'active'`, [rule.source_list_id])).rows;
      const target = (await client.query(`select * from pricing.price_lines where list_id = $1 and status = 'active'`, [rule.target_list_id])).rows;
      const key = (r: { variant_id: string; pack_id: string | null }) => `${r.variant_id}:${r.pack_id ?? ''}`;
      const targetByKey = new Map(target.map((t) => [key(t), t]));
      const lines: Array<Required<LineInput>> = [];
      const kept: string[] = [];
      const skipped: string[] = [];
      let bigChange = false;
      const maxBp = await this.settings.value<number>('pricing.max_change_bp', null, client);
      for (const s of source) {
        const existing = targetByKey.get(key(s));
        if (existing && existing.source === 'manual') { kept.push(existing.id); continue; }
        if (existing?.approval_id && (await this.pending(client, existing.approval_id))) { kept.push(existing.id); continue; }
        const adjust = (p: number) => applyAdjustment(p, rule.adjustment_bp, rule.rounding);
        const breaks = (s.breaks as Break[]).map((b) => ({ minQty: b.minQty, pricePaise: adjust(b.pricePaise) }));
        const line = { variantId: s.variant_id, packId: s.pack_id, pricePaise: adjust(Number(s.price_paise)), strikePaise: null, breaks, minQty: s.min_qty, maxQty: s.max_qty, stepQty: s.step_qty };
        const facts = await this.variantFacts(client, line.variantId, line.packId);
        const problems = [...breakProblems(line.pricePaise, breaks), ...this.mrpProblems(facts, rule.includes_gst, [line.pricePaise, ...breaks.map((b) => b.pricePaise)])];
        if (problems.length) { skipped.push(`${facts.itemName} ${facts.variantName}: ${problems.join(' ')}`); continue; }
        if (existing && rule.target_status === 'active' && largestChangeBp({ pricePaise: Number(existing.price_paise), breaks: existing.breaks as Break[], minQty: existing.min_qty }, line) > maxBp) bigChange = true;
        lines.push(line);
      }
      if (bigChange) {
        const request = await this.approvals.create(client, actor, meta, {
          kind: 'pricing.rule.apply', summary: `Apply "${rule.name}" to ${rule.target_name}: ${lines.length} prices, some beyond the change limit`,
          payload: { ruleId, targetListId: rule.target_list_id, lines }, scopeNodeId: rule.target_node, requiredPermission: 'pricing:manage',
        });
        return { ...request, generated: 0, kept: kept.length, skipped };
      }
      await this.writeGenerated(client, actor, meta, ruleId, rule.target_list_id, lines);
      return { approvalRequired: false as const, generated: lines.length, kept: kept.length, skipped };
    });
  }

  private async writeGenerated(client: PoolClient, actor: Actor, meta: RequestMeta, ruleId: string, targetListId: string, lines: Array<Required<LineInput>>, approvalId?: string) {
    for (const line of lines) {
      const existing = (await client.query(
        `select source from pricing.price_lines where list_id = $1 and variant_id = $2 and coalesce(pack_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce($3::uuid, '00000000-0000-0000-0000-000000000000'::uuid) and status = 'active'`,
        [targetListId, line.variantId, line.packId])).rows[0];
      if (existing?.source === 'manual') continue; // set by hand after the request was made: the override wins
      await this.writeLine(client, actor, meta, targetListId, line, { source: 'rule', ruleId, approvalId });
    }
    await client.query(`update pricing.price_rules set last_applied_at = now() where id = $1`, [ruleId]);
  }

  // ── which price, and why ──────────────────────────────────────────────────────────────────────────────────────
  async resolve(actor: Actor, input: ResolveInput) {
    this.requireRead(actor);
    return this.resolvePrice(this.db.pool, input);
  }

  async resolvePrice(db: Db, input: ResolveInput) {
    const at = input.at ?? new Date();
    const steps: string[] = [];
    const facts = await this.variantFacts(db, input.variantId, input.packId);
    const target = await this.access.target(input.nodeId, db);
    const buyer = await this.accounts.buyerContext(db, { organisationId: input.organisationId, personId: input.personId, buyerType: input.buyerType });
    const blocked: string[] = [];
    if (buyer.organisation) {
      steps.push(`Buyer: ${buyer.organisation.name} (${buyer.buyerType} account, ${buyer.organisation.status}).`);
      if (buyer.organisation.status !== 'active') blocked.push(`The account is ${buyer.organisation.status}, so it cannot buy yet.`);
    } else steps.push(`Buyer: a ${buyer.buyerType} buyer.`);
    if (buyer.groups.length) steps.push(`Buyer groups: ${buyer.groups.map((g) => g.name).join(', ')}.`);
    const open = await this.settings.value<boolean>(`buyers.${buyer.buyerType}_enabled`, input.nodeId, db);
    if (!open) blocked.push(`${buyer.buyerType[0].toUpperCase()}${buyer.buyerType.slice(1)} buyers are not switched on at this place (setting buyers.${buyer.buyerType}_enabled).`);
    const availability = await this.catalogue.availability(facts.itemId, input.nodeId, buyer.buyerType);
    if (!availability.available) blocked.push(...availability.reasons);
    const limited = await this.assortments.restriction(db, facts.itemId, { organisationId: buyer.organisation?.id ?? null, groupIds: buyer.groups.map((g) => g.id) });
    if (limited) blocked.push(limited);
    if (facts.retired) blocked.push(facts.retired);

    // 1. An accepted, still valid quote for this buyer.
    const owner = buyer.organisation ? { sql: 'q.organisation_id = $2', value: buyer.organisation.id } : input.personId ? { sql: 'q.person_id = $2 and q.organisation_id is null', value: input.personId } : null;
    if (owner) {
      const quote = (await db.query(
        `select q.id, q.number, ql.price_paise, ql.includes_gst, ql.gst_rate_bp from pricing.quotes q join pricing.quote_lines ql on ql.quote_id = q.id and ql.option = q.accepted_option
          where ${owner.sql} and q.status = 'accepted' and (q.valid_until is null or q.valid_until >= $3::date) and ql.variant_id = $1
            and coalesce(ql.pack_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce($4::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
          order by q.accepted_at desc limit 1`, [input.variantId, owner.value, at, input.packId ?? null])).rows[0];
      if (quote) {
        steps.push(`Accepted quote ${quote.number} sets the price (an accepted quote comes first).`);
        const unit = Number(quote.price_paise);
        return this.answer({ blocked, steps, facts, input, includesGst: quote.includes_gst, unit, source: { type: 'quote', id: quote.id, name: quote.number }, candidates: [], breakMinQty: null, strikePaise: null, quantityIssue: null, buyer, availability });
      }
    }

    // 2. Price lists that target this buyer, cover this place and are valid now, with a line for this variant: GETITALL's
    //    own lists, and the lists of partners whose offer may sell here.
    const offers = await this.partners.offersAt(db, facts.itemId, input.nodeId, at);
    // One offer per price list: when a partner has overlapping offers on the same list (everywhere covered and one
    // place), the most specific place wins, then the smaller minimum order, then the older offer.
    const offerByList = new Map<string, (typeof offers.eligible)[number]>();
    for (const o of offers.eligible) {
      if (!o.priceListId) continue;
      const kept = offerByList.get(o.priceListId);
      if (!kept || o.depth > kept.depth || (o.depth === kept.depth && o.minOrderQty < kept.minOrderQty)) offerByList.set(o.priceListId, o);
    }
    const offerSummary = { eligible: offers.eligible.map((o) => ({ partnerId: o.partnerId, partnerName: o.partnerName, priceListId: o.priceListId, minOrderQty: o.minOrderQty, leadTimeHours: o.leadTimeHours })), blocked: offers.blocked };
    for (const b of offers.blocked) steps.push(`Offer from ${b.partnerName} cannot sell here: ${b.reasons.join('; ')}.`);
    const rows = (await db.query(
      `select l.id as "listId", l.name as "listName", l.code, l.target_type as "targetType", l.node_id as "nodeId", n.name as "nodeName", coalesce(array_length(n.path, 1), 0) as "placeDepth",
              l.created_at as "createdAt", l.includes_gst as "includesGst", l.seller_id as "sellerId", pl.id as "lineId", pl.price_paise as "pricePaise", pl.strike_paise as "strikePaise", pl.breaks,
              pl.min_qty as "minQty", pl.max_qty as "maxQty", pl.step_qty as "stepQty", pl.pack_id as "packId"
         from pricing.price_lists l join pricing.price_lines pl on pl.list_id = l.id and pl.status = 'active' and pl.variant_id = $1
              and (pl.pack_id = $2 or (pl.pack_id is null and $2::uuid is null)) left join geography.nodes n on n.id = l.node_id
        where l.status = 'active' and (l.seller_id is null or l.id = any($8::uuid[])) and (l.valid_from is null or l.valid_from <= $3) and (l.valid_to is null or l.valid_to > $3)
          and (l.node_id is null or l.node_id = any($4::uuid[]))
          and (l.target_type = 'everyone' or (l.target_type = 'buyer_type' and l.target_buyer_type = $5)
               or (l.target_type = 'group' and l.target_group_id = any($6::uuid[])) or (l.target_type = 'organisation' and l.target_organisation_id = $7))`,
      [input.variantId, input.packId ?? null, at, target.path, buyer.buyerType, buyer.groups.map((g) => g.id), buyer.organisation?.id ?? null, [...offerByList.keys()]])).rows
      .filter((r) => r.sellerId === null || offerByList.get(r.listId)?.partnerId === r.sellerId);
    // Each seller's own price first (the usual list order), then which seller the buyer sees first (setting).
    const bySeller = new Map<string, typeof rows>();
    for (const r of rows) bySeller.set(r.sellerId ?? 'getitall', [...(bySeller.get(r.sellerId ?? 'getitall') ?? []), r]);
    const sellers = [...bySeller.values()].map((group) => {
      const ranked = rank(group.map((r) => ({ ...r, createdAt: new Date(r.createdAt) })));
      const best = ranked[0];
      const offer = best.sellerId ? offerByList.get(best.listId) ?? null : null;
      const unit = unitPrice(Number(best.pricePaise), best.breaks as Break[], input.quantity).pricePaise;
      return {
        sellerId: best.sellerId as string | null, sellerName: offer ? offer.partnerName : 'GETITALL', ranked, best, offer,
        grossPaise: withAndWithoutGst(unit, best.includesGst, facts.gstRateBp).gross, depth: offer ? offer.depth : best.placeDepth, since: offer ? offer.createdAt : best.createdAt,
      };
    });
    const ranking = await this.settings.value<OfferRanking>('catalogue.offer_ranking', input.nodeId, db);
    const { order, note } = chooseSeller(sellers, ranking);
    const describe = (r: (typeof sellers)[number]['ranked'][number], seller: string) => ({
      listId: r.listId, listName: r.listName, code: r.code, targetType: r.targetType, place: r.nodeName ?? 'Whole platform', pricePaise: Number(r.pricePaise), includesGst: r.includesGst, seller,
    });
    const candidates = order.flatMap((s, si) => s.ranked.map((r, i) => ({
      ...describe(r, s.sellerName), chosen: si === 0 && i === 0,
      why: si === 0 && i === 0 ? 'chosen' : i > 0 ? whyNot(s.ranked[0], r) : `${order[0].sellerName} comes first: ${note}`,
    })));
    if (!order.length) {
      const onRequest = offers.eligible.filter((o) => !o.priceListId || !offerByList.has(o.priceListId));
      steps.push(onRequest.length
        ? `${onRequest.map((o) => o.partnerName).join(', ')} offer${onRequest.length === 1 ? 's' : ''} it here without a price for this buyer: price on request (a quote).`
        : 'No active price list for this buyer and place has a price for this item: price on request (a quote).');
      return { available: false, priceOnRequest: true, reasons: blocked, steps, candidates, item: this.itemFacts(facts), buyer, quantity: input.quantity, availability, offers: offerSummary };
    }
    const chosen = order[0];
    const best = chosen.best;
    if (order.length > 1) steps.push(`${order.length} sellers have a price here; ${note} (setting catalogue.offer_ranking): ${chosen.sellerName}.`);
    if (chosen.offer) {
      steps.push(`Sold by ${chosen.offer.partnerName} (partner ${chosen.offer.partnerNumber})${chosen.offer.leadTimeHours !== null ? `, ready in ${chosen.offer.leadTimeHours} hours` : ''}.`);
      if (input.quantity < chosen.offer.minOrderQty) blocked.push(`${chosen.offer.partnerName}'s minimum order is ${chosen.offer.minOrderQty}.`);
    }
    steps.push(`Price list "${best.listName}" wins: ${TARGET_TEXT[best.targetType as TargetType]}, set for ${best.nodeName ?? 'the whole platform'}.`);
    const breaks = best.breaks as Break[];
    const { pricePaise, breakMinQty } = unitPrice(Number(best.pricePaise), breaks, input.quantity);
    if (breakMinQty) steps.push(`Volume break for ${breakMinQty} or more applies to a quantity of ${input.quantity}.`);
    const quantityIssue = quantityProblem(input.quantity, { minQty: best.minQty, maxQty: best.maxQty, stepQty: best.stepQty });
    if (quantityIssue) blocked.push(quantityIssue);
    const source = { type: 'list', id: best.listId, name: best.listName, lineId: best.lineId, sellerId: chosen.sellerId, sellerName: chosen.sellerName, offerId: chosen.offer?.offerId ?? null };
    return { ...this.answer({ blocked, steps, facts, input, includesGst: best.includesGst, unit: pricePaise, source, candidates, breakMinQty, strikePaise: num(best.strikePaise), quantityIssue, buyer, availability }), offers: offerSummary };
  }

  private itemFacts(facts: VariantFacts) {
    return { itemId: facts.itemId, itemName: facts.itemName, variantId: facts.variantId, variantName: facts.variantName, mrpPaise: facts.mrpPaise, gstRateBp: facts.gstRateBp, packUnits: facts.packUnits };
  }

  private answer(a: {
    blocked: string[]; steps: string[]; facts: VariantFacts; input: ResolveInput; includesGst: boolean; unit: number; source: Record<string, unknown>; candidates: unknown[];
    breakMinQty: number | null; strikePaise: number | null; quantityIssue: string | null; buyer: unknown; availability: unknown;
  }) {
    const unit = withAndWithoutGst(a.unit, a.includesGst, a.facts.gstRateBp);
    const total = withAndWithoutGst(a.unit * a.input.quantity, a.includesGst, a.facts.gstRateBp);
    a.steps.push(`GST at ${a.facts.gstRateBp / 100}%: ${inr(unit.net)} without GST, ${inr(unit.gross)} with GST, per ${a.facts.packUnits && a.facts.packUnits > 1 ? `pack of ${a.facts.packUnits}` : 'unit'}.`);
    return {
      available: a.blocked.length === 0, priceOnRequest: false, reasons: a.blocked, steps: a.steps, source: a.source, candidates: a.candidates,
      item: this.itemFacts(a.facts), buyer: a.buyer, quantity: a.input.quantity, breakMinQty: a.breakMinQty, strikePaise: a.strikePaise, availability: a.availability,
      price: { statedPaise: a.unit, includesGst: a.includesGst, gstRateBp: a.facts.gstRateBp, unitGrossPaise: unit.gross, unitNetPaise: unit.net, totalGrossPaise: total.gross, totalNetPaise: total.net },
    };
  }

  // ── quotes ────────────────────────────────────────────────────────────────────────────────────────────────────
  async listQuotes(actor: Actor, filter: { status?: string; organisationId?: string }) {
    this.requireRead(actor);
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.status) { params.push(filter.status); where.push(`q.status = $${params.length}`); }
    if (filter.organisationId) { params.push(filter.organisationId); where.push(`q.organisation_id = $${params.length}`); }
    const { rows } = await this.db.pool.query(
      `select ${QUOTE}, n.path as "nodePath", (select coalesce(sum(ql.price_paise * ql.quantity), 0)::bigint from pricing.quote_lines ql where ql.quote_id = q.id and ql.option in ('single', 'good')) as "totalPaise"
         from ${QUOTE_FROM} ${where.length ? 'where ' + where.join(' and ') : ''} order by q.created_at desc limit 2000`, params);
    // Quotes hold a buyer's negotiated prices: each caller sees only quotes for places in their scope.
    return { data: rows.filter((r) => this.access.can(actor, 'pricing:read', { path: r.nodePath ?? [] })).slice(0, 500).map(({ nodePath: _p, ...r }) => ({ ...r, totalPaise: Number(r.totalPaise) })) };
  }

  async getQuote(actor: Actor, id: string, db: Db = this.db.pool) {
    this.requireRead(actor);
    const row = (await db.query(`select ${QUOTE}, n.path as "nodePath" from ${QUOTE_FROM} where q.id = $1`, [id])).rows[0];
    if (!row) throw notFound('Quote');
    const { nodePath, ...quote } = row;
    if (!this.access.can(actor, 'pricing:read', { path: nodePath ?? [] })) throw forbidden();
    const lines = (await db.query(
      `select ql.id, ql.option, ql.variant_id as "variantId", ql.pack_id as "packId", ql.description, ql.quantity, ql.list_price_paise as "listPricePaise", ql.price_paise as "pricePaise",
              ql.includes_gst as "includesGst", ql.gst_rate_bp as "gstRateBp", ql.sort_order as "sortOrder"
         from pricing.quote_lines ql where ql.quote_id = $1 order by array_position(array['single','good','better','best'], ql.option), ql.sort_order`, [id])).rows;
    return { ...quote, lines: lines.map((l) => ({ ...l, listPricePaise: num(l.listPricePaise), pricePaise: Number(l.pricePaise) })) };
  }

  async createQuote(actor: Actor, meta: RequestMeta, input: { title: string; organisationId?: string | null; personId?: string | null; nodeId: string; validUntil?: string | null; terms?: string }) {
    return this.db.tx(async (client) => {
      await this.access.require(actor, 'pricing:quotes', input.nodeId, client);
      if (!input.organisationId && !input.personId) throw badRequest('A quote is for an account or a person.');
      if (input.organisationId) await this.accounts.buyerContext(client, { organisationId: input.organisationId });
      if (input.personId && !(await client.query(`select 1 from identity.persons where id = $1`, [input.personId])).rowCount) throw notFound('Person');
      const days = await this.settings.value<number>('pricing.quote_validity_days', null, client);
      const validUntil = input.validUntil ?? new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
      const id = uuidv7();
      const number = `Q-${(await client.query(`select nextval('pricing.quote_numbers') as n`)).rows[0].n}`;
      await client.query(
        `insert into pricing.quotes (id, number, organisation_id, person_id, node_id, title, valid_until, terms, created_by, updated_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
        [id, number, input.organisationId ?? null, input.personId ?? null, input.nodeId, input.title, validUntil, input.terms ?? '', actor.personId]);
      await this.audit.write(client, actor, meta, { action: 'pricing.quote.created', subjectType: 'pricing.quote', subjectId: id, scopeNodeId: input.nodeId, detail: { number, ...input, validUntil } });
      return this.getQuote(actor, id, client);
    });
  }

  private async lockQuote(client: PoolClient, actor: Actor, id: string, version?: number) {
    const quote = (await client.query(`select * from pricing.quotes where id = $1 for update`, [id])).rows[0];
    if (!quote) throw notFound('Quote');
    await this.access.require(actor, 'pricing:quotes', quote.node_id, client);
    if (version !== undefined && quote.version !== version) throw stale();
    return quote;
  }

  /** Replaces the lines of a draft quote; catalogue lines get today's list price for that buyer, for comparison. */
  async setQuoteLines(actor: Actor, meta: RequestMeta, id: string, version: number, lines: QuoteLineInput[], change: { title?: string; validUntil?: string | null; terms?: string }) {
    return this.db.tx(async (client) => {
      const quote = await this.lockQuote(client, actor, id, version);
      if (quote.status !== 'draft') throw conflict('Only a draft quote can change. Withdraw it first.');
      let maxDiscount = 0;
      await client.query(`delete from pricing.quote_lines where quote_id = $1`, [id]);
      const quoteBuyer = await this.accounts.buyerContext(client, { organisationId: quote.organisation_id, personId: quote.organisation_id ? null : quote.person_id });
      for (const [i, line] of lines.entries()) {
        let listPrice: number | null = null;
        let includesGst = true;
        let gstRateBp = line.gstRateBp ?? null;
        if (line.variantId) {
          const facts = await this.variantFacts(client, line.variantId, line.packId);
          gstRateBp = facts.gstRateBp;
          const limited = await this.assortments.restriction(client, facts.itemId, { organisationId: quote.organisation_id, groupIds: quoteBuyer.groups.map((g) => g.id) });
          if (limited) throw badRequest(`Line ${i + 1}: ${limited}`);
          const resolved = await this.resolvePrice(client, { variantId: line.variantId, packId: line.packId, nodeId: quote.node_id, quantity: line.quantity, organisationId: quote.organisation_id, personId: quote.organisation_id ? null : quote.person_id });
          if ('price' in resolved && resolved.price && resolved.source?.type === 'list') { listPrice = resolved.price.statedPaise; includesGst = resolved.price.includesGst; }
          if (line.pricePaise !== null && line.pricePaise !== undefined) {
            const problems = this.mrpProblems(facts, includesGst, [line.pricePaise]);
            if (problems.length) throw badRequest(`Line ${i + 1}: ${problems.join(' ')}`);
          }
        }
        const price = line.pricePaise ?? listPrice;
        if (price === null || price === undefined) throw badRequest(`Line ${i + 1}: give a price; there is no list price for it.`);
        if (listPrice && price < listPrice) maxDiscount = Math.max(maxDiscount, Math.floor(((listPrice - price) * 10000) / listPrice));
        await client.query(
          `insert into pricing.quote_lines (id, quote_id, option, variant_id, pack_id, description, quantity, list_price_paise, price_paise, includes_gst, gst_rate_bp, sort_order)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [uuidv7(), id, line.option, line.variantId ?? null, line.packId ?? null, line.description, line.quantity, listPrice, price, includesGst, gstRateBp, i]);
      }
      const options = new Set(lines.map((l) => l.option));
      if (options.has('single') && options.size > 1) throw badRequest('Use either single lines or Good, Better and Best options, not both.');
      await client.query(
        `update pricing.quotes set max_discount_bp = $2, title = coalesce($3, title), valid_until = case when $4::boolean then $5::date else valid_until end, terms = coalesce($6, terms),
                version = version + 1, updated_at = now(), updated_by = $7 where id = $1`,
        [id, maxDiscount, change.title ?? null, change.validUntil !== undefined, change.validUntil ?? null, change.terms ?? null, actor.personId]);
      await this.audit.write(client, actor, meta, { action: 'pricing.quote.changed', subjectType: 'pricing.quote', subjectId: id, scopeNodeId: quote.node_id, detail: { lines: lines.length, maxDiscountBp: maxDiscount } });
      return this.getQuote(actor, id, client);
    });
  }

  async sendQuote(actor: Actor, meta: RequestMeta, id: string) {
    return this.db.tx(async (client) => {
      const quote = await this.lockQuote(client, actor, id);
      if (quote.status !== 'draft') throw conflict(`The quote is ${quote.status}.`);
      if (!(await client.query(`select 1 from pricing.quote_lines where quote_id = $1`, [id])).rowCount) throw badRequest('Add at least one line.');
      const limit = await this.settings.value<number>('pricing.quote_discount_approval_bp', null, client);
      if (quote.max_discount_bp > limit) {
        const request = await this.approvals.create(client, actor, meta, {
          kind: 'pricing.quote.send', summary: `Send quote ${quote.number} (${quote.title}) with a discount of ${quote.max_discount_bp / 100}% against list prices`,
          payload: { quoteId: id, number: quote.number, maxDiscountBp: quote.max_discount_bp }, scopeNodeId: quote.node_id, requiredPermission: 'pricing:quotes',
        });
        await client.query(`update pricing.quotes set status = 'pending_approval', approval_id = $2, version = version + 1, updated_at = now() where id = $1`, [id, request.approvalId]);
        return request;
      }
      await client.query(`update pricing.quotes set status = 'sent', version = version + 1, updated_at = now(), updated_by = $2 where id = $1`, [id, actor.personId]);
      await this.audit.write(client, actor, meta, { action: 'pricing.quote.sent', subjectType: 'pricing.quote', subjectId: id, scopeNodeId: quote.node_id, detail: { number: quote.number } });
      return { approvalRequired: false as const, id, status: 'sent' };
    });
  }

  /** Records the buyer's answer (staff act for the buyer until buyer accounts can log in to the shop), or takes a quote back to draft. */
  async respondQuote(actor: Actor, meta: RequestMeta, id: string, answer: { decision: 'accept' | 'reject' | 'withdraw'; option?: 'single' | 'good' | 'better' | 'best' }) {
    let cancelApproval: string | null = null;
    const result = await this.db.tx(async (client) => {
      const quote = await this.lockQuote(client, actor, id);
      if (answer.decision === 'withdraw') {
        if (!['pending_approval', 'sent'].includes(quote.status)) throw conflict(`The quote is ${quote.status}.`);
        if (quote.status === 'pending_approval') cancelApproval = quote.approval_id;
        await client.query(`update pricing.quotes set status = 'draft', approval_id = null, version = version + 1, updated_at = now() where id = $1`, [id]);
      } else {
        if (quote.status !== 'sent') throw conflict(`The quote is ${quote.status}; only a sent quote can be answered.`);
        const expired = (await client.query(`select valid_until < (now() at time zone 'Asia/Kolkata')::date as expired from pricing.quotes where id = $1`, [id])).rows[0].expired;
        if (expired) return { expired: true as const };
        if (answer.decision === 'accept') {
          const options = (await client.query(`select distinct option from pricing.quote_lines where quote_id = $1`, [id])).rows.map((r) => r.option);
          const option = answer.option ?? (options.length === 1 ? options[0] : null);
          if (!option || !options.includes(option)) throw badRequest(`Choose one of the options: ${options.join(', ')}.`);
          await client.query(`update pricing.quotes set status = 'accepted', accepted_option = $2, accepted_at = now(), version = version + 1, updated_at = now(), updated_by = $3 where id = $1`, [id, option, actor.personId]);
        } else {
          await client.query(`update pricing.quotes set status = 'rejected', version = version + 1, updated_at = now(), updated_by = $2 where id = $1`, [id, actor.personId]);
        }
      }
      await this.audit.write(client, actor, meta, { action: `pricing.quote.${answer.decision === 'accept' ? 'accepted' : answer.decision === 'reject' ? 'rejected' : 'withdrawn'}`, subjectType: 'pricing.quote', subjectId: id, scopeNodeId: quote.node_id, detail: { number: quote.number, option: answer.option ?? null } });
      return { expired: false as const };
    });
    if (result.expired) {
      await this.db.tx(async (client) => {
        await client.query(`update pricing.quotes set status = 'expired', version = version + 1, updated_at = now() where id = $1 and status = 'sent'`, [id]);
        await this.audit.write(client, actor, meta, { action: 'pricing.quote.expired', subjectType: 'pricing.quote', subjectId: id, detail: {} });
      });
      throw conflict('The quote has expired. Make a new one.', 'expired');
    }
    // Someone else's request stays for its maker to cancel; its applier refuses it because the quote is no longer pending.
    if (cancelApproval) await this.approvals.cancel(actor, meta, cancelApproval).catch(() => undefined);
    return this.getQuote(actor, id);
  }
}

/**
 * The largest change, in basis points, of the unit price a buyer would pay at any quantity: the base price and every
 * volume break of the old and the new line, so a new deep break cannot slip past the change limit.
 */
function largestChangeBp(old: { pricePaise: number; breaks: Break[]; minQty: number }, next: { pricePaise: number; breaks: Break[]; minQty: number }): number {
  const quantities = new Set([1, old.minQty, next.minQty, ...old.breaks.map((b) => b.minQty), ...next.breaks.map((b) => b.minQty)]);
  let largest = 0;
  for (const q of quantities) {
    const before = unitPrice(old.pricePaise, old.breaks, q).pricePaise;
    const after = unitPrice(next.pricePaise, next.breaks, q).pricePaise;
    largest = Math.max(largest, Math.ceil((Math.abs(after - before) * 10000) / before));
  }
  return largest;
}

const TARGET_TEXT: Record<TargetType, string> = {
  organisation: "this account's own contract list",
  group: 'a list for a buyer group the buyer is in',
  buyer_type: 'the list for this buyer type',
  everyone: 'the list for everyone',
};

function whyNot(winner: { targetType: string; placeDepth: number; listName: string }, other: { targetType: string; placeDepth: number }) {
  if (winner.targetType !== other.targetType) return `"${winner.listName}" is more specific to the buyer`;
  if (winner.placeDepth !== other.placeDepth) return `"${winner.listName}" is set for a narrower place`;
  return `"${winner.listName}" is newer`;
}
