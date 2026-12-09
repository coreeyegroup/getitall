/**
 * Partners module: suppliers, distributors, service companies, individual professionals and centres; their file
 * verified part by part, agreements, staff, approved categories, coverage, and offers on catalogue items.
 *
 * Why it exists: "a partner can sell or serve only after each part of their file is verified by someone other than
 *   the person who entered it", and a buyer sees the best offer for their area from verified partners (Phase 2
 *   specification, "Partners" and "Availability by area and partner offers"). It carries over the 0.16 rules: verify
 *   each part against a document; hold payouts after a bank change.
 * Purpose: add a partner in a place (types open per place by setting); enter business details, PAN, GSTIN, Udyam,
 *   a bank account (sealed, last four shown) and documents with expiry; verify or reject each part with a reason, by
 *   someone other than who entered it; publish agreement versions per type and record acceptance (version, time,
 *   IP); add partner staff; approve categories once their licences are verified; record coverage; activate through a
 *   second person; let partner staff see their own file and keep their documents, coverage and offers; answer which
 *   offers may sell an item in a place and why the others may not (`offersAt`).
 * Must never: let the person who entered a part verify it, activate a partner without a second person, store a bank
 *   account number unsealed or show it, let an expired or unverified licence count, or show a partner's file to
 *   anyone outside its place scope who is not its own staff.
 * Dependencies: core (db, access, errors), audit, approvals, settings, identity/totp (sealing), ./rules, ../pricing/rules
 *   (GSTIN), academy (skills a service needs). Consumers: partners.controller, catalogue (availability), pricing (offers in the price answer).
 */
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import type { RuntimeEnv } from '@getitall/env';
import { PLATFORM } from '@getitall/permissions';
import type { Actor, RequestMeta } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService, type Db } from '../core/db.service';
import { badRequest, conflict, forbidden, notFound, stale, unavailable } from '../core/errors';
import { AuditService } from '../audit/audit.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { SettingsService } from '../settings/settings.service';
import { encrypt } from '../identity/totp';
import { RUNTIME_ENV } from '../tokens';
import { gstinValid } from '../pricing/rules';
import { AcademyService } from '../academy/academy.service';
import {
  accountNumberProblem, coverageDepth, docLabel, documentProblem, PARTNER_TYPES, readinessProblems, splitCodes, TYPE_LABEL, TYPE_SETTING, typeFits,
  type DocumentFact, type PartnerType,
} from './rules';

export const CONSTITUTIONS = ['individual', 'proprietor', 'partnership', 'llp', 'company', 'trust_society', 'other'] as const;
export const STAFF_ROLES = ['owner', 'catalogue_manager', 'accounts', 'technician'] as const;
export const PARTS = ['business', 'tax_id', 'bank_account', 'document', 'category'] as const;
export type Part = (typeof PARTS)[number];

export interface PartnerInput {
  legalName: string; tradeName?: string | null; constitution: (typeof CONSTITUTIONS)[number]; types: PartnerType[]; homeNodeId: string;
  phone?: string | null; email?: string | null; address?: string | null; pincode?: string | null;
}
export type PartnerChange = Partial<Omit<PartnerInput, 'homeNodeId'>> & { version: number };
export interface DocumentInput { docType: string; categoryId?: string | null; brandId?: string | null; number?: string | null; issuedOn?: string | null; expiresOn?: string | null; fileUrl?: string | null; note?: string | null }
export interface OfferInput { itemId: string; nodeId?: string | null; priceListId?: string | null; minOrderQty?: number; leadTimeHours?: number | null; note?: string | null }
export type OfferChange = { version: number; priceListId?: string | null; minOrderQty?: number; leadTimeHours?: number | null; note?: string | null; status?: 'active' | 'paused' | 'retired' };

export interface EligibleOffer {
  offerId: string; partnerId: string; partnerName: string; partnerNumber: string; priceListId: string | null; minOrderQty: number; leadTimeHours: number | null; depth: number; createdAt: Date;
}

const PARTNER = `p.id, p.number, p.legal_name as "legalName", p.trade_name as "tradeName", p.constitution, p.types, p.home_node_id as "homeNodeId", n.name as "homeNodeName",
  n.path as "homePath", p.phone, p.email, p.address, p.pincode, p.status, p.status_reason as "statusReason", p.check_status as "checkStatus", p.check_reason as "checkReason",
  p.entered_by as "enteredBy", p.checked_at as "checkedAt", (select r.id from approvals.requests r where r.id = p.approval_id and r.status = 'pending') as "approvalId",
  p.activated_at as "activatedAt", p.payout_hold as "payoutHold", p.payout_hold_reason as "payoutHoldReason", p.version, p.created_at as "createdAt", p.updated_at as "updatedAt"`;
const CHECK = `check_status as "checkStatus", check_reason as "checkReason", entered_by as "enteredBy", checked_at as "checkedAt"`;

/** Today's date in India (documents expire by the calendar day there). */
export const indiaToday = (at = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

@Injectable()
export class PartnersService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly settings: SettingsService,
    @Inject(RUNTIME_ENV) private readonly env: RuntimeEnv,
    private readonly academy: AcademyService,
  ) {}

  onModuleInit(): void {
    this.approvals.register('partners.partner.activate', async (client, request, checker, meta) => {
      const p = request.payload as { partnerId: string; note: string };
      const partner = await this.load(client, p.partnerId, true);
      if (partner.status !== 'applicant' || partner.approvalId !== request.id) throw conflict('This partner changed after activation was requested.');
      const problems = await this.readiness(client, partner);
      if (problems.length) throw conflict(`The partner is no longer ready: ${problems.join(' ')}`);
      await client.query(
        `update partners.partners set status = 'active', approval_id = null, status_reason = $2, activated_by = $3, activated_at = now(), version = version + 1, updated_at = now(), updated_by = $3 where id = $1`,
        [p.partnerId, p.note, checker.personId],
      );
      await this.audit.write(client, checker, meta, { action: 'partners.partner.activated', subjectType: 'partners.partner', subjectId: p.partnerId, scopeNodeId: partner.homeNodeId, detail: { name: partner.legalName, note: p.note, makerId: request.makerId } });
      return { id: p.partnerId, status: 'active' };
    });
  }

  // ── access ────────────────────────────────────────────────────────────────────────────────────────────────────
  private async load(db: Db, id: string, lock = false) {
    const row = (await db.query(`select ${PARTNER} from partners.partners p join geography.nodes n on n.id = p.home_node_id where p.id = $1 ${lock ? 'for update of p' : ''}`, [id])).rows[0];
    if (!row) throw notFound('Partner');
    return row;
  }

  private async staffRoles(db: Db, partnerId: string, personId: string): Promise<string[]> {
    return (await db.query(`select role from partners.staff where partner_id = $1 and person_id = $2 and status = 'active'`, [partnerId, personId])).rows.map((r) => r.role);
  }

  /**
   * Core Eye staff holding `permission` over the partner's place, or — when `roles` is given — the partner's own
   * staff with one of those roles (an empty list: any role). Returns who is acting.
   */
  private async authorise(db: Db, actor: Actor, partner: { id: string; homePath: string[] }, permission: string, roles: readonly string[] | null): Promise<'staff' | 'partner'> {
    if (this.access.can(actor, permission, { path: partner.homePath })) return 'staff';
    if (roles) {
      const mine = await this.staffRoles(db, partner.id, actor.personId);
      if (mine.some((r) => roles.length === 0 || roles.includes(r))) return 'partner';
    }
    throw forbidden();
  }

  private async openTypes(db: Db, types: readonly string[], nodeId: string) {
    for (const t of types) {
      if (!(await this.settings.value<boolean>(TYPE_SETTING[t as PartnerType], nodeId, db))) throw badRequest(`${TYPE_LABEL[t as PartnerType]} partners are not open for applications at this place (setting ${TYPE_SETTING[t as PartnerType]}).`);
    }
  }

  // ── partners ──────────────────────────────────────────────────────────────────────────────────────────────────
  async list(actor: Actor, filter: { status?: string; type?: string; q?: string; limit: number }) {
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => { params.push(value); where.push(sql.replaceAll('?', `$${params.length}`)); };
    if (filter.status) add('p.status = ?', filter.status);
    if (filter.type) add('? = any(p.types)', filter.type);
    if (filter.q) add(`(p.legal_name ilike ? or coalesce(p.trade_name, '') ilike ? or p.number ilike ? or exists (select 1 from partners.tax_ids t where t.partner_id = p.id and t.removed_at is null and t.value ilike ?))`, `%${filter.q.replace(/[%_]/g, '')}%`);
    const { rows } = await this.db.pool.query(
      `select ${PARTNER},
              (select count(*)::int from partners.offers o where o.partner_id = p.id and o.status = 'active') as "offerCount",
              (select count(*)::int from partners.documents d where d.partner_id = p.id and d.removed_at is null and d.check_status = 'pending')
                + (select count(*)::int from partners.tax_ids t where t.partner_id = p.id and t.removed_at is null and t.check_status = 'pending')
                + (select count(*)::int from partners.bank_accounts b where b.partner_id = p.id and b.current and b.check_status = 'pending')
                + (select count(*)::int from partners.categories c where c.partner_id = p.id and c.status = 'requested')
                + (case when p.check_status = 'pending' then 1 else 0 end) as "pendingChecks"
         from partners.partners p join geography.nodes n on n.id = p.home_node_id ${where.length ? 'where ' + where.join(' and ') : ''}
        order by p.updated_at desc limit 2000`, params,
    );
    return { data: rows.filter((r) => this.access.can(actor, 'partners:read', { path: r.homePath })).slice(0, filter.limit).map(({ homePath: _p, ...r }) => r) };
  }

  /** The partners the caller works for (the partner workspace). */
  async mine(actor: Actor) {
    const { rows } = await this.db.pool.query(
      `select p.id, p.number, p.legal_name as "legalName", p.trade_name as "tradeName", p.status, p.types, array_agg(s.role order by s.role) as roles
         from partners.staff s join partners.partners p on p.id = s.partner_id where s.person_id = $1 and s.status = 'active'
        group by p.id order by p.legal_name`, [actor.personId]);
    return { data: rows };
  }

  async get(actor: Actor, id: string, db: Db = this.db.pool) {
    const partner = await this.load(db, id);
    const as = await this.authorise(db, actor, partner, 'partners:read', []);
    const [taxIds, bank, documents, staff, categories, coverage, offers, agreements, verifications] = await Promise.all([
      db.query(`select id, kind, value, ${CHECK} from partners.tax_ids where partner_id = $1 and removed_at is null order by kind, created_at`, [id]),
      db.query(`select id, holder_name as "holderName", ifsc, account_last4 as "accountLast4", method, current, ${CHECK}, created_at as "createdAt" from partners.bank_accounts where partner_id = $1 order by created_at desc limit 5`, [id]),
      db.query(`select d.id, d.doc_type as "docType", d.category_id as "categoryId", c.name as "categoryName", d.brand_id as "brandId", b.name as "brandName", d.number,
                       d.issued_on::text as "issuedOn", d.expires_on::text as "expiresOn", d.file_url as "fileUrl", d.note, ${CHECK.replace(/(check_status|check_reason|entered_by|checked_at)/g, 'd.$1')}
                  from partners.documents d left join catalogue.categories c on c.id = d.category_id left join catalogue.brands b on b.id = d.brand_id
                 where d.partner_id = $1 and d.removed_at is null order by d.doc_type, d.created_at`, [id]),
      db.query(`select s.id, s.person_id as "personId", pe.name as "personName", s.role, s.created_at as "createdAt" from partners.staff s join identity.persons pe on pe.id = s.person_id
                 where s.partner_id = $1 and s.status = 'active' order by pe.name, s.role`, [id]),
      db.query(`select pc.id, pc.category_id as "categoryId", c.name as "categoryName", c.required_documents as "requiredDocuments", pc.status, pc.reason, pc.requested_by as "requestedBy", pc.decided_at as "decidedAt"
                  from partners.categories pc join catalogue.categories c on c.id = pc.category_id where pc.partner_id = $1 and pc.status <> 'removed' order by c.name`, [id]),
      db.query(`select cv.id, cv.node_id as "nodeId", n.name as "nodeName", n.level as "nodeLevel", cv.pincodes from partners.coverage cv join geography.nodes n on n.id = cv.node_id
                 where cv.partner_id = $1 and cv.status = 'active' order by n.name`, [id]),
      db.query(`select o.id, o.item_id as "itemId", i.name as "itemName", i.kind as "itemKind", o.node_id as "nodeId", n.name as "nodeName", o.price_list_id as "priceListId", l.name as "priceListName",
                       o.min_order_qty as "minOrderQty", o.lead_time_hours as "leadTimeHours", o.note, o.status, o.version
                  from partners.offers o join catalogue.items i on i.id = o.item_id left join geography.nodes n on n.id = o.node_id left join pricing.price_lists l on l.id = o.price_list_id
                 where o.partner_id = $1 and o.status <> 'retired' order by i.name`, [id]),
      this.agreementState(db, id, partner.types),
      db.query(`select v.part, v.part_id as "partId", v.decision, v.reason, pe.name as "decidedByName", v.decided_at as "decidedAt"
                  from partners.verifications v left join identity.persons pe on pe.id = v.decided_by where v.partner_id = $1 order by v.decided_at desc limit 50`, [id]),
    ]);
    const { homePath: _p, ...rest } = partner;
    const problems = partner.status === 'applicant' ? await this.readiness(db, partner) : [];
    const today = indiaToday();
    const reminderDays = await this.settings.value<number>('partners.document_reminder_days', null, db);
    const soon = indiaToday(new Date(Date.now() + reminderDays * 86_400_000));
    return {
      ...rest, viewerIs: as, myRoles: as === 'partner' ? await this.staffRoles(db, id, actor.personId) : [],
      taxIds: taxIds.rows, bankAccounts: bank.rows, staff: staff.rows, categories: categories.rows, coverage: coverage.rows, offers: offers.rows,
      documents: documents.rows.map((d) => ({ ...d, expiry: !d.expiresOn ? null : d.expiresOn < today ? 'expired' : d.expiresOn <= soon ? 'expiring' : 'ok' })),
      agreements, verifications: verifications.rows, readiness: problems,
    };
  }

  async create(actor: Actor, meta: RequestMeta, input: PartnerInput) {
    return this.db.tx(async (client) => {
      await this.access.require(actor, 'partners:manage', input.homeNodeId, client);
      const level = (await client.query(`select level from geography.nodes where id = $1`, [input.homeNodeId])).rows[0]?.level;
      if (level === 'country') throw badRequest('Choose the state, city or area whose team looks after this partner.');
      await this.openTypes(client, input.types, input.homeNodeId);
      const id = uuidv7();
      const number = `PT-${(await client.query(`select nextval('partners.partner_numbers') as n`)).rows[0].n}`;
      await client.query(
        `insert into partners.partners (id, number, legal_name, trade_name, constitution, types, home_node_id, phone, email, address, pincode, entered_by, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12, $12)`,
        [id, number, input.legalName, input.tradeName ?? null, input.constitution, [...new Set(input.types)], input.homeNodeId, input.phone ?? null, input.email ?? null, input.address ?? null, input.pincode ?? null, actor.personId],
      );
      await this.audit.write(client, actor, meta, { action: 'partners.partner.created', subjectType: 'partners.partner', subjectId: id, scopeNodeId: input.homeNodeId, detail: { number, name: input.legalName, types: input.types } });
      return this.get(actor, id, client);
    });
  }

  /** Changes business details. Any change sends the business details back for verification. */
  async update(actor: Actor, meta: RequestMeta, id: string, change: PartnerChange) {
    return this.db.tx(async (client) => {
      const partner = await this.load(client, id, true);
      await this.authorise(client, actor, partner, 'partners:manage', ['owner']);
      if (partner.version !== change.version) throw stale();
      if (partner.status === 'closed') throw badRequest('The partner is closed.');
      if (change.types) {
        const added = change.types.filter((t) => !partner.types.includes(t));
        await this.openTypes(client, added, partner.homeNodeId);
      }
      await client.query(
        `update partners.partners set legal_name = coalesce($2, legal_name), trade_name = case when $3::boolean then $4 else trade_name end, constitution = coalesce($5, constitution),
                types = coalesce($6, types), phone = case when $7::boolean then $8 else phone end, email = case when $9::boolean then $10 else email end,
                address = case when $11::boolean then $12 else address end, pincode = case when $13::boolean then $14 else pincode end,
                check_status = 'pending', check_reason = null, checked_by = null, checked_at = null, entered_by = $15, version = version + 1, updated_at = now(), updated_by = $15
          where id = $1`,
        [id, change.legalName ?? null, change.tradeName !== undefined, change.tradeName ?? null, change.constitution ?? null, change.types ? [...new Set(change.types)] : null,
          change.phone !== undefined, change.phone ?? null, change.email !== undefined, change.email ?? null, change.address !== undefined, change.address ?? null,
          change.pincode !== undefined, change.pincode ?? null, actor.personId],
      );
      await this.audit.write(client, actor, meta, { action: 'partners.partner.changed', subjectType: 'partners.partner', subjectId: id, scopeNodeId: partner.homeNodeId, detail: { ...change, name: partner.legalName } });
      return this.get(actor, id, client);
    });
  }

  /** Suspends, reactivates or closes a partner (suspension holds and payouts arrive in Phase 5). */
  async setStatus(actor: Actor, meta: RequestMeta, id: string, change: { version: number; status: 'active' | 'suspended' | 'closed'; reason: string }) {
    return this.db.tx(async (client) => {
      const partner = await this.load(client, id, true);
      await this.authorise(client, actor, partner, 'partners:approve', null);
      if (partner.version !== change.version) throw stale();
      if (partner.status === 'closed') throw badRequest('A closed partner stays closed.');
      if (change.status === 'active' && partner.status !== 'suspended') throw badRequest('Only a suspended partner can be reactivated here; a new partner is activated by a second person.');
      if (change.status === 'suspended' && partner.status !== 'active') throw badRequest('Only an active partner can be suspended.');
      await client.query(`update partners.partners set status = $2, status_reason = $3, approval_id = case when $2 = 'closed' then null else approval_id end, version = version + 1, updated_at = now(), updated_by = $4 where id = $1`,
        [id, change.status, change.reason, actor.personId]);
      await this.audit.write(client, actor, meta, { action: `partners.partner.${change.status === 'active' ? 'reactivated' : change.status}`, subjectType: 'partners.partner', subjectId: id, scopeNodeId: partner.homeNodeId, detail: { name: partner.legalName, reason: change.reason } });
      return this.get(actor, id, client);
    });
  }

  /** Asks a second person (partners:approve) to activate a partner whose every part is verified. */
  async requestActivation(actor: Actor, meta: RequestMeta, id: string, note: string) {
    return this.db.tx(async (client) => {
      const partner = await this.load(client, id, true);
      await this.authorise(client, actor, partner, 'partners:manage', null);
      if (partner.status !== 'applicant') throw conflict(`The partner is ${partner.status}.`);
      if (partner.approvalId) throw conflict('Activation is already waiting for a second person.');
      const problems = await this.readiness(client, partner);
      if (problems.length) throw badRequest(`Not ready to activate: ${problems.join(' ')}`);
      const request = await this.approvals.create(client, actor, meta, {
        kind: 'partners.partner.activate', summary: `Activate partner ${partner.number} ${partner.legalName} (${partner.types.map((t: PartnerType) => TYPE_LABEL[t]).join(', ')})`,
        payload: { partnerId: id, number: partner.number, name: partner.legalName, types: partner.types, note },
        scopeNodeId: partner.homeNodeId, requiredPermission: 'partners:approve',
      });
      await client.query(`update partners.partners set approval_id = $2, version = version + 1, updated_at = now() where id = $1`, [id, request.approvalId]);
      return request;
    });
  }

  private async readiness(db: Db, partner: { id: string; types: string[]; checkStatus: string }) {
    const [taxIds, bank, documents, coverage] = await Promise.all([
      db.query(`select kind, check_status as status from partners.tax_ids where partner_id = $1 and removed_at is null`, [partner.id]),
      db.query(`select check_status as status from partners.bank_accounts where partner_id = $1 and current`, [partner.id]),
      this.documentFacts(db, [partner.id]),
      db.query(`select count(*)::int as n from partners.coverage where partner_id = $1 and status = 'active'`, [partner.id]),
    ]);
    const requiredDocs: Record<string, string[]> = {};
    for (const t of partner.types) requiredDocs[t] = splitCodes(await this.settings.value<string>(`partners.documents.${t}`, null, db));
    const agreements = await this.agreementState(db, partner.id, partner.types);
    return readinessProblems({
      businessStatus: partner.checkStatus, types: partner.types, taxIds: taxIds.rows, bank: bank.rows[0] ?? null, documents: documents.get(partner.id) ?? [], requiredDocs,
      gstinTypes: splitCodes(await this.settings.value<string>('partners.gstin_required_types', null, db)),
      agreements: agreements.map((a) => ({ partnerType: a.partnerType, published: !!a.versionId, accepted: a.accepted })), coverageCount: coverage.rows[0].n,
    }, indiaToday());
  }

  private async documentFacts(db: Db, partnerIds: string[]) {
    const rows = (await db.query(
      `select partner_id as "partnerId", doc_type as "docType", category_id as "categoryId", brand_id as "brandId", check_status as status, expires_on::text as "expiresOn"
         from partners.documents where partner_id = any($1::uuid[]) and removed_at is null`, [partnerIds])).rows;
    const map = new Map<string, DocumentFact[]>();
    for (const r of rows) map.set(r.partnerId, [...(map.get(r.partnerId) ?? []), r]);
    return map;
  }

  private async agreementState(db: Db, partnerId: string, types: string[]) {
    return (await db.query(
      `select t as "partnerType", v.id as "versionId", v.version, v.title, v.commission_bp as "commissionBp", (a.id is not null) as accepted, a.accepted_at as "acceptedAt", a.on_behalf as "onBehalf",
              (select max(a2.accepted_at) from partners.acceptances a2 join partners.agreement_versions v2 on v2.id = a2.agreement_version_id where a2.partner_id = $2 and v2.partner_type = t) as "lastAcceptedAt"
         from unnest($1::text[]) t left join partners.agreement_versions v on v.partner_type = t and v.status = 'published'
         left join partners.acceptances a on a.agreement_version_id = v.id and a.partner_id = $2 order by t`, [types, partnerId])).rows as Array<{ partnerType: string; versionId: string | null; accepted: boolean }>;
  }

  // ── parts of the file ─────────────────────────────────────────────────────────────────────────────────────────
  async addTaxId(actor: Actor, meta: RequestMeta, partnerId: string, input: { kind: 'pan' | 'gstin' | 'udyam'; value: string }) {
    return this.db.tx(async (client) => {
      const partner = await this.load(client, partnerId, true);
      await this.authorise(client, actor, partner, 'partners:manage', ['owner', 'accounts']);
      if (partner.status === 'closed') throw badRequest('The partner is closed.');
      const value = input.value.toUpperCase();
      if (input.kind === 'gstin') {
        if (!gstinValid(value)) throw badRequest('The GSTIN check digit does not match: check for a typing mistake.', [{ field: 'value', message: 'is not a valid GSTIN' }]);
        const pan = (await client.query(`select value from partners.tax_ids where partner_id = $1 and kind = 'pan' and removed_at is null and check_status <> 'rejected' limit 1`, [partnerId])).rows[0]?.value;
        if (pan && value.slice(2, 12) !== pan) throw badRequest(`This GSTIN belongs to PAN ${value.slice(2, 12)}, but the partner's PAN is ${pan}.`, [{ field: 'value', message: 'belongs to another PAN' }]);
      }
      const id = uuidv7();
      await client.query(`insert into partners.tax_ids (id, partner_id, kind, value, entered_by) values ($1, $2, $3, $4, $5)`, [id, partnerId, input.kind, value, actor.personId])
        .catch((error: { code?: string }) => { throw error.code === '23505' ? conflict(`This ${input.kind.toUpperCase()} is already on file.`) : error; });
      await this.audit.write(client, actor, meta, { action: 'partners.tax_id.added', subjectType: 'partners.partner', subjectId: partnerId, scopeNodeId: partner.homeNodeId, detail: { kind: input.kind, value } });
      return { id, kind: input.kind, value, checkStatus: 'pending' };
    });
  }

  async removeTaxId(actor: Actor, meta: RequestMeta, taxId: string) {
    return this.db.tx(async (client) => {
      const row = (await client.query(`select partner_id, kind, value from partners.tax_ids where id = $1 and removed_at is null for update`, [taxId])).rows[0];
      if (!row) throw notFound('Tax ID');
      const partner = await this.load(client, row.partner_id);
      await this.authorise(client, actor, partner, 'partners:manage', ['owner', 'accounts']);
      await client.query(`update partners.tax_ids set removed_at = now() where id = $1`, [taxId]);
      await this.audit.write(client, actor, meta, { action: 'partners.tax_id.removed', subjectType: 'partners.partner', subjectId: row.partner_id, scopeNodeId: partner.homeNodeId, detail: { kind: row.kind, value: row.value } });
      return { id: taxId, removed: true };
    });
  }

  /** Records a new bank account (sealed). A change after a verified account puts payouts on hold until re-verified. */
  async addBankAccount(actor: Actor, meta: RequestMeta, partnerId: string, input: { holderName: string; ifsc: string; accountNumber: string; method: 'cancelled_cheque' | 'penny_drop' }) {
    const problem = accountNumberProblem(input.accountNumber);
    if (problem) throw badRequest(problem, [{ field: 'accountNumber', message: problem }]);
    if (!this.env.secretKey) throw unavailable('GETITALL_SECRET_KEY is not configured on this server, so bank details cannot be stored safely.');
    const key = this.env.secretKey;
    return this.db.tx(async (client) => {
      const partner = await this.load(client, partnerId, true);
      await this.authorise(client, actor, partner, 'partners:manage', ['owner', 'accounts']);
      if (partner.status === 'closed') throw badRequest('The partner is closed.');
      const previous = (await client.query(`select id, check_status from partners.bank_accounts where partner_id = $1 and current for update`, [partnerId])).rows[0];
      if (previous) await client.query(`update partners.bank_accounts set current = false where id = $1`, [previous.id]);
      const id = uuidv7();
      const last4 = input.accountNumber.slice(-4);
      await client.query(
        `insert into partners.bank_accounts (id, partner_id, holder_name, ifsc, account_last4, account_sealed, method, entered_by) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, partnerId, input.holderName, input.ifsc.toUpperCase(), last4, encrypt(key, input.accountNumber), input.method, actor.personId],
      );
      const hold = !!previous && (previous.check_status === 'verified' || partner.status !== 'applicant');
      if (hold) {
        await client.query(`update partners.partners set payout_hold = true, payout_hold_reason = $2, version = version + 1, updated_at = now() where id = $1`,
          [partnerId, `Bank account changed to …${last4}: payouts wait until it is verified.`]);
      }
      await this.audit.write(client, actor, meta, { action: 'partners.bank_account.added', subjectType: 'partners.partner', subjectId: partnerId, scopeNodeId: partner.homeNodeId, detail: { holderName: input.holderName, ifsc: input.ifsc, last4, method: input.method, payoutHold: hold } });
      return { id, accountLast4: last4, checkStatus: 'pending', payoutHold: hold };
    });
  }

  async addDocument(actor: Actor, meta: RequestMeta, partnerId: string, input: DocumentInput) {
    return this.db.tx(async (client) => {
      const partner = await this.load(client, partnerId, true);
      await this.authorise(client, actor, partner, 'partners:manage', ['owner', 'catalogue_manager', 'accounts']);
      if (partner.status === 'closed') throw badRequest('The partner is closed.');
      if (input.expiresOn && input.expiresOn < indiaToday()) throw badRequest('This document has already expired: upload the renewed one.', [{ field: 'expiresOn', message: 'is in the past' }]);
      if (input.issuedOn && input.expiresOn && input.expiresOn < input.issuedOn) throw badRequest('The document expires before it was issued.');
      if (input.categoryId && !(await client.query(`select 1 from catalogue.categories where id = $1`, [input.categoryId])).rowCount) throw badRequest('No such category.');
      if (input.brandId && !(await client.query(`select 1 from catalogue.brands where id = $1`, [input.brandId])).rowCount) throw badRequest('No such brand.');
      if (input.docType === 'brand_authorisation' && !input.brandId) throw badRequest('Choose the brand this authorisation is for.', [{ field: 'brandId', message: 'is required for a brand authorisation' }]);
      const id = uuidv7();
      await client.query(
        `insert into partners.documents (id, partner_id, doc_type, category_id, brand_id, number, issued_on, expires_on, file_url, note, entered_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, partnerId, input.docType, input.categoryId ?? null, input.brandId ?? null, input.number ?? null, input.issuedOn ?? null, input.expiresOn ?? null, input.fileUrl ?? null, input.note ?? null, actor.personId],
      );
      await this.audit.write(client, actor, meta, { action: 'partners.document.added', subjectType: 'partners.partner', subjectId: partnerId, scopeNodeId: partner.homeNodeId, detail: { ...input } });
      return { id, ...input, checkStatus: 'pending' };
    });
  }

  async removeDocument(actor: Actor, meta: RequestMeta, documentId: string) {
    return this.db.tx(async (client) => {
      const row = (await client.query(`select partner_id, doc_type from partners.documents where id = $1 and removed_at is null for update`, [documentId])).rows[0];
      if (!row) throw notFound('Document');
      const partner = await this.load(client, row.partner_id);
      await this.authorise(client, actor, partner, 'partners:manage', ['owner', 'catalogue_manager', 'accounts']);
      await client.query(`update partners.documents set removed_at = now() where id = $1`, [documentId]);
      await this.audit.write(client, actor, meta, { action: 'partners.document.removed', subjectType: 'partners.partner', subjectId: row.partner_id, scopeNodeId: partner.homeNodeId, detail: { docType: row.doc_type } });
      return { id: documentId, removed: true };
    });
  }

  /** Verifies or rejects one part of a partner's file, by someone other than the person who entered it. */
  async decide(actor: Actor, meta: RequestMeta, part: Part, partId: string, input: { decision: 'verified' | 'rejected'; reason: string; alone?: boolean }) {
    return this.db.tx(async (client) => {
      const table = { business: 'partners.partners', tax_id: 'partners.tax_ids', bank_account: 'partners.bank_accounts', document: 'partners.documents', category: 'partners.categories' }[part];
      const row = (await client.query(`select * from ${table} where id = $1 for update`, [partId])).rows[0];
      if (!row) throw notFound('That part of the file');
      const partnerId = part === 'business' ? row.id : row.partner_id;
      const partner = await this.load(client, partnerId);
      await this.authorise(client, actor, partner, 'partners:verify', null);
      const enteredBy = part === 'category' ? row.requested_by : row.entered_by;
      const decidedAlone = enteredBy === actor.personId;
      if (decidedAlone && (!input.alone || await this.access.anotherHolder(actor.personId, ['partners:verify'], { path: partner.homePath }, client))) {
        throw forbidden('You entered this; someone else must verify it.', 'maker_cannot_check');
      }
      const pending = part === 'category' ? row.status === 'requested' : row.check_status === 'pending';
      if (!pending || row.removed_at || (part === 'bank_account' && !row.current)) throw conflict('This is not waiting for a decision.');
      let detail: Record<string, unknown> = {};
      if (part === 'document') {
        detail = { docType: row.doc_type, number: row.number };
        const expiresOn = (await client.query(`select expires_on::text as e from partners.documents where id = $1`, [partId])).rows[0].e as string | null;
        if (input.decision === 'verified' && expiresOn && expiresOn < indiaToday()) throw badRequest('This document has expired; it cannot be verified.');
      }
      if (part === 'category') {
        const category = (await client.query(`select name, path from catalogue.categories where id = $1`, [row.category_id])).rows[0];
        detail = { category: category.name };
        if (input.decision === 'verified') {
          const needed = (await client.query(`select distinct unnest(required_documents) as doc from catalogue.categories where id = any($1::uuid[])`, [category.path])).rows.map((r) => r.doc as string);
          const docs = (await this.documentFacts(client, [partnerId])).get(partnerId) ?? [];
          const missing = needed.map((d) => documentProblem(docs, d, indiaToday(), { categoryPath: category.path })).filter(Boolean);
          if (missing.length) throw badRequest(`${category.name} needs licences first: ${missing.join('; ')}.`);
        }
        await client.query(`update partners.categories set status = $2, reason = $3, decided_by = $4, decided_at = now() where id = $1`, [partId, input.decision === 'verified' ? 'approved' : 'rejected', input.reason, actor.personId]);
      } else {
        await client.query(`update ${table} set check_status = $2, check_reason = $3, checked_by = $4, checked_at = now() where id = $1`, [partId, input.decision, input.reason, actor.personId]);
      }
      if (part === 'tax_id') detail = { kind: row.kind, value: row.value };
      if (part === 'bank_account') {
        detail = { last4: row.account_last4, ifsc: row.ifsc };
        if (input.decision === 'verified') await client.query(`update partners.partners set payout_hold = false, payout_hold_reason = null, version = version + 1, updated_at = now() where id = $1 and payout_hold`, [partnerId]);
      }
      if (part === 'business') await client.query(`update partners.partners set version = version + 1, updated_at = now() where id = $1`, [partnerId]);
      await client.query(`insert into partners.verifications (id, partner_id, part, part_id, decision, reason, decided_by) values ($1, $2, $3, $4, $5, $6, $7)`,
        [uuidv7(), partnerId, part, partId, input.decision, input.reason, actor.personId]);
      await this.audit.write(client, actor, meta, { action: `partners.${part}.${input.decision}`, subjectType: 'partners.partner', subjectId: partnerId, scopeNodeId: partner.homeNodeId, detail: { ...detail, reason: input.reason, decidedAlone } });
      return { part, id: partId, decision: input.decision };
    });
  }

  /** Documents that expired or expire within the reminder window, in the caller's places. */
  async expiring(actor: Actor, days?: number) {
    if (!this.access.holdsAnywhere(actor, 'partners:read')) throw forbidden();
    const window = days ?? await this.settings.value<number>('partners.document_reminder_days');
    const today = indiaToday();
    const until = indiaToday(new Date(Date.now() + window * 86_400_000));
    const { rows } = await this.db.pool.query(
      `select d.id, d.partner_id as "partnerId", p.number as "partnerNumber", p.legal_name as "partnerName", p.status as "partnerStatus", n.path as "homePath", n.name as "homeNodeName",
              d.doc_type as "docType", c.name as "categoryName", b.name as "brandName", d.number, d.expires_on::text as "expiresOn", d.check_status as "checkStatus"
         from partners.documents d join partners.partners p on p.id = d.partner_id join geography.nodes n on n.id = p.home_node_id
         left join catalogue.categories c on c.id = d.category_id left join catalogue.brands b on b.id = d.brand_id
        where d.removed_at is null and d.expires_on is not null and d.expires_on <= $1::date and p.status <> 'closed'
        order by d.expires_on, p.legal_name limit 2000`, [until]);
    return {
      days: window,
      data: rows.filter((r) => this.access.can(actor, 'partners:read', { path: r.homePath })).map(({ homePath: _p, ...r }) => ({ ...r, expired: r.expiresOn < today })),
    };
  }

  // ── agreements ────────────────────────────────────────────────────────────────────────────────────────────────
  async listAgreements(partnerType?: string) {
    const { rows } = await this.db.pool.query(
      `select v.id, v.partner_type as "partnerType", v.version, v.title, v.body, v.commission_bp as "commissionBp", v.fee_terms as "feeTerms", v.status, v.published_at as "publishedAt", v.created_at as "createdAt",
              (select count(*)::int from partners.acceptances a where a.agreement_version_id = v.id) as "acceptedBy"
         from partners.agreement_versions v ${partnerType ? 'where v.partner_type = $1' : ''} order by v.partner_type, v.version desc`, partnerType ? [partnerType] : []);
    return { data: rows };
  }

  async createAgreement(actor: Actor, meta: RequestMeta, input: { partnerType: PartnerType; title: string; body: string; commissionBp?: number | null; feeTerms?: string }) {
    if (!this.access.can(actor, 'partners:agreements', PLATFORM)) throw forbidden();
    return this.db.tx(async (client) => {
      await client.query(`select pg_advisory_xact_lock(hashtext('partners.agreement_versions'))`);
      const version = (await client.query(`select coalesce(max(version), 0) + 1 as v from partners.agreement_versions where partner_type = $1`, [input.partnerType])).rows[0].v;
      const id = uuidv7();
      await client.query(`insert into partners.agreement_versions (id, partner_type, version, title, body, commission_bp, fee_terms, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, input.partnerType, version, input.title, input.body, input.commissionBp ?? null, input.feeTerms ?? '', actor.personId]);
      await this.audit.write(client, actor, meta, { action: 'partners.agreement.drafted', subjectType: 'partners.agreement', subjectId: id, detail: { partnerType: input.partnerType, version, title: input.title } });
      return { id, partnerType: input.partnerType, version, status: 'draft' };
    });
  }

  /** Publishes a draft; the version it replaces is retired. Partners accept the published one. */
  async publishAgreement(actor: Actor, meta: RequestMeta, id: string) {
    if (!this.access.can(actor, 'partners:agreements', PLATFORM)) throw forbidden();
    return this.db.tx(async (client) => {
      const v = (await client.query(`select partner_type, version, status from partners.agreement_versions where id = $1 for update`, [id])).rows[0];
      if (!v) throw notFound('Agreement version');
      if (v.status !== 'draft') throw badRequest('Only a draft can be published.');
      await client.query(`update partners.agreement_versions set status = 'retired' where partner_type = $1 and status = 'published'`, [v.partner_type]);
      await client.query(`update partners.agreement_versions set status = 'published', published_at = now(), published_by = $2 where id = $1`, [id, actor.personId]);
      await this.audit.write(client, actor, meta, { action: 'partners.agreement.published', subjectType: 'partners.agreement', subjectId: id, detail: { partnerType: v.partner_type, version: v.version } });
      return { id, status: 'published' };
    });
  }

  /**
   * Records acceptance of the published version: by the partner's owner themself (their IP and browser are kept), or
   * by staff with partners:manage recording a signed paper copy (marked as on behalf).
   */
  async accept(actor: Actor, meta: RequestMeta, partnerId: string, versionId: string) {
    return this.db.tx(async (client) => {
      const partner = await this.load(client, partnerId, true);
      const roles = await this.staffRoles(client, partnerId, actor.personId);
      const self = roles.includes('owner');
      if (!self) await this.authorise(client, actor, partner, 'partners:manage', null);
      const v = (await client.query(`select partner_type, version, status from partners.agreement_versions where id = $1`, [versionId])).rows[0];
      if (!v) throw notFound('Agreement version');
      if (v.status !== 'published') throw badRequest('Only the published version can be accepted.');
      if (!partner.types.includes(v.partner_type)) throw badRequest(`This partner is not a ${TYPE_LABEL[v.partner_type as PartnerType]}.`);
      const id = uuidv7();
      await client.query(`insert into partners.acceptances (id, partner_id, agreement_version_id, accepted_by, on_behalf, ip, user_agent) values ($1, $2, $3, $4, $5, $6, $7)`,
        [id, partnerId, versionId, actor.personId, !self, meta.ip ?? null, meta.userAgent?.slice(0, 300) ?? null])
        .catch((error: { code?: string }) => { throw error.code === '23505' ? conflict('This version is already accepted.') : error; });
      await this.audit.write(client, actor, meta, { action: 'partners.agreement.accepted', subjectType: 'partners.partner', subjectId: partnerId, scopeNodeId: partner.homeNodeId, detail: { partnerType: v.partner_type, version: v.version, onBehalf: !self } });
      return { id, versionId, onBehalf: !self };
    });
  }

  // ── staff ─────────────────────────────────────────────────────────────────────────────────────────────────────
  async addStaff(actor: Actor, meta: RequestMeta, partnerId: string, input: { personId: string; role: (typeof STAFF_ROLES)[number] }) {
    return this.db.tx(async (client) => {
      const partner = await this.load(client, partnerId, true);
      await this.authorise(client, actor, partner, 'partners:manage', ['owner']);
      const person = (await client.query(`select name, status from identity.persons where id = $1`, [input.personId])).rows[0];
      if (!person) throw notFound('Person');
      if (person.status !== 'active') throw badRequest('That person is disabled.');
      const id = uuidv7();
      await client.query(`insert into partners.staff (id, partner_id, person_id, role, created_by) values ($1, $2, $3, $4, $5)`, [id, partnerId, input.personId, input.role, actor.personId])
        .catch((error: { code?: string }) => { throw error.code === '23505' ? conflict(`${person.name} already has the ${input.role.replace(/_/g, ' ')} role here.`) : error; });
      await this.audit.write(client, actor, meta, { action: 'partners.staff.added', subjectType: 'partners.partner', subjectId: partnerId, scopeNodeId: partner.homeNodeId, detail: { person: person.name, role: input.role } });
      return { id, ...input };
    });
  }

  async removeStaff(actor: Actor, meta: RequestMeta, staffId: string) {
    return this.db.tx(async (client) => {
      const row = (await client.query(`select partner_id, person_id, role, status from partners.staff where id = $1 for update`, [staffId])).rows[0];
      if (!row) throw notFound('Staff member');
      const partner = await this.load(client, row.partner_id);
      await this.authorise(client, actor, partner, 'partners:manage', ['owner']);
      if (row.status !== 'active') return { id: staffId, status: row.status };
      if (row.role === 'owner' && row.person_id === actor.personId) throw badRequest('You cannot remove your own owner role; ask another owner or GETITALL staff.');
      await client.query(`update partners.staff set status = 'removed' where id = $1`, [staffId]);
      await this.audit.write(client, actor, meta, { action: 'partners.staff.removed', subjectType: 'partners.partner', subjectId: row.partner_id, scopeNodeId: partner.homeNodeId, detail: { personId: row.person_id, role: row.role } });
      return { id: staffId, status: 'removed' };
    });
  }

  // ── categories ────────────────────────────────────────────────────────────────────────────────────────────────
  async requestCategory(actor: Actor, meta: RequestMeta, partnerId: string, categoryId: string) {
    return this.db.tx(async (client) => {
      const partner = await this.load(client, partnerId, true);
      await this.authorise(client, actor, partner, 'partners:manage', ['owner', 'catalogue_manager']);
      const category = (await client.query(`select name, kind, status, required_documents from catalogue.categories where id = $1`, [categoryId])).rows[0];
      if (!category) throw notFound('Category');
      if (category.status !== 'active') throw badRequest('The category is retired.');
      const kinds: Array<'product' | 'service'> = category.kind === 'both' ? ['product', 'service'] : [category.kind];
      if (!kinds.some((k) => typeFits(partner.types, k))) throw badRequest(`A ${partner.types.map((t: PartnerType) => TYPE_LABEL[t]).join(' and ')} cannot offer ${category.kind === 'service' ? 'services' : 'products'} in ${category.name}.`);
      const id = uuidv7();
      await client.query(`insert into partners.categories (id, partner_id, category_id, requested_by) values ($1, $2, $3, $4)`, [id, partnerId, categoryId, actor.personId])
        .catch((error: { code?: string }) => { throw error.code === '23505' ? conflict(`${category.name} is already requested or approved.`) : error; });
      await this.audit.write(client, actor, meta, { action: 'partners.category.requested', subjectType: 'partners.partner', subjectId: partnerId, scopeNodeId: partner.homeNodeId, detail: { category: category.name } });
      return { id, categoryId, status: 'requested', requiredDocuments: category.required_documents };
    });
  }

  async removeCategory(actor: Actor, meta: RequestMeta, id: string) {
    return this.db.tx(async (client) => {
      const row = (await client.query(`select partner_id, category_id, status from partners.categories where id = $1 for update`, [id])).rows[0];
      if (!row) throw notFound('Partner category');
      const partner = await this.load(client, row.partner_id);
      await this.authorise(client, actor, partner, 'partners:manage', null);
      await client.query(`update partners.categories set status = 'removed' where id = $1`, [id]);
      await this.audit.write(client, actor, meta, { action: 'partners.category.removed', subjectType: 'partners.partner', subjectId: row.partner_id, scopeNodeId: partner.homeNodeId, detail: { categoryId: row.category_id } });
      return { id, status: 'removed' };
    });
  }

  // ── coverage ──────────────────────────────────────────────────────────────────────────────────────────────────
  async addCoverage(actor: Actor, meta: RequestMeta, partnerId: string, input: { nodeId: string; pincodes?: string[] }) {
    return this.db.tx(async (client) => {
      const partner = await this.load(client, partnerId, true);
      await this.authorise(client, actor, partner, 'partners:manage', ['owner']);
      const node = (await client.query(`select name, level, status from geography.nodes where id = $1`, [input.nodeId])).rows[0];
      if (!node) throw notFound('Place');
      if (node.level === 'country') throw badRequest('Choose a state, city or area.');
      const pincodes = [...new Set(input.pincodes ?? [])];
      if (pincodes.length) {
        const served = new Set((await client.query(`select distinct unnest(pincodes) as p from geography.nodes where level = 'area' and status <> 'closed' and $1 = any(path)`, [input.nodeId])).rows.map((r) => r.p));
        const outside = pincodes.filter((p) => !served.has(p));
        if (outside.length) throw badRequest(`No open area in ${node.name} serves ${outside.join(', ')}.`, [{ field: 'pincodes', message: 'are outside this place' }]);
      }
      const id = uuidv7();
      await client.query(`insert into partners.coverage (id, partner_id, node_id, pincodes, created_by) values ($1, $2, $3, $4, $5)`, [id, partnerId, input.nodeId, pincodes, actor.personId])
        .catch((error: { code?: string }) => { throw error.code === '23505' ? conflict(`${node.name} is already covered; remove it first to change its pincodes.`) : error; });
      await this.audit.write(client, actor, meta, { action: 'partners.coverage.added', subjectType: 'partners.partner', subjectId: partnerId, scopeNodeId: partner.homeNodeId, detail: { place: node.name, pincodes } });
      return { id, nodeId: input.nodeId, pincodes };
    });
  }

  async removeCoverage(actor: Actor, meta: RequestMeta, id: string) {
    return this.db.tx(async (client) => {
      const row = (await client.query(`select partner_id, node_id from partners.coverage where id = $1 and status = 'active' for update`, [id])).rows[0];
      if (!row) throw notFound('Coverage');
      const partner = await this.load(client, row.partner_id);
      await this.authorise(client, actor, partner, 'partners:manage', ['owner']);
      await client.query(`update partners.coverage set status = 'removed' where id = $1`, [id]);
      await this.audit.write(client, actor, meta, { action: 'partners.coverage.removed', subjectType: 'partners.partner', subjectId: row.partner_id, scopeNodeId: partner.homeNodeId, detail: { nodeId: row.node_id } });
      return { id, status: 'removed' };
    });
  }

  // ── offers ────────────────────────────────────────────────────────────────────────────────────────────────────
  private async checkPriceList(db: Db, partnerId: string, priceListId: string | null | undefined) {
    if (!priceListId) return;
    const list = (await db.query(`select seller_id, status from pricing.price_lists where id = $1`, [priceListId])).rows[0];
    if (!list) throw badRequest('No such price list.');
    if (list.seller_id !== partnerId) throw badRequest("That price list is not this partner's: make one for the partner under Price lists.", [{ field: 'priceListId', message: 'belongs to another seller' }]);
    if (list.status === 'retired') throw badRequest('That price list is retired.');
  }

  async createOffer(actor: Actor, meta: RequestMeta, partnerId: string, input: OfferInput) {
    return this.db.tx(async (client) => {
      const partner = await this.load(client, partnerId, true);
      await this.authorise(client, actor, partner, 'partners:manage', ['owner', 'catalogue_manager']);
      if (partner.status === 'closed') throw badRequest('The partner is closed.');
      const item = (await client.query(`select name, kind, status from catalogue.items where id = $1`, [input.itemId])).rows[0];
      if (!item) throw notFound('Item');
      if (item.status === 'retired') throw badRequest('The item is retired.');
      if (!typeFits(partner.types, item.kind)) throw badRequest(`A ${partner.types.map((t: PartnerType) => TYPE_LABEL[t]).join(' and ')} cannot offer ${item.kind}s.`);
      if (input.nodeId) {
        const path = (await this.access.target(input.nodeId, client)).path;
        const covered = (await client.query(`select 1 from partners.coverage where partner_id = $1 and status = 'active' and node_id = any($2::uuid[])`, [partnerId, path])).rowCount;
        if (!covered) throw badRequest('The partner does not cover that place: add it to their coverage first.');
      }
      await this.checkPriceList(client, partnerId, input.priceListId);
      const id = uuidv7();
      await client.query(
        `insert into partners.offers (id, partner_id, item_id, node_id, price_list_id, min_order_qty, lead_time_hours, note, created_by, updated_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
        [id, partnerId, input.itemId, input.nodeId ?? null, input.priceListId ?? null, input.minOrderQty ?? 1, input.leadTimeHours ?? null, input.note ?? null, actor.personId],
      ).catch((error: { code?: string }) => { throw error.code === '23505' ? conflict(`The partner already offers ${item.name} there.`) : error; });
      await this.audit.write(client, actor, meta, { action: 'partners.offer.created', subjectType: 'partners.partner', subjectId: partnerId, scopeNodeId: partner.homeNodeId, detail: { item: item.name, ...input } });
      return { id, ...input, status: 'active', version: 1 };
    });
  }

  async updateOffer(actor: Actor, meta: RequestMeta, offerId: string, change: OfferChange) {
    return this.db.tx(async (client) => {
      const offer = (await client.query(`select partner_id, item_id, status, version from partners.offers where id = $1 for update`, [offerId])).rows[0];
      if (!offer) throw notFound('Offer');
      const partner = await this.load(client, offer.partner_id);
      await this.authorise(client, actor, partner, 'partners:manage', ['owner', 'catalogue_manager']);
      if (offer.version !== change.version) throw stale();
      if (offer.status === 'retired') throw badRequest('A retired offer cannot change; make a new one.');
      if (change.priceListId !== undefined) await this.checkPriceList(client, offer.partner_id, change.priceListId);
      await client.query(
        `update partners.offers set price_list_id = case when $2::boolean then $3 else price_list_id end, min_order_qty = coalesce($4, min_order_qty),
                lead_time_hours = case when $5::boolean then $6 else lead_time_hours end, note = case when $7::boolean then $8 else note end, status = coalesce($9, status),
                version = version + 1, updated_at = now(), updated_by = $10 where id = $1`,
        [offerId, change.priceListId !== undefined, change.priceListId ?? null, change.minOrderQty ?? null, change.leadTimeHours !== undefined, change.leadTimeHours ?? null,
          change.note !== undefined, change.note ?? null, change.status ?? null, actor.personId],
      );
      await this.audit.write(client, actor, meta, { action: 'partners.offer.changed', subjectType: 'partners.partner', subjectId: offer.partner_id, scopeNodeId: partner.homeNodeId, detail: { offerId, itemId: offer.item_id, ...change } });
      return { id: offerId, version: change.version + 1 };
    });
  }

  /** Offers on one item, with whether each may sell in a place (for the console's item and availability screens). */
  async offersForItem(actor: Actor, itemId: string, nodeId?: string) {
    if (!this.access.holdsAnywhere(actor, 'partners:read')) throw forbidden();
    const { rows } = await this.db.pool.query(
      `select o.id, o.partner_id as "partnerId", p.number as "partnerNumber", coalesce(p.trade_name, p.legal_name) as "partnerName", p.status as "partnerStatus", hn.path as "homePath", o.node_id as "nodeId", n.name as "nodeName",
              o.price_list_id as "priceListId", l.name as "priceListName", o.min_order_qty as "minOrderQty", o.lead_time_hours as "leadTimeHours", o.status, o.version
         from partners.offers o join partners.partners p on p.id = o.partner_id join geography.nodes hn on hn.id = p.home_node_id
         left join geography.nodes n on n.id = o.node_id left join pricing.price_lists l on l.id = o.price_list_id
        where o.item_id = $1 and o.status <> 'retired' order by p.legal_name`, [itemId]);
    // Only partners in the caller's places, like the partner list and file.
    const visible = rows.filter((r) => this.access.can(actor, 'partners:read', { path: r.homePath }));
    const allowed = new Set(visible.map((r) => r.partnerId as string));
    const all = nodeId ? await this.offersAt(this.db.pool, itemId, nodeId) : null;
    const here = all ? { eligible: all.eligible.filter((o) => allowed.has(o.partnerId)), blocked: all.blocked.filter((o) => allowed.has(o.partnerId)) } : null;
    return { data: visible.map(({ homePath: _p, ...r }) => r), here };
  }

  /**
   * Which active offers may sell `itemId` at the place, and why each of the others may not: the partner is active,
   * of a type that may offer the item, covers the place, is approved for the item's category, holds every licence
   * the category needs (verified, in date), and — for a brand that only allows authorised sellers — owns the brand or
   * holds a verified authorisation from it. Offers made for another place are left out.
   */
  async offersAt(db: Db, itemId: string, nodeId: string, at = new Date()): Promise<{ eligible: EligibleOffer[]; blocked: Array<{ offerId: string; partnerId: string; partnerName: string; reasons: string[] }> }> {
    const offers = (await db.query(
      `select o.id, o.partner_id as "partnerId", p.number, coalesce(p.trade_name, p.legal_name) as "partnerName", p.status as "partnerStatus", p.check_status as "checkStatus", p.types, o.node_id as "nodeId",
              o.price_list_id as "priceListId", o.min_order_qty as "minOrderQty", o.lead_time_hours as "leadTimeHours", o.created_at as "createdAt"
         from partners.offers o join partners.partners p on p.id = o.partner_id where o.item_id = $1 and o.status = 'active' order by o.created_at, o.id`, [itemId])).rows;
    if (!offers.length) return { eligible: [], blocked: [] };
    const target = await this.access.target(nodeId, db);
    const place = (await db.query(`select pincodes from geography.nodes where id = $1`, [nodeId])).rows[0];
    const item = (await db.query(
      `select i.kind, coalesce(i.content #> '{service,skills}', '[]'::jsonb) as skills, c.path as "categoryPath", i.brand_id as "brandId", b.name as "brandName", coalesce(b.authorised_sellers_only, false) as "authorisedOnly", b.owner_partner_id as "brandOwnerId"
         from catalogue.items i join catalogue.categories c on c.id = i.category_id left join catalogue.brands b on b.id = i.brand_id where i.id = $1`, [itemId])).rows[0];
    const requiredDocs = (await db.query(`select distinct unnest(required_documents) as doc from catalogue.categories where id = any($1::uuid[])`, [item.categoryPath])).rows.map((r) => r.doc as string);
    const ids = [...new Set(offers.map((o) => o.partnerId as string))];
    const skills = item.kind === 'service' && Array.isArray(item.skills) ? (item.skills as string[]) : [];
    const gateSkills = skills.length > 0 && (await this.settings.value<boolean>('academy.skills_required', nodeId, db));
    const [coverage, approved, docs, crew] = await Promise.all([
      db.query(`select partner_id as "partnerId", node_id as "nodeId", pincodes from partners.coverage where partner_id = any($1::uuid[]) and status = 'active'`, [ids]),
      db.query(`select partner_id as "partnerId", category_id as "categoryId" from partners.categories where partner_id = any($1::uuid[]) and status = 'approved'`, [ids]),
      this.documentFacts(db, ids),
      gateSkills ? db.query(`select partner_id as "partnerId", person_id as "personId" from partners.staff where partner_id = any($1::uuid[]) and status = 'active' and role in ('owner', 'technician')`, [ids]) : Promise.resolve({ rows: [] as Array<{ partnerId: string; personId: string }> }),
    ]);
    const held = gateSkills ? await this.academy.skillsHeld(db, [...new Set(crew.rows.map((c) => c.personId))]) : new Map<string, Set<string>>();
    const today = indiaToday(at);
    const eligible: EligibleOffer[] = [];
    const blocked: Array<{ offerId: string; partnerId: string; partnerName: string; reasons: string[] }> = [];
    for (const o of offers) {
      if (o.nodeId && !target.path.includes(o.nodeId)) continue; // an offer for another place
      const reasons: string[] = [];
      if (o.partnerStatus !== 'active') reasons.push(`the partner is ${o.partnerStatus === 'applicant' ? 'not activated yet' : o.partnerStatus}`);
      else if (o.checkStatus !== 'verified') reasons.push(`the partner's changed business details ${o.checkStatus === 'rejected' ? 'were rejected' : 'are waiting for verification'}`);
      if (!typeFits(o.types, item.kind)) reasons.push(`a ${o.types.map((t: PartnerType) => TYPE_LABEL[t]).join(' and ')} cannot offer ${item.kind}s`);
      const depth = coverageDepth(coverage.rows.filter((c) => c.partnerId === o.partnerId), target.path, place?.pincodes ?? []);
      if (depth === null) reasons.push('the partner does not cover this place');
      if (!approved.rows.some((a) => a.partnerId === o.partnerId && item.categoryPath.includes(a.categoryId))) reasons.push("the partner is not approved for this item's category");
      const partnerDocs = docs.get(o.partnerId) ?? [];
      for (const doc of requiredDocs) {
        const problem = documentProblem(partnerDocs, doc, today, { categoryPath: item.categoryPath });
        if (problem) reasons.push(problem);
      }
      if (gateSkills) {
        const team = crew.rows.filter((c) => c.partnerId === o.partnerId).map((c) => held.get(c.personId) ?? new Set<string>());
        if (!team.some((h) => skills.every((code) => h.has(code)))) {
          const missing = skills.filter((code) => !team.some((h) => h.has(code)));
          reasons.push(`no one on the partner's team holds ${missing.length ? missing.join(', ') : `all of ${skills.join(', ')}`} (the academy test grants it)`);
        }
      }
      if (item.authorisedOnly && item.brandOwnerId !== o.partnerId) {
        const problem = documentProblem(partnerDocs, 'brand_authorisation', today, { brandId: item.brandId });
        if (problem) reasons.push(`${item.brandName} sells only through authorised sellers, and ${problem.startsWith('no ') ? 'no authorisation from it is on file' : `the authorisation ${problem.slice(docLabel('brand_authorisation').length + 1)}`}`);
      }
      if (reasons.length) blocked.push({ offerId: o.id, partnerId: o.partnerId, partnerName: o.partnerName, reasons });
      else eligible.push({
        offerId: o.id, partnerId: o.partnerId, partnerName: o.partnerName, partnerNumber: o.number, priceListId: o.priceListId, minOrderQty: o.minOrderQty, leadTimeHours: o.leadTimeHours,
        depth: Math.max(depth ?? 0, o.nodeId ? target.path.indexOf(o.nodeId) + 1 : 0), createdAt: new Date(o.createdAt),
      });
    }
    return { eligible, blocked };
  }

  /** Every partner type, for forms. */
  types() { return PARTNER_TYPES; }
}
