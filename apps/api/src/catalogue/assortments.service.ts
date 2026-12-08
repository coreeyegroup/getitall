/**
 * Assortments and annual maintenance contract (AMC) templates, both part of the catalogue.
 *
 * Why it exists: "assortments: a named list of items an account or group may buy (a hospital's approved list); a
 *   buyer limited to its assortments sees and buys nothing else", and "AMC templates: covered services, visits per
 *   year, response time, parts included or charged, price per year or month" (Phase 2 specification, "Catalogue for
 *   institutions" and "Services"). Institutions buy from approved lists; retail buyers are never limited.
 * Purpose: create and change assortments, their items and who they apply to (an account or a buyer group, limiting
 *   or not); answer whether a buyer may buy an item (`restriction`, used by pricing so a quote or price never offers
 *   what the buyer may not buy); create, change, activate and retire AMC templates (sold and scheduled from Phase 4).
 * Must never: limit a buyer who has no limiting assortment, let a draft AMC template be offered, or let anyone without
 *   catalogue:manage change an assortment (activating an AMC template needs catalogue:review).
 * Dependencies: core (db, access, errors), audit. Consumers: catalogue.controller (routes), pricing (restriction).
 */
import { Injectable } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import { PLATFORM } from '@getitall/permissions';
import type { Actor, RequestMeta } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService, type Db } from '../core/db.service';
import { badRequest, conflict, forbidden, notFound, stale } from '../core/errors';
import { AuditService } from '../audit/audit.service';

export const AMC_PARTS = ['included', 'charged', 'listed'] as const;
export const AMC_BUYER_TYPES = ['retail', 'business', 'institution'] as const;

export interface AmcInput {
  code: string; name: string; description?: string; serviceItemIds: string[]; visitsPerYear: number; responseHours?: number | null;
  parts: (typeof AMC_PARTS)[number]; partsNote?: string; priceYearPaise?: number | null; priceMonthPaise?: number | null; perSite?: boolean;
  buyerTypes?: Array<(typeof AMC_BUYER_TYPES)[number]>;
}
export type AmcChange = Partial<Omit<AmcInput, 'code'>> & { version: number; status?: 'draft' | 'active' | 'retired' };

const AMC = `id, code, name, description, service_item_ids as "serviceItemIds", visits_per_year as "visitsPerYear", response_hours as "responseHours", parts, parts_note as "partsNote",
  price_year_paise::int as "priceYearPaise", price_month_paise::int as "priceMonthPaise", per_site as "perSite", buyer_types as "buyerTypes", status, version, updated_at as "updatedAt"`;

@Injectable()
export class AssortmentsService {
  constructor(private readonly db: DbService, private readonly access: AccessService, private readonly audit: AuditService) {}

  private requireRead(actor: Actor) { if (!this.access.holdsAnywhere(actor, 'catalogue:read')) throw forbidden(); }
  private requireManage(actor: Actor) { if (!this.access.can(actor, 'catalogue:manage', PLATFORM)) throw forbidden(); }

  // ── assortments ───────────────────────────────────────────────────────────────────────────────────────────────
  async list(actor: Actor) {
    this.requireRead(actor);
    const rows = (await this.db.pool.query(
      `select a.id, a.code, a.name, a.description, a.status, a.version, (select count(*)::int from catalogue.assortment_items i where i.assortment_id = a.id) as "itemCount",
              (select count(*)::int from catalogue.assortment_targets t where t.assortment_id = a.id) as "targetCount"
         from catalogue.assortments a order by a.status, a.name`)).rows;
    return { data: rows };
  }

  async get(actor: Actor, id: string) {
    this.requireRead(actor);
    const a = (await this.db.pool.query(`select id, code, name, description, status, version from catalogue.assortments where id = $1`, [id])).rows[0];
    if (!a) throw notFound('Assortment');
    const [items, targets] = await Promise.all([
      this.db.pool.query(`select i.id, i.code, i.name, i.kind, i.status from catalogue.assortment_items x join catalogue.items i on i.id = x.item_id where x.assortment_id = $1 order by i.name`, [id]),
      this.db.pool.query(
        `select t.id, t.target_type as "targetType", t.target_id as "targetId", t.restrict_to as "restrictTo",
                coalesce((select o.legal_name from accounts.organisations o where t.target_type = 'organisation' and o.id = t.target_id),
                         (select g.name from accounts.buyer_groups g where t.target_type = 'group' and g.id = t.target_id)) as "targetName"
           from catalogue.assortment_targets t where t.assortment_id = $1 order by t.created_at`, [id]),
    ]);
    return { ...a, items: items.rows, targets: targets.rows };
  }

  async create(actor: Actor, meta: RequestMeta, input: { code: string; name: string; description?: string }) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      const id = uuidv7();
      await client.query(`insert into catalogue.assortments (id, code, name, description, created_by) values ($1, $2, $3, $4, $5)`, [id, input.code, input.name, input.description ?? '', actor.personId])
        .catch((error: { code?: string }) => { throw error.code === '23505' ? conflict(`An assortment with the code ${input.code} exists.`) : error; });
      await this.audit.write(client, actor, meta, { action: 'catalogue.assortment.created', subjectType: 'catalogue.assortment', subjectId: id, detail: input });
      return { id, ...input, status: 'active', version: 1 };
    });
  }

  async update(actor: Actor, meta: RequestMeta, id: string, change: { version: number; name?: string; description?: string; status?: 'active' | 'retired' }) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      const row = (await client.query(`select version from catalogue.assortments where id = $1 for update`, [id])).rows[0];
      if (!row) throw notFound('Assortment');
      if (row.version !== change.version) throw stale();
      await client.query(`update catalogue.assortments set name = coalesce($2, name), description = coalesce($3, description), status = coalesce($4, status), version = version + 1, updated_at = now() where id = $1`,
        [id, change.name ?? null, change.description ?? null, change.status ?? null]);
      await this.audit.write(client, actor, meta, { action: 'catalogue.assortment.changed', subjectType: 'catalogue.assortment', subjectId: id, detail: change });
      return { id, version: change.version + 1 };
    });
  }

  /** Adds and removes items in one step. */
  async setItems(actor: Actor, meta: RequestMeta, id: string, change: { add: string[]; remove: string[] }) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      if (!(await client.query(`select 1 from catalogue.assortments where id = $1 for update`, [id])).rowCount) throw notFound('Assortment');
      if (change.add.length) {
        const found = (await client.query(`select id from catalogue.items where id = any($1::uuid[])`, [change.add])).rows.length;
        if (found !== new Set(change.add).size) throw badRequest('Some of the items do not exist.');
        await client.query(`insert into catalogue.assortment_items (assortment_id, item_id, added_by) select $1, unnest($2::uuid[]), $3 on conflict do nothing`, [id, change.add, actor.personId]);
      }
      if (change.remove.length) await client.query(`delete from catalogue.assortment_items where assortment_id = $1 and item_id = any($2::uuid[])`, [id, change.remove]);
      const count = (await client.query(`select count(*)::int as n from catalogue.assortment_items where assortment_id = $1`, [id])).rows[0].n as number;
      await client.query(`update catalogue.assortments set version = version + 1, updated_at = now() where id = $1`, [id]);
      await this.audit.write(client, actor, meta, { action: 'catalogue.assortment.items_changed', subjectType: 'catalogue.assortment', subjectId: id, detail: { added: change.add, removed: change.remove, itemCount: count } });
      return { id, itemCount: count };
    });
  }

  async addTarget(actor: Actor, meta: RequestMeta, id: string, input: { targetType: 'organisation' | 'group'; targetId: string; restrictTo: boolean }) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      if (!(await client.query(`select 1 from catalogue.assortments where id = $1`, [id])).rowCount) throw notFound('Assortment');
      const table = input.targetType === 'organisation' ? 'accounts.organisations' : 'accounts.buyer_groups';
      if (!(await client.query(`select 1 from ${table} where id = $1`, [input.targetId])).rowCount) throw notFound(input.targetType === 'organisation' ? 'Account' : 'Buyer group');
      const targetId = uuidv7();
      await client.query(`insert into catalogue.assortment_targets (id, assortment_id, target_type, target_id, restrict_to, created_by) values ($1, $2, $3, $4, $5, $6)`,
        [targetId, id, input.targetType, input.targetId, input.restrictTo, actor.personId])
        .catch((error: { code?: string }) => { throw error.code === '23505' ? conflict('The assortment already applies to them.') : error; });
      await this.audit.write(client, actor, meta, { action: 'catalogue.assortment.target_added', subjectType: 'catalogue.assortment', subjectId: id, detail: input });
      return { id: targetId, assortmentId: id, ...input };
    });
  }

  async removeTarget(actor: Actor, meta: RequestMeta, targetId: string) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      const row = (await client.query(`delete from catalogue.assortment_targets where id = $1 returning assortment_id, target_type, target_id`, [targetId])).rows[0];
      if (!row) throw notFound('Assortment target');
      await this.audit.write(client, actor, meta, { action: 'catalogue.assortment.target_removed', subjectType: 'catalogue.assortment', subjectId: row.assortment_id, detail: { targetType: row.target_type, targetId: row.target_id } });
      return { id: targetId, removed: true };
    });
  }

  /**
   * Whether a buyer may buy an item: null when they may, otherwise the reason. A buyer is limited only when an active
   * assortment that limits applies to their account or one of their groups; then the item must be in one of them.
   */
  async restriction(db: Db, itemId: string, buyer: { organisationId?: string | null; groupIds: readonly string[] }): Promise<string | null> {
    if (!buyer.organisationId && !buyer.groupIds.length) return null;
    const limits = (await db.query(
      `select a.id, a.name, exists (select 1 from catalogue.assortment_items i where i.assortment_id = a.id and i.item_id = $3) as has
         from catalogue.assortment_targets t join catalogue.assortments a on a.id = t.assortment_id
        where a.status = 'active' and t.restrict_to and ((t.target_type = 'organisation' and t.target_id = $1) or (t.target_type = 'group' and t.target_id = any($2::uuid[])))`,
      [buyer.organisationId ?? null, buyer.groupIds, itemId])).rows;
    if (!limits.length || limits.some((l) => l.has)) return null;
    const names = [...new Set(limits.map((l) => l.name as string))];
    return `This buyer may buy only from ${names.length === 1 ? 'the assortment' : 'the assortments'} ${names.join(', ')}, and this item is not in ${names.length === 1 ? 'it' : 'any of them'}.`;
  }

  // ── AMC templates ─────────────────────────────────────────────────────────────────────────────────────────────
  async listAmc(actor: Actor, status?: string) {
    this.requireRead(actor);
    const rows = (await this.db.pool.query(`select ${AMC} from catalogue.amc_templates where ($1::text is null or status = $1) order by status, name`, [status ?? null])).rows;
    return { data: rows };
  }

  async getAmc(actor: Actor, id: string) {
    this.requireRead(actor);
    const row = (await this.db.pool.query(`select ${AMC} from catalogue.amc_templates where id = $1`, [id])).rows[0];
    if (!row) throw notFound('AMC template');
    const services = (await this.db.pool.query(`select id, code, name, status from catalogue.items where id = any($1::uuid[]) order by name`, [row.serviceItemIds])).rows;
    return { ...row, services };
  }

  private async amcProblems(db: Db, t: { serviceItemIds: string[]; priceYearPaise?: number | null; priceMonthPaise?: number | null; buyerTypes?: string[] }, activating: boolean) {
    const problems: string[] = [];
    if (t.serviceItemIds.length) {
      const services = (await db.query(`select id, kind, status from catalogue.items where id = any($1::uuid[])`, [t.serviceItemIds])).rows;
      if (services.length !== new Set(t.serviceItemIds).size) problems.push('Some covered services do not exist.');
      if (services.some((s) => s.kind !== 'service')) problems.push('An AMC covers services only.');
      if (activating && services.some((s) => s.status !== 'live')) problems.push('Every covered service must be live before the template is active.');
    } else if (activating) problems.push('Add at least one covered service.');
    if (activating && t.priceYearPaise == null && t.priceMonthPaise == null) problems.push('Set a price per year or per month (or both) before activating.');
    if (t.buyerTypes && !t.buyerTypes.length) problems.push('Choose at least one buyer type.');
    return problems;
  }

  async createAmc(actor: Actor, meta: RequestMeta, input: AmcInput) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      const problems = await this.amcProblems(client, input, false);
      if (problems.length) throw badRequest(problems.join(' '));
      const id = uuidv7();
      await client.query(
        `insert into catalogue.amc_templates (id, code, name, description, service_item_ids, visits_per_year, response_hours, parts, parts_note, price_year_paise, price_month_paise, per_site, buyer_types, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)`,
        [id, input.code, input.name, input.description ?? '', input.serviceItemIds, input.visitsPerYear, input.responseHours ?? null, input.parts, input.partsNote ?? '',
          input.priceYearPaise ?? null, input.priceMonthPaise ?? null, input.perSite ?? true, input.buyerTypes ?? [...AMC_BUYER_TYPES], actor.personId])
        .catch((error: { code?: string }) => { throw error.code === '23505' ? conflict(`An AMC template with the code ${input.code} exists.`) : error; });
      await this.audit.write(client, actor, meta, { action: 'catalogue.amc.created', subjectType: 'catalogue.amc_template', subjectId: id, detail: { ...input } });
      return (await client.query(`select ${AMC} from catalogue.amc_templates where id = $1`, [id])).rows[0];
    });
  }

  async updateAmc(actor: Actor, meta: RequestMeta, id: string, change: AmcChange) {
    this.requireManage(actor);
    if (change.status === 'active' && !this.access.can(actor, 'catalogue:review', PLATFORM)) throw forbidden('Activating an AMC template needs the catalogue:review permission.', 'review_required');
    return this.db.tx(async (client) => {
      const row = (await client.query(`select ${AMC} from catalogue.amc_templates where id = $1 for update`, [id])).rows[0];
      if (!row) throw notFound('AMC template');
      if (row.version !== change.version) throw stale();
      const next = { ...row, ...Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined)) };
      const problems = await this.amcProblems(client, next, next.status === 'active');
      if (problems.length) throw badRequest(problems.join(' '));
      await client.query(
        `update catalogue.amc_templates set name = $2, description = $3, service_item_ids = $4, visits_per_year = $5, response_hours = $6, parts = $7, parts_note = $8,
                price_year_paise = $9, price_month_paise = $10, per_site = $11, buyer_types = $12, status = $13, version = version + 1, updated_at = now(), updated_by = $14 where id = $1`,
        [id, next.name, next.description, next.serviceItemIds, next.visitsPerYear, next.responseHours, next.parts, next.partsNote, next.priceYearPaise, next.priceMonthPaise,
          next.perSite, next.buyerTypes, next.status, actor.personId]);
      await this.audit.write(client, actor, meta, { action: change.status && change.status !== row.status ? `catalogue.amc.${change.status === 'active' ? 'activated' : change.status === 'retired' ? 'retired' : 'changed'}` : 'catalogue.amc.changed',
        subjectType: 'catalogue.amc_template', subjectId: id, detail: change });
      return (await client.query(`select ${AMC} from catalogue.amc_templates where id = $1`, [id])).rows[0];
    });
  }
}
