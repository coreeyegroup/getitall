/**
 * Catalogue module: categories, attributes, brands, skills, products and services, publishing, and where each may be
 * offered.
 *
 * Why it exists: Phase 2 needs one catalogue that serves retail customers, businesses and institutions, for products
 *   and services alike, changed by the catalogue team without a developer (Phase 2 specification).
 * Purpose: manage the category tree and its attributes; create products and services as drafts; publish a complete
 *   draft (at once for a reviewer, or through approvals for everyone else, or always through a second person when
 *   the setting says so); keep variant, pack and add-on ids stable so prices and offers can point at them; switch
 *   categories and items on or off per place and explain the answer. Every change is audited.
 * Must never: publish a draft that fails publishProblems, delete a variant, pack or add-on (they are retired, since
 *   prices and orders will point at them), let a caller switch availability outside their scope, or apply a review
 *   payload other than the one recorded.
 * Dependencies: core (db, access, errors), audit, approvals, settings, ./content, ./availability.
 *   Consumers: catalogue.controller, search, later pricing and partners.
 */
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import { PLATFORM } from '@getitall/permissions';
import type { PoolClient } from 'pg';
import type { Actor, AnyActor, RequestMeta } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService, type Db } from '../core/db.service';
import { badRequest, conflict, forbidden, notFound, stale } from '../core/errors';
import { AuditService } from '../audit/audit.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { SettingsService } from '../settings/settings.service';
import { PartnersService } from '../partners/partners.service';
import { decide, type Subject, type Switch } from './availability';
import { normaliseDraft, publishProblems, type AttributeDef, type BuyerType, type CategoryFacts, type Draft } from './content';

export interface CategoryInput {
  parentId: string | null; code: string; name: string; kind: 'product' | 'service' | 'both'; description?: string; hsnSac?: string | null;
  gstRateBp?: number | null; packagedGoods?: boolean; returnDays?: number | null; buyerTypes?: BuyerType[]; requiredDocuments?: string[]; sortOrder?: number;
}
export type CategoryChange = Partial<Omit<CategoryInput, 'parentId' | 'code' | 'kind'>> & { version: number; status?: 'active' | 'retired' };
export interface AttributeInput {
  code: string; name: string; type: AttributeDef['type']; unit?: string | null; options?: string[]; required?: boolean; shown?: boolean;
  filter?: boolean; variant?: boolean; sortOrder?: number;
}
export type AttributeChange = Partial<Omit<AttributeInput, 'code' | 'type'>> & { version: number; status?: 'active' | 'retired' };
export interface SwitchInput {
  subjectType: 'category' | 'item'; subjectId: string; nodeId: string | null; kind: 'on' | 'off' | 'inherit'; buyerTypes?: BuyerType[] | null;
  validFrom?: Date | null; validTo?: Date | null; note?: string | null;
}

const CATEGORY = `id, parent_id as "parentId", path, code, name, description, kind, hsn_sac as "hsnSac", gst_rate_bp as "gstRateBp",
  packaged_goods as "packagedGoods", return_days as "returnDays", buyer_types as "buyerTypes", required_documents as "requiredDocuments",
  sort_order as "sortOrder", status, version, created_at as "createdAt", updated_at as "updatedAt"`;
const ATTRIBUTE = `id, category_id as "categoryId", code, name, type, unit, options, required, shown, filter, variant, sort_order as "sortOrder", status, version`;
const ITEM = `i.id, i.kind, i.category_id as "categoryId", c.name as "categoryName", i.brand_id as "brandId", b.name as "brandName", i.code, i.name,
  i.status, i.version, i.draft_state as "draftState", i.approval_id as "approvalId", i.published_at as "publishedAt", i.created_at as "createdAt", i.updated_at as "updatedAt"`;
const ITEM_FROM = `catalogue.items i join catalogue.categories c on c.id = i.category_id left join catalogue.brands b on b.id = i.brand_id`;

/** JSON with keys sorted at every level (PostgreSQL jsonb does not keep key order), to compare two listings. */
const stableJson = (value: unknown): string => JSON.stringify(value, (_key, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));

@Injectable()
export class CatalogueService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly settings: SettingsService,
    private readonly partners: PartnersService,
  ) {}

  onModuleInit(): void {
    this.approvals.register('catalogue.item.publish', async (client, request, checker, meta) => {
      const p = request.payload as { itemId: string; draft: Draft };
      const item = (await client.query(`select id, draft_state, approval_id from catalogue.items where id = $1 for update`, [p.itemId])).rows[0];
      if (!item) throw notFound('Item');
      if (item.draft_state !== 'in_review' || item.approval_id !== request.id) throw conflict('This draft was withdrawn or changed after it was submitted.');
      return this.publish(client, checker, meta, p.itemId, p.draft, { makerId: request.makerId, approvalId: request.id });
    });
  }

  // Reading the catalogue is not tied to a place: anyone who may read it anywhere sees the whole catalogue.
  private requireRead(actor: Actor) { if (!this.access.holdsAnywhere(actor, 'catalogue:read')) throw forbidden(); }
  private requireManage(actor: Actor) { if (!this.access.can(actor, 'catalogue:manage', PLATFORM)) throw forbidden(); }

  // ── categories ────────────────────────────────────────────────────────────────────────────────────────────────
  async listCategories(actor: Actor, filter: { kind?: string; status?: string }) {
    this.requireRead(actor);
    const { rows } = await this.db.pool.query(
      `select ${CATEGORY}, (select count(*)::int from catalogue.items i where i.category_id = c.id and i.status <> 'retired') as "itemCount"
         from catalogue.categories c where ($1::text is null or kind = $1 or kind = 'both') and ($2::text is null or status = $2)
        order by array_length(path, 1), sort_order, name`,
      [filter.kind ?? null, filter.status ?? null],
    );
    return { data: rows };
  }

  async getCategory(actor: Actor, id: string) {
    this.requireRead(actor);
    const category = (await this.db.pool.query(`select ${CATEGORY} from catalogue.categories c where id = $1`, [id])).rows[0];
    if (!category) throw notFound('Category');
    const attributes = (await this.db.pool.query(
      `select ${ATTRIBUTE}, (category_id <> $2) as inherited from catalogue.attributes where category_id = any($1::uuid[]) order by array_position($1::uuid[], category_id), sort_order, name`,
      [category.path, id],
    )).rows;
    const ancestors = (await this.db.pool.query(`select id, code, name from catalogue.categories where id = any($1::uuid[]) order by array_length(path, 1)`, [category.path])).rows;
    return { ...category, ancestors, attributes };
  }

  async createCategory(actor: Actor, meta: RequestMeta, input: CategoryInput) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      let path: string[] = [];
      if (input.parentId) {
        const parent = (await client.query(`select id, path, kind, status from catalogue.categories where id = $1 for update`, [input.parentId])).rows[0];
        if (!parent) throw notFound('Parent category');
        if (parent.status !== 'active') throw badRequest('The parent category is retired.');
        if (parent.kind !== 'both' && parent.kind !== input.kind) throw badRequest(`A ${parent.kind} category can only hold ${parent.kind} categories.`);
        path = parent.path;
      }
      const id = uuidv7();
      const { rows } = await client.query(
        `insert into catalogue.categories (id, parent_id, path, code, name, description, kind, hsn_sac, gst_rate_bp, packaged_goods, return_days, buyer_types,
           required_documents, sort_order, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15) returning ${CATEGORY}`,
        [id, input.parentId, [...path, id], input.code, input.name, input.description ?? '', input.kind, input.hsnSac ?? null, input.gstRateBp ?? null,
          input.packagedGoods ?? false, input.returnDays ?? null, input.buyerTypes ?? ['retail', 'business', 'institution'], input.requiredDocuments ?? [], input.sortOrder ?? 0, actor.personId],
      ).catch((error) => { throw error.code === '23505' ? conflict(`Category code ${input.code} is already used.`) : error; });
      await this.audit.write(client, actor, meta, { action: 'catalogue.category.created', subjectType: 'catalogue.category', subjectId: id, detail: { code: input.code, name: input.name, kind: input.kind, parentId: input.parentId } });
      return rows[0];
    });
  }

  async updateCategory(actor: Actor, meta: RequestMeta, id: string, change: CategoryChange) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      const current = (await client.query(`select ${CATEGORY} from catalogue.categories c where id = $1 for update`, [id])).rows[0];
      if (!current) throw notFound('Category');
      if (current.version !== change.version) throw stale();
      if (change.status === 'retired' && current.status === 'active') {
        const busy = (await client.query(
          `select (select count(*) from catalogue.categories where parent_id = $1 and status = 'active') + (select count(*) from catalogue.items where category_id = $1 and status in ('draft', 'live', 'paused')) as n`, [id],
        )).rows[0].n;
        if (Number(busy) > 0) throw conflict('Retire or move its sub-categories and items first.');
      }
      const next = { ...current, ...Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined)) };
      const { rows } = await client.query(
        `update catalogue.categories set name = $2, description = $3, hsn_sac = $4, gst_rate_bp = $5, packaged_goods = $6, return_days = $7, buyer_types = $8,
                required_documents = $9, sort_order = $10, status = $11, version = version + 1, updated_at = now(), updated_by = $12 where id = $1 returning ${CATEGORY}`,
        [id, next.name, next.description, next.hsnSac, next.gstRateBp, next.packagedGoods, next.returnDays, next.buyerTypes, next.requiredDocuments, next.sortOrder, next.status, actor.personId],
      );
      const changed = Object.keys(change).filter((k) => k !== 'version' && JSON.stringify(current[k]) !== JSON.stringify(next[k]));
      await this.audit.write(client, actor, meta, { action: 'catalogue.category.updated', subjectType: 'catalogue.category', subjectId: id, detail: { changed, before: pick(current, changed), after: pick(next, changed) } });
      return rows[0];
    });
  }

  // ── attributes ────────────────────────────────────────────────────────────────────────────────────────────────
  async createAttribute(actor: Actor, meta: RequestMeta, categoryId: string, input: AttributeInput) {
    this.requireManage(actor);
    if (input.type === 'choice' && !(input.options ?? []).length) throw badRequest('A choice attribute needs its options.', [{ field: 'options', message: 'is required for a choice' }]);
    if (input.type !== 'choice' && (input.options ?? []).length) throw badRequest('Only a choice attribute has options.', [{ field: 'options', message: 'only for a choice' }]);
    return this.db.tx(async (client) => {
      const category = (await client.query(`select path from catalogue.categories where id = $1 for update`, [categoryId])).rows[0];
      if (!category) throw notFound('Category');
      // The code must be free up the tree (inherited) and down it (a sub-category would clash).
      const clash = (await client.query(
        `select c.name from catalogue.attributes a join catalogue.categories c on c.id = a.category_id
          where a.code = $1 and a.status = 'active' and (a.category_id = any($2::uuid[]) or $3 = any(c.path)) limit 1`,
        [input.code, category.path, categoryId],
      )).rows[0];
      if (clash) throw conflict(`Attribute ${input.code} already exists on ${clash.name}.`);
      const id = uuidv7();
      const { rows } = await client.query(
        `insert into catalogue.attributes (id, category_id, code, name, type, unit, options, required, shown, filter, variant, sort_order)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning ${ATTRIBUTE}`,
        [id, categoryId, input.code, input.name, input.type, input.unit ?? null, input.options ?? [], input.required ?? false, input.shown ?? true, input.filter ?? false, input.variant ?? false, input.sortOrder ?? 0],
      );
      await this.audit.write(client, actor, meta, { action: 'catalogue.attribute.created', subjectType: 'catalogue.category', subjectId: categoryId, detail: { code: input.code, type: input.type } });
      return rows[0];
    });
  }

  async updateAttribute(actor: Actor, meta: RequestMeta, id: string, change: AttributeChange) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      const current = (await client.query(`select ${ATTRIBUTE} from catalogue.attributes where id = $1 for update`, [id])).rows[0];
      if (!current) throw notFound('Attribute');
      if (current.version !== change.version) throw stale();
      const next = { ...current, ...Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined)) };
      if (current.type === 'choice' && !next.options.length) throw badRequest('A choice attribute needs its options.');
      if (current.type !== 'choice' && next.options.length) throw badRequest('Only a choice attribute has options.');
      const { rows } = await client.query(
        `update catalogue.attributes set name = $2, unit = $3, options = $4, required = $5, shown = $6, filter = $7, variant = $8, sort_order = $9, status = $10,
                version = version + 1, updated_at = now() where id = $1 returning ${ATTRIBUTE}`,
        [id, next.name, next.unit, next.options, next.required, next.shown, next.filter, next.variant, next.sortOrder, next.status],
      );
      const changed = Object.keys(change).filter((k) => k !== 'version' && JSON.stringify(current[k]) !== JSON.stringify(next[k]));
      await this.audit.write(client, actor, meta, { action: 'catalogue.attribute.updated', subjectType: 'catalogue.category', subjectId: current.categoryId, detail: { code: current.code, changed, before: pick(current, changed), after: pick(next, changed) } });
      return rows[0];
    });
  }

  // ── brands and skills: small reference lists ───────────────────────────────────────────────────────────────────
  async listReference(actor: Actor, table: 'brands' | 'skills') {
    this.requireRead(actor);
    const columns = table === 'brands'
      ? `id, code, name, authorised_sellers_only as "authorisedSellersOnly", owner_partner_id as "ownerPartnerId",
           (select coalesce(p.trade_name, p.legal_name) from partners.partners p where p.id = owner_partner_id) as "ownerPartnerName", status, version`
      : `id, code, name, description, status, version`;
    return { data: (await this.db.pool.query(`select ${columns} from catalogue.${table} order by status, name`)).rows };
  }

  async createReference(actor: Actor, meta: RequestMeta, table: 'brands' | 'skills', input: { code: string; name: string; description?: string; authorisedSellersOnly?: boolean; ownerPartnerId?: string | null }) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      const id = uuidv7();
      if (table === 'brands') {
        await this.checkBrandOwner(client, input.ownerPartnerId);
        await client.query(`insert into catalogue.brands (id, code, name, authorised_sellers_only, owner_partner_id) values ($1, $2, $3, $4, $5)`, [id, input.code, input.name, input.authorisedSellersOnly ?? false, input.ownerPartnerId ?? null])
          .catch((error) => { throw error.code === '23505' ? conflict(`Brand code ${input.code} is already used.`) : error; });
      } else {
        await client.query(`insert into catalogue.skills (id, code, name, description) values ($1, $2, $3, $4)`, [id, input.code, input.name, input.description ?? ''])
          .catch((error) => { throw error.code === '23505' ? conflict(`Skill code ${input.code} is already used.`) : error; });
      }
      await this.audit.write(client, actor, meta, { action: `catalogue.${table === 'brands' ? 'brand' : 'skill'}.created`, subjectType: `catalogue.${table === 'brands' ? 'brand' : 'skill'}`, subjectId: id, detail: input });
      return { id, ...input, status: 'active', version: 1 };
    });
  }

  /** A brand's owner must be a supplier partner that is not closed. */
  private async checkBrandOwner(db: Db, partnerId: string | null | undefined) {
    if (!partnerId) return;
    const partner = (await db.query(`select types, status from partners.partners where id = $1`, [partnerId])).rows[0];
    if (!partner || partner.status === 'closed') throw badRequest('No such open partner.');
    if (!partner.types.includes('supplier')) throw badRequest('A brand owner must be a supplier partner.', [{ field: 'ownerPartnerId', message: 'is not a supplier' }]);
  }

  async updateReference(actor: Actor, meta: RequestMeta, table: 'brands' | 'skills', id: string, change: { version: number; name?: string; description?: string; authorisedSellersOnly?: boolean; ownerPartnerId?: string | null; status?: 'active' | 'retired' }) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      const current = (await client.query(`select * from catalogue.${table} where id = $1 for update`, [id])).rows[0];
      if (!current) throw notFound(table === 'brands' ? 'Brand' : 'Skill');
      if (current.version !== change.version) throw stale();
      if (table === 'brands') {
        if (change.ownerPartnerId !== undefined) await this.checkBrandOwner(client, change.ownerPartnerId);
        await client.query(`update catalogue.brands set name = $2, authorised_sellers_only = $3, status = $4, owner_partner_id = $5, version = version + 1, updated_at = now() where id = $1`,
          [id, change.name ?? current.name, change.authorisedSellersOnly ?? current.authorised_sellers_only, change.status ?? current.status,
            change.ownerPartnerId !== undefined ? change.ownerPartnerId : current.owner_partner_id]);
      } else {
        await client.query(`update catalogue.skills set name = $2, description = $3, status = $4, version = version + 1, updated_at = now() where id = $1`,
          [id, change.name ?? current.name, change.description ?? current.description, change.status ?? current.status]);
      }
      await this.audit.write(client, actor, meta, { action: `catalogue.${table === 'brands' ? 'brand' : 'skill'}.updated`, subjectType: `catalogue.${table === 'brands' ? 'brand' : 'skill'}`, subjectId: id, detail: change });
      return { id, version: current.version + 1 };
    });
  }

  // ── items: products and services ───────────────────────────────────────────────────────────────────────────────
  async listItems(actor: Actor, filter: { kind?: string; categoryId?: string; status?: string; q?: string; review?: boolean; limit: number }) {
    this.requireRead(actor);
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => { params.push(value); where.push(sql.replaceAll('?', `$${params.length}`)); };
    if (filter.kind) add('i.kind = ?', filter.kind);
    if (filter.categoryId) add('? = any(c.path)', filter.categoryId);
    if (filter.status) add('i.status = ?', filter.status);
    if (filter.review) where.push(`i.draft_state = 'in_review'`);
    if (filter.q) add('(i.name ilike ? or i.code ilike ?)', `%${filter.q.replace(/[%_]/g, '')}%`);
    params.push(filter.limit);
    const { rows } = await this.db.pool.query(
      `select ${ITEM}, (select count(*)::int from catalogue.variants v where v.item_id = i.id and v.status = 'active') as "variantCount"
         from ${ITEM_FROM} ${where.length ? 'where ' + where.join(' and ') : ''} order by i.updated_at desc limit $${params.length}`,
      params,
    );
    return { data: rows };
  }

  async getItem(actor: Actor, id: string, db: Db = this.db.pool) {
    this.requireRead(actor);
    return this.loadItem(db, id);
  }

  private async loadItem(db: Db, id: string) {
    const item = (await db.query(`select ${ITEM}, i.content, i.draft from ${ITEM_FROM} where i.id = $1`, [id])).rows[0];
    if (!item) throw notFound('Item');
    const variants = (await db.query(
      `select id, code, name, attributes, barcode, mrp_paise as "mrpPaise", net_quantity::text as "netQuantity", net_unit as "netUnit", weight_grams as "weightGrams",
              length_mm as "lengthMm", width_mm as "widthMm", height_mm as "heightMm", duration_minutes as "durationMinutes", status
         from catalogue.variants where item_id = $1 order by status, sort_order, name`, [id],
    )).rows;
    const packs = (await db.query(
      `select p.id, p.variant_id as "variantId", p.code, p.name, p.units, p.buyer_types as "buyerTypes", p.min_qty as "minQty", p.max_qty as "maxQty", p.step_qty as "stepQty", p.status
         from catalogue.packs p join catalogue.variants v on v.id = p.variant_id where v.item_id = $1 order by p.status, p.units`, [id],
    )).rows;
    const addons = (await db.query(
      `select id, code, name, duration_minutes as "durationMinutes", part_variant_id as "partVariantId", status from catalogue.addons where item_id = $1 order by status, sort_order, name`, [id],
    )).rows;
    const live = {
      ...item.content, name: item.name, brandId: item.brandId,
      variants: variants.filter((v) => v.status === 'active').map((v) => ({ ...v, mrpPaise: v.mrpPaise === null ? null : Number(v.mrpPaise), packs: packs.filter((p) => p.variantId === v.id && p.status === 'active') })),
      addons: addons.filter((a) => a.status === 'active'),
    };
    const { content: _content, ...rest } = item;
    return { ...rest, live: item.version > 0 ? live : null, retired: { variants: variants.filter((v) => v.status === 'retired'), addons: addons.filter((a) => a.status === 'retired') } };
  }

  async createItem(actor: Actor, meta: RequestMeta, input: { kind: 'product' | 'service'; categoryId: string; code: string; name: string }) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      const category = (await client.query(`select kind, status from catalogue.categories where id = $1`, [input.categoryId])).rows[0];
      if (!category) throw notFound('Category');
      if (category.status !== 'active') throw badRequest('This category is retired.');
      if (category.kind !== 'both' && category.kind !== input.kind) throw badRequest(`This is a ${category.kind} category.`);
      const id = uuidv7();
      const { draft } = normaliseDraft(input.kind, { name: input.name, variants: [] });
      await client.query(
        `insert into catalogue.items (id, kind, category_id, code, name, draft, draft_state, created_by, updated_by) values ($1, $2, $3, $4, $5, $6, 'editing', $7, $7)`,
        [id, input.kind, input.categoryId, input.code, input.name, draft, actor.personId],
      ).catch((error) => { throw error.code === '23505' ? conflict(`Code ${input.code} is already used.`) : error; });
      await this.audit.write(client, actor, meta, { action: 'catalogue.item.created', subjectType: 'catalogue.item', subjectId: id, detail: input });
      return this.getItem(actor, id, client);
    });
  }

  /** Starts or replaces the working copy. A live item stays on sale unchanged until the draft is published. */
  async saveDraft(actor: Actor, meta: RequestMeta, id: string, raw: unknown, options: { categoryId?: string } = {}) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      const item = (await client.query(`select kind, category_id, draft_state from catalogue.items where id = $1 for update`, [id])).rows[0];
      if (!item) throw notFound('Item');
      if (item.draft_state === 'in_review') throw conflict('This draft is waiting for review. Withdraw it to change it.', 'in_review');
      const { draft, problems } = normaliseDraft(item.kind, raw);
      if (problems.length) throw badRequest('Some fields are invalid.', problems);
      await this.checkChildIds(client, id, draft);
      if (options.categoryId && options.categoryId !== item.category_id) {
        const category = (await client.query(`select kind, status from catalogue.categories where id = $1`, [options.categoryId])).rows[0];
        if (!category || category.status !== 'active') throw badRequest('No such active category.');
        if (category.kind !== 'both' && category.kind !== item.kind) throw badRequest(`That is a ${category.kind} category.`);
        await client.query(`update catalogue.items set category_id = $2 where id = $1`, [id, options.categoryId]);
      }
      await client.query(`update catalogue.items set draft = $2, draft_state = 'editing', updated_at = now(), updated_by = $3 where id = $1`, [id, draft, actor.personId]);
      await this.audit.write(client, actor, meta, { action: 'catalogue.item.draft_saved', subjectType: 'catalogue.item', subjectId: id, detail: { name: draft.name, variants: draft.variants.length } });
      return this.getItem(actor, id, client);
    });
  }

  /** Lists what still stops the draft from going live, without changing anything. */
  async checkDraft(actor: Actor, id: string) {
    this.requireRead(actor);
    const item = (await this.db.pool.query(`select kind, category_id, draft from catalogue.items where id = $1`, [id])).rows[0];
    if (!item) throw notFound('Item');
    if (!item.draft) return { ready: false, problems: [{ field: 'draft', message: 'There is no draft to publish.' }] };
    const problems = await this.problemsFor(this.db.pool, item.kind, item.category_id, normaliseDraft(item.kind, item.draft).draft);
    return { ready: problems.length === 0, problems };
  }

  /**
   * Submits the draft. A reviewer's own submission is published at once unless the second-person setting is on;
   * anyone else's waits in Approvals for someone holding catalogue:review.
   */
  async submit(actor: Actor, meta: RequestMeta, id: string) {
    this.requireManage(actor);
    const secondPerson = await this.settings.value<boolean>('catalogue.publish_second_person');
    return this.db.tx(async (client) => {
      const item = (await client.query(`select kind, category_id, code, name, draft, draft_state from catalogue.items where id = $1 for update`, [id])).rows[0];
      if (!item) throw notFound('Item');
      if (!item.draft) throw badRequest('There is no draft to publish.');
      if (item.draft_state === 'in_review') throw conflict('This draft is already waiting for review.', 'in_review');
      const draft = normaliseDraft(item.kind, item.draft).draft;
      const problems = await this.problemsFor(client, item.kind, item.category_id, draft);
      if (problems.length) throw badRequest('This draft is not complete yet.', problems);
      if (this.access.can(actor, 'catalogue:review', PLATFORM) && !secondPerson) {
        return { published: true, item: await this.publish(client, actor, meta, id, draft, {}) };
      }
      const request = await this.approvals.create(client, actor, meta, {
        kind: 'catalogue.item.publish', summary: `Publish ${item.kind} ${draft.name} (${item.code})`, payload: { itemId: id, draft },
        scopeNodeId: null, requiredPermission: 'catalogue:review',
      });
      await client.query(`update catalogue.items set draft_state = 'in_review', approval_id = $2, updated_at = now() where id = $1`, [id, request.approvalId]);
      return { published: false, ...request };
    });
  }

  /** Takes a submitted draft back for editing (the review request is cancelled when the caller made it). */
  async withdraw(actor: Actor, meta: RequestMeta, id: string) {
    this.requireManage(actor);
    const approvalId = await this.db.tx(async (client) => {
      const item = (await client.query(`select draft_state, approval_id from catalogue.items where id = $1 for update`, [id])).rows[0];
      if (!item) throw notFound('Item');
      if (item.draft_state !== 'in_review') throw conflict('This draft is not waiting for review.');
      await client.query(`update catalogue.items set draft_state = 'editing', approval_id = null, updated_at = now() where id = $1`, [id]);
      await this.audit.write(client, actor, meta, { action: 'catalogue.item.withdrawn', subjectType: 'catalogue.item', subjectId: id, detail: { approvalId: item.approval_id } });
      return item.approval_id as string;
    });
    await this.approvals.cancel(actor, meta, approvalId).catch(() => undefined); // someone else's request: the applier refuses it
    return { withdrawn: true };
  }

  async discardDraft(actor: Actor, meta: RequestMeta, id: string) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      const item = (await client.query(`select version, draft_state from catalogue.items where id = $1 for update`, [id])).rows[0];
      if (!item) throw notFound('Item');
      if (item.draft_state === 'in_review') throw conflict('Withdraw the draft from review first.', 'in_review');
      if (item.version === 0) throw badRequest('This item was never published; retire it instead of discarding its only draft.');
      await client.query(`update catalogue.items set draft = null, draft_state = null, updated_at = now() where id = $1`, [id]);
      await this.audit.write(client, actor, meta, { action: 'catalogue.item.draft_discarded', subjectType: 'catalogue.item', subjectId: id, detail: {} });
      return { discarded: true };
    });
  }

  /** Pause, resume or retire an item (pausing and retiring take it off sale everywhere at once). */
  async setStatus(actor: Actor, meta: RequestMeta, id: string, status: 'live' | 'paused' | 'retired') {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      const item = (await client.query(`select status, version, draft_state from catalogue.items where id = $1 for update`, [id])).rows[0];
      if (!item) throw notFound('Item');
      if (status === 'live' && item.version === 0) throw badRequest('Publish it first.');
      if (item.status === 'retired' && status !== 'retired') throw conflict('A retired item cannot come back; create a new one.');
      if (status === 'retired' && item.draft_state === 'in_review') throw conflict('Withdraw the draft from review first.', 'in_review');
      await client.query(`update catalogue.items set status = $2, draft = case when $2 = 'retired' then null else draft end,
                            draft_state = case when $2 = 'retired' then null else draft_state end, updated_at = now(), updated_by = $3 where id = $1`, [id, status, actor.personId]);
      await this.audit.write(client, actor, meta, { action: `catalogue.item.${status === 'live' ? 'resumed' : status}`, subjectType: 'catalogue.item', subjectId: id, detail: { from: item.status } });
      return { id, status };
    });
  }

  private async problemsFor(db: Db, kind: 'product' | 'service', categoryId: string, draft: Draft) {
    const category = (await db.query(
      `select kind, hsn_sac as "hsnSac", gst_rate_bp as "gstRateBp", packaged_goods as "packagedGoods", buyer_types as "buyerTypes", path, status from catalogue.categories where id = $1`, [categoryId],
    )).rows[0] as CategoryFacts & { path: string[]; status: string };
    const problems = [];
    if (category.status !== 'active') problems.push({ field: 'categoryId', message: 'the category is retired' });
    // The nearest category with a tax code or rate supplies it. A packaged-goods category makes every category below it packaged goods too.
    const chain = (await db.query(`select hsn_sac, gst_rate_bp, packaged_goods from catalogue.categories where id = any($1::uuid[]) order by array_length(path, 1) desc`, [category.path])).rows;
    category.hsnSac = chain.find((c) => c.hsn_sac)?.hsn_sac ?? null;
    category.gstRateBp = chain.find((c) => c.gst_rate_bp !== null)?.gst_rate_bp ?? null;
    category.packagedGoods = chain.some((c) => c.packaged_goods);
    const attributes = (await db.query<AttributeDef>(
      `select code, name, type, options, required, variant from catalogue.attributes where category_id = any($1::uuid[]) and status = 'active'`, [category.path],
    )).rows;
    const skills = new Set((await db.query(`select code from catalogue.skills where status = 'active'`)).rows.map((r) => r.code as string));
    const wanted = [...(draft.service?.parts.map((p) => p.variantId) ?? []), ...draft.addons.map((a) => a.partVariantId).filter((x): x is string => !!x)];
    const variantIds = new Set(wanted.length ? (await db.query(
      `select v.id from catalogue.variants v join catalogue.items i on i.id = v.item_id where v.id = any($1::uuid[]) and v.status = 'active' and i.kind = 'product' and i.status <> 'retired'`, [wanted],
    )).rows.map((r) => r.id as string) : []);
    if (draft.brandId) {
      const brand = (await db.query(`select status from catalogue.brands where id = $1`, [draft.brandId])).rows[0];
      if (!brand || brand.status !== 'active') problems.push({ field: 'brandId', message: 'is not an active brand' });
    }
    return [...problems, ...publishProblems(kind, draft, category, attributes, { skills, variantIds })];
  }

  /** Child ids in a draft must be new or already belong to this item, so one item cannot take over another's variants. */
  private async checkChildIds(client: PoolClient, itemId: string, draft: Draft) {
    const variantIds = draft.variants.map((v) => v.id);
    const packIds = draft.variants.flatMap((v) => v.packs.map((p) => p.id));
    const addonIds = draft.addons.map((a) => a.id);
    const foreign = (await client.query(
      `select id from catalogue.variants where id = any($1::uuid[]) and item_id <> $4
       union all select p.id from catalogue.packs p join catalogue.variants v on v.id = p.variant_id where p.id = any($2::uuid[]) and v.item_id <> $4
       union all select id from catalogue.addons where id = any($3::uuid[]) and item_id <> $4`,
      [variantIds, packIds, addonIds, itemId],
    )).rows;
    if (foreign.length) throw badRequest('The draft refers to variants, packs or add-ons of another item.');
    const all = [...variantIds, ...packIds, ...addonIds];
    if (new Set(all).size !== all.length) throw badRequest('The draft uses the same id twice.');
  }

  /** Writes a complete draft as the live version: children by id, missing ones retired, never deleted. */
  private async publish(client: PoolClient, actor: AnyActor, meta: RequestMeta, id: string, draft: Draft, extra: Record<string, unknown>) {
    await this.checkChildIds(client, id, draft);
    const variantIds = draft.variants.map((v) => v.id);
    const packIds = draft.variants.flatMap((v) => v.packs.map((p) => p.id));
    // Retire first, so a new child may reuse the code of one that left.
    await client.query(`update catalogue.packs p set status = 'retired' from catalogue.variants v where v.id = p.variant_id and v.item_id = $1 and not (p.id = any($2::uuid[]))`, [id, packIds]);
    await client.query(`update catalogue.variants set status = 'retired' where item_id = $1 and not (id = any($2::uuid[]))`, [id, variantIds]);
    await client.query(`update catalogue.addons set status = 'retired' where item_id = $1 and not (id = any($2::uuid[]))`, [id, draft.addons.map((a) => a.id)]);
    for (const [i, v] of draft.variants.entries()) {
      await client.query(
        `insert into catalogue.variants (id, item_id, code, name, attributes, barcode, mrp_paise, net_quantity, net_unit, weight_grams, length_mm, width_mm, height_mm, duration_minutes, sort_order, status)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'active')
         on conflict (id) do update set code = excluded.code, name = excluded.name, attributes = excluded.attributes, barcode = excluded.barcode, mrp_paise = excluded.mrp_paise,
           net_quantity = excluded.net_quantity, net_unit = excluded.net_unit, weight_grams = excluded.weight_grams, length_mm = excluded.length_mm, width_mm = excluded.width_mm,
           height_mm = excluded.height_mm, duration_minutes = excluded.duration_minutes, sort_order = excluded.sort_order, status = 'active'`,
        [v.id, id, v.code, v.name, v.attributes, v.barcode, v.mrpPaise, v.netQuantity, v.netUnit, v.weightGrams, v.lengthMm, v.widthMm, v.heightMm, v.durationMinutes, i],
      ).catch(uniqueCode('variant'));
      for (const p of v.packs) {
        await client.query(
          `insert into catalogue.packs (id, variant_id, code, name, units, buyer_types, min_qty, max_qty, step_qty, status) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active')
           on conflict (id) do update set variant_id = excluded.variant_id, code = excluded.code, name = excluded.name, units = excluded.units, buyer_types = excluded.buyer_types, min_qty = excluded.min_qty,
             max_qty = excluded.max_qty, step_qty = excluded.step_qty, status = 'active'`,
          [p.id, v.id, p.code, p.name, p.units, p.buyerTypes, p.minQty, p.maxQty, p.stepQty],
        ).catch(uniqueCode('pack'));
      }
    }
    for (const [i, a] of draft.addons.entries()) {
      await client.query(
        `insert into catalogue.addons (id, item_id, code, name, duration_minutes, part_variant_id, sort_order, status) values ($1, $2, $3, $4, $5, $6, $7, 'active')
         on conflict (id) do update set code = excluded.code, name = excluded.name, duration_minutes = excluded.duration_minutes, part_variant_id = excluded.part_variant_id,
           sort_order = excluded.sort_order, status = 'active'`,
        [a.id, id, a.code, a.name, a.durationMinutes, a.partVariantId, i],
      ).catch(uniqueCode('add-on'));
    }
    const { variants: _v, addons: _a, name, brandId, ...content } = draft;
    const by = 'personId' in actor ? actor.personId : null;
    const { rows } = await client.query(
      `update catalogue.items set name = $2, brand_id = $3, content = $4, draft = null, draft_state = null, approval_id = null, version = version + 1,
              status = case when status = 'draft' then 'live' else status end, published_at = now(), published_by = $5, updated_at = now(), updated_by = coalesce($5, updated_by)
        where id = $1 returning version, status`,
      [id, name, brandId, content, by],
    );
    await this.audit.write(client, actor, meta, { action: 'catalogue.item.published', subjectType: 'catalogue.item', subjectId: id, detail: { version: rows[0].version, name, variants: draft.variants.length, ...extra } });
    return { id, version: rows[0].version, status: rows[0].status };
  }

  // ── bulk imports (the imports module calls these inside its own transaction, after its own permission check) ──
  /** Items by code, with what an import needs to know about each. */
  async importTargets(db: Db, codes: readonly string[]) {
    const rows = (await db.query(`select id, code, kind, category_id as "categoryId", status, version, draft_state as "draftState" from catalogue.items where code = any($1::text[])`, [codes])).rows;
    return new Map(rows.map((r) => [r.code as string, r as { id: string; code: string; kind: 'product' | 'service'; categoryId: string; status: string; version: number; draftState: string | null }]));
  }

  /** The live listing of an item as a draft (ids of variants and packs kept), or null if it was never published. */
  async liveDraft(db: Db, id: string): Promise<Draft | null> {
    const item = await this.loadItem(db, id);
    return item.live ? normaliseDraft(item.kind, item.live).draft : null;
  }

  /** The attributes a category's items carry (its own and every parent's). */
  async categoryAttributes(db: Db, categoryId: string) {
    const category = (await db.query(`select path, kind, status from catalogue.categories where id = $1`, [categoryId])).rows[0];
    if (!category) return null;
    const attributes = (await db.query<AttributeDef>(
      `select a.code, a.name, a.type, a.options, a.required, a.variant from catalogue.attributes a join catalogue.categories c on c.id = a.category_id
        where a.category_id = any($1::uuid[]) and a.status = 'active' order by array_length(c.path, 1), a.sort_order, a.code`, [category.path])).rows;
    return { kind: category.kind as string, status: category.status as string, attributes };
  }

  /** Creates the item when new, then publishes a complete draft; returns the problems instead when it is not complete. */
  async importPublish(client: PoolClient, actor: AnyActor, meta: RequestMeta, input: { itemId: string | null; categoryId: string; code: string; draft: Draft; extra: Record<string, unknown> }):
    Promise<{ problems: Array<{ field: string; message: string }> } | { id: string; version: number; created: boolean }> {
    let id = input.itemId;
    let kind: 'product' | 'service' = 'product';
    let categoryId = input.categoryId;
    if (id) {
      const item = (await client.query(`select kind, category_id from catalogue.items where id = $1 for update`, [id])).rows[0];
      kind = item.kind; categoryId = item.category_id;
    }
    const problems = await this.problemsFor(client, kind, categoryId, input.draft);
    if (problems.length) return { problems };
    const created = !id;
    if (!id) {
      id = uuidv7();
      const by = 'personId' in actor ? actor.personId : null;
      await client.query(`insert into catalogue.items (id, kind, category_id, code, name, created_by, updated_by) values ($1, 'product', $2, $3, $4, $5, $5)`, [id, categoryId, input.code, input.draft.name || input.code, by]);
      await this.audit.write(client, actor, meta, { action: 'catalogue.item.created', subjectType: 'catalogue.item', subjectId: id, detail: { kind: 'product', categoryId, code: input.code, ...input.extra } });
    }
    const published = await this.publish(client, actor, meta, id, input.draft, input.extra);
    return { id, version: published.version, created };
  }

  /** Undoes one item of an import: retires an item it added, or republishes what was live before it updated one. */
  async importRevert(client: PoolClient, actor: AnyActor, meta: RequestMeta, input: { itemId: string; action: 'added' | 'updated'; before: Draft | null; after: Draft | null; afterVersion: number; extra: Record<string, unknown> }): Promise<string | null> {
    const item = (await client.query(`select code, status, version, draft_state from catalogue.items where id = $1 for update`, [input.itemId])).rows[0];
    if (!item) return 'it no longer exists';
    if (item.draft_state) return `${item.code} has a draft in progress`;
    // Published again since: still fine if what is live is exactly what the import left (a later import was reverted).
    if (item.version !== input.afterVersion && (!input.after || stableJson(await this.liveDraft(client, input.itemId)) !== stableJson(input.after))) {
      return `${item.code} was changed and published again after the import`;
    }
    if (input.action === 'added') {
      if (item.status === 'retired') return null;
      await client.query(`update catalogue.items set status = 'retired', updated_at = now() where id = $1`, [input.itemId]);
      await this.audit.write(client, actor, meta, { action: 'catalogue.item.retired', subjectType: 'catalogue.item', subjectId: input.itemId, detail: { from: item.status, ...input.extra } });
      return null;
    }
    if (!input.before) return `${item.code} has nothing to go back to`;
    await this.publish(client, actor, meta, input.itemId, input.before, input.extra);
    return null;
  }

  // ── availability by place ───────────────────────────────────────────────────────────────────────────────────────
  /** Switches set at one place (or the whole platform), the latest per subject, with names. */
  async listSwitches(actor: Actor, nodeId: string | null) {
    this.requireRead(actor);
    const { rows } = await this.db.pool.query(
      `select distinct on (a.subject_type, a.subject_id) a.id, a.subject_type as "subjectType", a.subject_id as "subjectId", a.kind, a.buyer_types as "buyerTypes",
              a.valid_from as "validFrom", a.valid_to as "validTo", a.note, a.created_at as "createdAt", p.name as "changedBy",
              coalesce(c.name, i.name) as "subjectName", coalesce(c.code, i.code) as "subjectCode"
         from catalogue.availability a left join catalogue.categories c on a.subject_type = 'category' and c.id = a.subject_id
         left join catalogue.items i on a.subject_type = 'item' and i.id = a.subject_id left join identity.persons p on p.id = a.created_by
        where a.node_id is not distinct from $1 order by a.subject_type, a.subject_id, a.created_at desc`,
      [nodeId],
    );
    return { nodeId, data: rows.filter((r) => r.kind !== 'inherit') };
  }

  async setSwitch(actor: Actor, meta: RequestMeta, input: SwitchInput) {
    return this.db.tx(async (client) => {
      await this.access.require(actor, 'catalogue:availability', input.nodeId, client);
      const table = input.subjectType === 'category' ? 'catalogue.categories' : 'catalogue.items';
      const subject = (await client.query(`select name from ${table} where id = $1`, [input.subjectId])).rows[0];
      if (!subject) throw notFound(input.subjectType === 'category' ? 'Category' : 'Item');
      if (input.nodeId) {
        const level = (await client.query(`select level from geography.nodes where id = $1`, [input.nodeId])).rows[0]?.level;
        if (level === 'centre') throw badRequest('Switch availability for a state, city or area; centres follow their areas.');
      }
      const id = uuidv7();
      await client.query(
        `insert into catalogue.availability (id, subject_type, subject_id, node_id, kind, buyer_types, valid_from, valid_to, note, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [id, input.subjectType, input.subjectId, input.nodeId, input.kind, input.buyerTypes ?? null, input.validFrom ?? null, input.validTo ?? null, input.note ?? null, actor.personId],
      );
      await this.audit.write(client, actor, meta, {
        action: 'catalogue.availability.switched', subjectType: `catalogue.${input.subjectType}`, subjectId: input.subjectId, scopeNodeId: input.nodeId,
        detail: { name: subject.name, kind: input.kind, buyerTypes: input.buyerTypes ?? null, validFrom: input.validFrom ?? null, validTo: input.validTo ?? null, note: input.note ?? null },
      });
      return { id, ...input };
    });
  }

  /** Whether an item may be offered at a place, for a buyer type, and every reason behind the answer. */
  async explain(actor: Actor, itemId: string, nodeId: string, buyerType?: BuyerType) {
    this.requireRead(actor);
    return this.availability(itemId, nodeId, buyerType);
  }

  /** The availability answer without a permission check, for other modules that already checked theirs (pricing). */
  async availability(itemId: string, nodeId: string, buyerType?: BuyerType) {
    const target = await this.access.target(nodeId);
    const item = (await this.db.pool.query(`select i.id, i.name, i.status, i.kind, c.path, c.buyer_types from catalogue.items i join catalogue.categories c on c.id = i.category_id where i.id = $1`, [itemId])).rows[0];
    if (!item) throw notFound('Item');
    const categories = (await this.db.pool.query(`select id, name, status from catalogue.categories where id = any($1::uuid[]) order by array_length(path, 1)`, [item.path])).rows;
    const chain: Subject[] = [...categories.map((c) => ({ id: c.id, type: 'category' as const, name: c.name })), { id: item.id, type: 'item', name: item.name }];
    const switches = (await this.db.pool.query(
      `select subject_id as "subjectId", node_id as "nodeId", kind, buyer_types as "buyerTypes", valid_from as "validFrom", valid_to as "validTo", created_at as "createdAt"
         from catalogue.availability where subject_id = any($1::uuid[]) and (node_id is null or node_id = any($2::uuid[]))`,
      [chain.map((s) => s.id), target.path],
    )).rows as Switch[];
    const result = decide(chain, target.path, switches);
    const names = new Map((await this.db.pool.query(`select id, name, level from geography.nodes where id = any($1::uuid[])`, [target.path])).rows.map((n) => [n.id, `${n.name} (${n.level})`]));
    const reasons: string[] = [];
    if (item.status !== 'live') reasons.push(`The item is ${item.status}${item.status === 'draft' ? ' (never published)' : ''}.`);
    for (const c of categories) if (c.status !== 'active') reasons.push(`Category ${c.name} is retired.`);
    const off = result.decisions.find((d) => d.state === 'off');
    if (off) reasons.push(`${off.subject.type === 'item' ? 'The item' : `Category ${off.subject.name}`} is switched off at ${off.nodeId ? names.get(off.nodeId) : 'the whole platform'}.`);
    if (!result.decisions.some((d) => d.state === 'on')) reasons.push('Nothing switches it on here: switch on its category or the item for this place or a place above it.');
    const allowedTypes = result.buyerTypes.filter((t) => (item.buyer_types as string[]).includes(t));
    if (buyerType && !allowedTypes.includes(buyerType) && !off && result.available) reasons.push(`It is not offered to ${buyerType} buyers here.`);
    // The fourth switch: a verified partner offers it here (setting, switched on per city once partners are onboarded).
    const offers = await this.partners.offersAt(this.db.pool, itemId, nodeId);
    const needsOffer = await this.settings.value<boolean>('availability.needs_partner_offer', nodeId);
    const offered = !needsOffer || offers.eligible.length > 0;
    if (!offered) {
      reasons.push('No active, verified partner offers it here (setting availability.needs_partner_offer is on).');
      for (const b of offers.blocked) reasons.push(`Offer from ${b.partnerName} cannot sell here: ${b.reasons.join('; ')}.`);
    }
    const available = item.status === 'live' && categories.every((c) => c.status === 'active') && result.available && allowedTypes.length > 0 && (!buyerType || allowedTypes.includes(buyerType)) && offered;
    return {
      itemId, nodeId, buyerType: buyerType ?? null, available, buyerTypes: available ? allowedTypes : [], reasons,
      offers: { required: needsOffer, eligible: offers.eligible.map((o) => ({ partnerId: o.partnerId, partnerName: o.partnerName })), blocked: offers.blocked },
      decisions: result.decisions.map((d) => ({ subjectType: d.subject.type, subjectId: d.subject.id, name: d.subject.name, state: d.state, decidedAt: d.state === 'none' ? null : (d.nodeId ? names.get(d.nodeId) : 'Whole platform'), buyerTypes: d.buyerTypes })),
    };
  }

  /** Items and categories matching a search, for the console's global search. */
  async search(actor: Actor, q: string) {
    if (!this.access.holdsAnywhere(actor, 'catalogue:read')) return [];
    const { rows } = await this.db.pool.query(
      `select i.id, i.kind, i.code, i.name, i.status from catalogue.items i where i.name ilike $1 or i.code ilike $1 order by i.name limit 8`,
      [`%${q.replace(/[%_]/g, '')}%`],
    );
    return rows;
  }
}

function pick(row: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(keys.map((k) => [k, row[k]]));
}

function uniqueCode(what: string) {
  return (error: { code?: string }) => { throw error.code === '23505' ? conflict(`Two active ${what}s of this item use the same code.`) : error; };
}
