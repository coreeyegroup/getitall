/**
 * Accounts module: business and institution buyer accounts with their sites, GSTINs, people, buying rules,
 * agreements and payment terms; and buyer groups that price lists can target.
 *
 * Why it exists: retail, business and institutional buyers share one catalogue; the account decides which prices,
 *   packs and rules apply (Phase 2 specification, "Buyer types" and "Institutions"). Accounts are set up in Phase 2
 *   so checkout (Phase 3) and booking (Phase 4) can use them from day one.
 * Purpose: create an account in a place, add sites (GSTIN checked by format and check digit, state matched to the
 *   site's area), people and agreements; record buying rules and payment terms; activate an account only through a
 *   second person who verifies it (manual KYC adapter until a provider is chosen); manage buyer groups; tell pricing
 *   who a buyer is (`buyerContext`).
 * Must never: write identity tables (people are added by the identity module), activate an account without a
 *   second person, let a caller see or change an account outside their scope, or grant credit (recorded only).
 * Dependencies: core (db, access, errors), audit, approvals, ../pricing/rules (GSTIN). Consumers: accounts.controller, pricing.
 */
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import { PLATFORM } from '@getitall/permissions';
import type { Actor, RequestMeta } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService, type Db } from '../core/db.service';
import { badRequest, conflict, forbidden, notFound, stale } from '../core/errors';
import { AuditService } from '../audit/audit.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { gstinValid, type BuyerType } from '../pricing/rules';

export const ORGANISATION_TYPES = ['shop', 'salon', 'clinic', 'office', 'restaurant', 'school', 'college', 'hospital', 'hotel', 'apartment_association', 'corporate', 'government', 'ngo', 'other'] as const;
export const MEMBER_ROLES = ['admin', 'buyer', 'approver', 'finance', 'site_manager'] as const;
export const AGREEMENT_KINDS = ['agreement', 'purchase_order', 'rate_contract'] as const;
export interface PaymentTerms { method: 'prepaid' | 'pay_on_delivery' | 'credit'; creditDays?: number; creditLimitPaise?: number }
export interface BuyingRules { approvalAbovePaise?: number; allowedCategoryIds?: string[]; monthlyBudgetPaisePerSite?: number }
export interface OrganisationInput {
  buyerType: 'business' | 'institution'; type: (typeof ORGANISATION_TYPES)[number]; legalName: string; tradeName?: string | null; pan?: string | null;
  homeNodeId: string; paymentTerms?: PaymentTerms; buyingRules?: BuyingRules;
}
export type OrganisationChange = Partial<Omit<OrganisationInput, 'buyerType' | 'homeNodeId'>> & { version: number; status?: 'active' | 'suspended' | 'closed' };
export interface SiteInput { name: string; address: string; pincode?: string | null; gstin?: string | null; uses?: 'billing' | 'shipping' | 'both' }

const ORGANISATION = `o.id, o.buyer_type as "buyerType", o.type, o.legal_name as "legalName", o.trade_name as "tradeName", o.pan, o.home_node_id as "homeNodeId",
  n.name as "homeNodeName", n.path as "homePath", o.status,
  (select r.id from approvals.requests r where r.id = o.approval_id and r.status = 'pending') as "approvalId", o.verification_note as "verificationNote", o.verified_at as "verifiedAt",
  o.payment_terms as "paymentTerms", o.buying_rules as "buyingRules", o.version, o.created_at as "createdAt", o.updated_at as "updatedAt"`;
const SITE = `id, organisation_id as "organisationId", name, address, pincode, area_node_id as "areaNodeId", gstin, uses, status, version`;

@Injectable()
export class AccountsService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit(): void {
    this.approvals.register('accounts.organisation.activate', async (client, request, checker, meta) => {
      const p = request.payload as { organisationId: string; note: string };
      const org = (await client.query(`select status, approval_id, legal_name from accounts.organisations where id = $1 for update`, [p.organisationId])).rows[0];
      if (!org) throw notFound('Account');
      if (org.status !== 'pending' || org.approval_id !== request.id) throw conflict('This account changed after activation was requested.');
      await client.query(
        `update accounts.organisations set status = 'active', approval_id = null, verification_note = $2, verified_by = $3, verified_at = now(), version = version + 1, updated_at = now(), updated_by = $3 where id = $1`,
        [p.organisationId, p.note, checker.personId],
      );
      await this.audit.write(client, checker, meta, { action: 'accounts.organisation.activated', subjectType: 'accounts.organisation', subjectId: p.organisationId, scopeNodeId: request.scopeNodeId, detail: { name: org.legal_name, note: p.note, makerId: request.makerId } });
      return { id: p.organisationId, status: 'active' };
    });
  }

  private async load(db: Db, id: string, lock = false) {
    const row = (await db.query(`select ${ORGANISATION} from accounts.organisations o join geography.nodes n on n.id = o.home_node_id where o.id = $1 ${lock ? 'for update of o' : ''}`, [id])).rows[0];
    if (!row) throw notFound('Account');
    return row;
  }
  private allowed(actor: Actor, permission: string, path: string[]) { return this.access.can(actor, permission, { path }); }
  private need(actor: Actor, permission: string, path: string[]) { if (!this.allowed(actor, permission, path)) throw forbidden(); }

  // ── organisations ─────────────────────────────────────────────────────────────────────────────────────────────
  async list(actor: Actor, filter: { buyerType?: string; status?: string; q?: string; limit: number }) {
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => { params.push(value); where.push(sql.replaceAll('?', `$${params.length}`)); };
    if (filter.buyerType) add('o.buyer_type = ?', filter.buyerType);
    if (filter.status) add('o.status = ?', filter.status);
    if (filter.q) add(`(o.legal_name ilike ? or o.trade_name ilike ? or exists (select 1 from accounts.sites s where s.organisation_id = o.id and s.gstin ilike ?))`, `%${filter.q.replace(/[%_]/g, '')}%`);
    const { rows } = await this.db.pool.query(
      `select ${ORGANISATION}, (select count(*)::int from accounts.sites s where s.organisation_id = o.id and s.status = 'active') as "siteCount"
         from accounts.organisations o join geography.nodes n on n.id = o.home_node_id ${where.length ? 'where ' + where.join(' and ') : ''}
        order by o.updated_at desc limit 1000`, params,
    );
    return { data: rows.filter((r) => this.allowed(actor, 'accounts:read', r.homePath)).slice(0, filter.limit).map(({ homePath: _p, ...r }) => r) };
  }

  async get(actor: Actor, id: string, db: Db = this.db.pool) {
    const org = await this.load(db, id);
    this.need(actor, 'accounts:read', org.homePath);
    const [sites, members, agreements, groups] = await Promise.all([
      db.query(`select ${SITE} from accounts.sites where organisation_id = $1 order by status, name`, [id]),
      db.query(`select m.id, m.person_id as "personId", p.name as "personName", m.role, m.site_ids as "siteIds", m.status, m.created_at as "createdAt"
                  from accounts.members m join identity.persons p on p.id = m.person_id where m.organisation_id = $1 and m.status = 'active' order by p.name, m.role`, [id]),
      db.query(`select id, kind, reference, valid_from::text as "validFrom", valid_to::text as "validTo", document_url as "documentUrl", note, status, created_at as "createdAt"
                  from accounts.agreements where organisation_id = $1 order by status, created_at desc`, [id]),
      db.query(`select g.id, g.code, g.name from accounts.group_members gm join accounts.buyer_groups g on g.id = gm.group_id where gm.subject_type = 'organisation' and gm.subject_id = $1 order by g.name`, [id]),
    ]);
    const { homePath: _p, ...rest } = org;
    return { ...rest, sites: sites.rows, members: members.rows, agreements: agreements.rows, groups: groups.rows };
  }

  async create(actor: Actor, meta: RequestMeta, input: OrganisationInput) {
    return this.db.tx(async (client) => {
      await this.access.require(actor, 'accounts:manage', input.homeNodeId, client);
      const level = (await client.query(`select level from geography.nodes where id = $1`, [input.homeNodeId])).rows[0]?.level;
      if (level === 'country') throw badRequest('Choose the state, city or area that looks after this account.');
      this.checkTerms(input.paymentTerms, input.buyingRules);
      const id = uuidv7();
      await client.query(
        `insert into accounts.organisations (id, buyer_type, type, legal_name, trade_name, pan, home_node_id, payment_terms, buying_rules, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
        [id, input.buyerType, input.type, input.legalName, input.tradeName ?? null, input.pan ?? null, input.homeNodeId, input.paymentTerms ?? { method: 'prepaid' }, input.buyingRules ?? {}, actor.personId],
      );
      await this.audit.write(client, actor, meta, { action: 'accounts.organisation.created', subjectType: 'accounts.organisation', subjectId: id, scopeNodeId: input.homeNodeId, detail: { name: input.legalName, buyerType: input.buyerType, type: input.type } });
      return this.get(actor, id, client);
    });
  }

  async update(actor: Actor, meta: RequestMeta, id: string, change: OrganisationChange) {
    return this.db.tx(async (client) => {
      const org = await this.load(client, id, true);
      this.need(actor, 'accounts:manage', org.homePath);
      if (org.version !== change.version) throw stale();
      this.checkTerms(change.paymentTerms, change.buyingRules);
      if (change.status) {
        if (change.status === 'active' && org.status !== 'suspended') throw badRequest('Only a suspended account can be reactivated here; a new account is activated by a second person.');
        if (org.status === 'pending' && change.status === 'suspended') throw badRequest('A pending account is not active yet.');
        if (org.status === 'closed') throw badRequest('A closed account stays closed.');
      }
      await client.query(
        `update accounts.organisations set legal_name = coalesce($2, legal_name), trade_name = case when $3::boolean then $4 else trade_name end, pan = case when $5::boolean then $6 else pan end,
                payment_terms = coalesce($7, payment_terms), buying_rules = coalesce($8, buying_rules), status = coalesce($9, status), version = version + 1, updated_at = now(), updated_by = $10
          where id = $1`,
        [id, change.legalName ?? null, change.tradeName !== undefined, change.tradeName ?? null, change.pan !== undefined, change.pan ?? null,
          change.paymentTerms ?? null, change.buyingRules ?? null, change.status ?? null, actor.personId],
      );
      await this.audit.write(client, actor, meta, { action: 'accounts.organisation.changed', subjectType: 'accounts.organisation', subjectId: id, scopeNodeId: org.homeNodeId, detail: { ...change, name: org.legalName } });
      return this.get(actor, id, client);
    });
  }

  /** Asks a second person (accounts:verify) to verify the documents and activate the account. */
  async requestActivation(actor: Actor, meta: RequestMeta, id: string, note: string) {
    return this.db.tx(async (client) => {
      const org = await this.load(client, id, true);
      this.need(actor, 'accounts:manage', org.homePath);
      if (org.status !== 'pending') throw conflict(`The account is ${org.status}.`);
      if (org.approvalId) throw conflict('Activation is already waiting for a second person.');
      const sites = (await client.query(`select gstin from accounts.sites where organisation_id = $1 and status = 'active'`, [id])).rows;
      const agreements = (await client.query(`select 1 from accounts.agreements where organisation_id = $1 and status = 'active'`, [id])).rowCount ?? 0;
      if (!sites.length) throw badRequest('Add at least one site first.');
      if (org.buyerType === 'business' && !sites.some((s) => s.gstin)) throw badRequest('A business account needs a site with a GSTIN.');
      if (org.buyerType === 'institution' && !sites.some((s) => s.gstin) && !agreements) throw badRequest('An institution needs a site with a GSTIN or an agreement on file.');
      const request = await this.approvals.create(client, actor, meta, {
        kind: 'accounts.organisation.activate', summary: `Activate ${org.buyerType} account ${org.legalName}`,
        payload: { organisationId: id, name: org.legalName, buyerType: org.buyerType, gstins: sites.map((s) => s.gstin).filter(Boolean), note },
        scopeNodeId: org.homeNodeId, requiredPermission: 'accounts:verify',
      });
      await client.query(`update accounts.organisations set approval_id = $2, version = version + 1, updated_at = now() where id = $1`, [id, request.approvalId]);
      return request;
    });
  }

  private checkTerms(terms?: PaymentTerms, rules?: BuyingRules) {
    if (terms && terms.method === 'credit' && !(terms.creditDays && terms.creditDays >= 7 && terms.creditDays <= 90)) throw badRequest('Credit needs between 7 and 90 days (Net 7 to Net 90).');
    if (terms && terms.method !== 'credit' && (terms.creditDays || terms.creditLimitPaise)) throw badRequest('Credit days and limit apply only to credit terms.');
    if (rules?.allowedCategoryIds && rules.allowedCategoryIds.length > 200) throw badRequest('At most 200 allowed categories.');
  }

  // ── sites ─────────────────────────────────────────────────────────────────────────────────────────────────────
  async addSite(actor: Actor, meta: RequestMeta, organisationId: string, input: SiteInput) {
    return this.db.tx(async (client) => {
      const org = await this.load(client, organisationId, true);
      this.need(actor, 'accounts:manage', org.homePath);
      if (org.status === 'closed') throw badRequest('The account is closed.');
      const facts = await this.siteFacts(client, input);
      const id = uuidv7();
      await client.query(
        `insert into accounts.sites (id, organisation_id, name, address, pincode, area_node_id, gstin, uses) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, organisationId, input.name, input.address, input.pincode ?? null, facts.areaNodeId, input.gstin ?? null, input.uses ?? 'both'],
      );
      await this.audit.write(client, actor, meta, { action: 'accounts.site.added', subjectType: 'accounts.organisation', subjectId: organisationId, scopeNodeId: org.homeNodeId, detail: { site: input.name, gstin: input.gstin ?? null } });
      return { id, ...input, areaNodeId: facts.areaNodeId, notes: facts.notes };
    });
  }

  async updateSite(actor: Actor, meta: RequestMeta, siteId: string, change: Partial<SiteInput> & { version: number; status?: 'active' | 'closed' }) {
    return this.db.tx(async (client) => {
      const site = (await client.query(`select ${SITE} from accounts.sites where id = $1 for update`, [siteId])).rows[0];
      if (!site) throw notFound('Site');
      const org = await this.load(client, site.organisationId);
      this.need(actor, 'accounts:manage', org.homePath);
      if (site.version !== change.version) throw stale();
      const next = { ...site, ...Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined)) };
      const facts = await this.siteFacts(client, next);
      await client.query(
        `update accounts.sites set name = $2, address = $3, pincode = $4, area_node_id = $5, gstin = $6, uses = $7, status = $8, version = version + 1, updated_at = now() where id = $1`,
        [siteId, next.name, next.address, next.pincode, facts.areaNodeId, next.gstin, next.uses, next.status],
      );
      await this.audit.write(client, actor, meta, { action: 'accounts.site.changed', subjectType: 'accounts.organisation', subjectId: site.organisationId, scopeNodeId: org.homeNodeId, detail: { site: next.name, ...change } });
      return { id: siteId, areaNodeId: facts.areaNodeId, notes: facts.notes };
    });
  }

  /** GSTIN check digit, state code against the area's state, and the area that serves the pincode. */
  private async siteFacts(db: Db, input: { pincode?: string | null; gstin?: string | null }) {
    const notes: string[] = [];
    if (input.gstin && !gstinValid(input.gstin)) throw badRequest('The GSTIN check digit does not match: check for a typing mistake.', [{ field: 'gstin', message: 'is not a valid GSTIN' }]);
    let areaNodeId: string | null = null;
    if (input.pincode) {
      const areas = (await db.query(`select id, path from geography.nodes where level = 'area' and status <> 'closed' and $1 = any(pincodes)`, [input.pincode])).rows;
      if (areas.length === 1) {
        areaNodeId = areas[0].id;
        const state = (await db.query(`select gst_state_code from geography.nodes where id = any($1::uuid[]) and level = 'state'`, [areas[0].path])).rows[0];
        if (input.gstin && state?.gst_state_code && state.gst_state_code !== input.gstin.slice(0, 2)) {
          throw badRequest(`This GSTIN is registered in state code ${input.gstin.slice(0, 2)}, but the site is in state code ${state.gst_state_code}. Use the GSTIN for the site's state.`, [{ field: 'gstin', message: 'belongs to another state' }]);
        }
      } else notes.push('No open area serves this pincode yet; the site is kept without an area.');
    }
    return { areaNodeId, notes };
  }

  // ── people ────────────────────────────────────────────────────────────────────────────────────────────────────
  async addMember(actor: Actor, meta: RequestMeta, organisationId: string, input: { personId: string; role: (typeof MEMBER_ROLES)[number]; siteIds?: string[] }) {
    return this.db.tx(async (client) => {
      const org = await this.load(client, organisationId, true);
      this.need(actor, 'accounts:manage', org.homePath);
      const person = (await client.query(`select name, status from identity.persons where id = $1`, [input.personId])).rows[0];
      if (!person) throw notFound('Person');
      if (person.status !== 'active') throw badRequest('That person is disabled.');
      const siteIds = input.siteIds ?? [];
      if (siteIds.length) {
        const found = (await client.query(`select count(*)::int as n from accounts.sites where organisation_id = $1 and id = any($2::uuid[]) and status = 'active'`, [organisationId, siteIds])).rows[0].n;
        if (found !== siteIds.length) throw badRequest('Some sites are not active sites of this account.');
      }
      const id = uuidv7();
      await client.query(`insert into accounts.members (id, organisation_id, person_id, role, site_ids, created_by) values ($1, $2, $3, $4, $5, $6)`, [id, organisationId, input.personId, input.role, siteIds, actor.personId])
        .catch((error: { code?: string }) => { throw error.code === '23505' ? conflict(`${person.name} already has the ${input.role} role here.`) : error; });
      await this.audit.write(client, actor, meta, { action: 'accounts.member.added', subjectType: 'accounts.organisation', subjectId: organisationId, scopeNodeId: org.homeNodeId, detail: { person: person.name, role: input.role, siteIds } });
      return { id, ...input, siteIds };
    });
  }

  async removeMember(actor: Actor, meta: RequestMeta, memberId: string) {
    return this.db.tx(async (client) => {
      const member = (await client.query(`select organisation_id, person_id, role, status from accounts.members where id = $1 for update`, [memberId])).rows[0];
      if (!member) throw notFound('Member');
      const org = await this.load(client, member.organisation_id);
      this.need(actor, 'accounts:manage', org.homePath);
      if (member.status !== 'active') return { id: memberId, status: member.status };
      await client.query(`update accounts.members set status = 'removed' where id = $1`, [memberId]);
      await this.audit.write(client, actor, meta, { action: 'accounts.member.removed', subjectType: 'accounts.organisation', subjectId: member.organisation_id, scopeNodeId: org.homeNodeId, detail: { personId: member.person_id, role: member.role } });
      return { id: memberId, status: 'removed' };
    });
  }

  // ── agreements ────────────────────────────────────────────────────────────────────────────────────────────────
  async addAgreement(actor: Actor, meta: RequestMeta, organisationId: string, input: { kind: (typeof AGREEMENT_KINDS)[number]; reference: string; validFrom?: string | null; validTo?: string | null; documentUrl?: string | null; note?: string | null }) {
    return this.db.tx(async (client) => {
      const org = await this.load(client, organisationId, true);
      this.need(actor, 'accounts:manage', org.homePath);
      if (input.validFrom && input.validTo && input.validTo < input.validFrom) throw badRequest('The agreement ends before it starts.');
      const id = uuidv7();
      await client.query(
        `insert into accounts.agreements (id, organisation_id, kind, reference, valid_from, valid_to, document_url, note, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [id, organisationId, input.kind, input.reference, input.validFrom ?? null, input.validTo ?? null, input.documentUrl ?? null, input.note ?? null, actor.personId],
      );
      await this.audit.write(client, actor, meta, { action: 'accounts.agreement.added', subjectType: 'accounts.organisation', subjectId: organisationId, scopeNodeId: org.homeNodeId, detail: { ...input } });
      return { id, ...input, status: 'active' };
    });
  }

  async endAgreement(actor: Actor, meta: RequestMeta, agreementId: string) {
    return this.db.tx(async (client) => {
      const agreement = (await client.query(`select organisation_id, reference from accounts.agreements where id = $1 for update`, [agreementId])).rows[0];
      if (!agreement) throw notFound('Agreement');
      const org = await this.load(client, agreement.organisation_id);
      this.need(actor, 'accounts:manage', org.homePath);
      await client.query(`update accounts.agreements set status = 'ended' where id = $1`, [agreementId]);
      await this.audit.write(client, actor, meta, { action: 'accounts.agreement.ended', subjectType: 'accounts.organisation', subjectId: agreement.organisation_id, scopeNodeId: org.homeNodeId, detail: { reference: agreement.reference } });
      return { id: agreementId, status: 'ended' };
    });
  }

  // ── buyer groups ──────────────────────────────────────────────────────────────────────────────────────────────
  private requireGroups(actor: Actor, manage: boolean) {
    if (!this.access.can(actor, manage ? 'accounts:manage' : 'accounts:read', PLATFORM)) throw forbidden();
  }

  async listGroups(actor: Actor) {
    this.requireGroups(actor, false);
    const { rows } = await this.db.pool.query(
      `select g.id, g.code, g.name, g.description, g.status, g.version,
              (select count(*)::int from accounts.group_members m where m.group_id = g.id) as "memberCount"
         from accounts.buyer_groups g order by g.status, g.name`);
    return { data: rows };
  }

  async getGroup(actor: Actor, id: string) {
    this.requireGroups(actor, false);
    const group = (await this.db.pool.query(`select id, code, name, description, status, version from accounts.buyer_groups where id = $1`, [id])).rows[0];
    if (!group) throw notFound('Buyer group');
    const members = (await this.db.pool.query(
      `select m.subject_type as "subjectType", m.subject_id as "subjectId", coalesce(p.name, o.legal_name) as name, m.added_at as "addedAt"
         from accounts.group_members m left join identity.persons p on m.subject_type = 'person' and p.id = m.subject_id
         left join accounts.organisations o on m.subject_type = 'organisation' and o.id = m.subject_id where m.group_id = $1 order by name`, [id])).rows;
    return { ...group, members };
  }

  async createGroup(actor: Actor, meta: RequestMeta, input: { code: string; name: string; description?: string }) {
    this.requireGroups(actor, true);
    return this.db.tx(async (client) => {
      const id = uuidv7();
      await client.query(`insert into accounts.buyer_groups (id, code, name, description) values ($1, $2, $3, $4)`, [id, input.code, input.name, input.description ?? ''])
        .catch((error: { code?: string }) => { throw error.code === '23505' ? conflict(`A buyer group with code ${input.code} exists.`) : error; });
      await this.audit.write(client, actor, meta, { action: 'accounts.group.created', subjectType: 'accounts.buyer_group', subjectId: id, detail: input });
      return { id, ...input, status: 'active', version: 1 };
    });
  }

  async updateGroup(actor: Actor, meta: RequestMeta, id: string, change: { version: number; name?: string; description?: string; status?: 'active' | 'retired' }) {
    this.requireGroups(actor, true);
    return this.db.tx(async (client) => {
      const group = (await client.query(`select version from accounts.buyer_groups where id = $1 for update`, [id])).rows[0];
      if (!group) throw notFound('Buyer group');
      if (group.version !== change.version) throw stale();
      await client.query(`update accounts.buyer_groups set name = coalesce($2, name), description = coalesce($3, description), status = coalesce($4, status), version = version + 1 where id = $1`,
        [id, change.name ?? null, change.description ?? null, change.status ?? null]);
      await this.audit.write(client, actor, meta, { action: 'accounts.group.changed', subjectType: 'accounts.buyer_group', subjectId: id, detail: change });
      return { id, ...change, version: change.version + 1 };
    });
  }

  async setGroupMember(actor: Actor, meta: RequestMeta, groupId: string, member: { subjectType: 'person' | 'organisation'; subjectId: string }, present: boolean) {
    this.requireGroups(actor, true);
    return this.db.tx(async (client) => {
      const group = (await client.query(`select name, status from accounts.buyer_groups where id = $1`, [groupId])).rows[0];
      if (!group) throw notFound('Buyer group');
      const table = member.subjectType === 'person' ? 'identity.persons' : 'accounts.organisations';
      if (!(await client.query(`select 1 from ${table} where id = $1`, [member.subjectId])).rowCount) throw notFound(member.subjectType === 'person' ? 'Person' : 'Account');
      if (present) {
        if (group.status !== 'active') throw badRequest('The group is retired.');
        await client.query(`insert into accounts.group_members (group_id, subject_type, subject_id, added_by) values ($1, $2, $3, $4) on conflict do nothing`, [groupId, member.subjectType, member.subjectId, actor.personId]);
      } else {
        await client.query(`delete from accounts.group_members where group_id = $1 and subject_type = $2 and subject_id = $3`, [groupId, member.subjectType, member.subjectId]);
      }
      await this.audit.write(client, actor, meta, { action: present ? 'accounts.group.member_added' : 'accounts.group.member_removed', subjectType: 'accounts.buyer_group', subjectId: groupId, detail: { group: group.name, ...member } });
      return { groupId, ...member, present };
    });
  }

  /** Who a buyer is, for pricing: buyer type, account status and every group they are in. */
  async buyerContext(db: Db, buyer: { organisationId?: string | null; personId?: string | null; buyerType?: BuyerType | null }) {
    let buyerType: BuyerType = buyer.buyerType ?? 'retail';
    let organisation: { id: string; name: string; status: string; homeNodeId: string } | null = null;
    if (buyer.organisationId) {
      const row = (await db.query(`select id, legal_name as name, status, buyer_type, home_node_id as "homeNodeId" from accounts.organisations where id = $1`, [buyer.organisationId])).rows[0];
      if (!row) throw notFound('Account');
      organisation = { id: row.id, name: row.name, status: row.status, homeNodeId: row.homeNodeId };
      buyerType = row.buyer_type;
    }
    const subjects: Array<[string, string]> = [];
    if (buyer.personId) subjects.push(['person', buyer.personId]);
    if (organisation) subjects.push(['organisation', organisation.id]);
    const groups = subjects.length ? (await db.query(
      `select distinct g.id, g.name from accounts.group_members m join accounts.buyer_groups g on g.id = m.group_id and g.status = 'active'
        where (m.subject_type, m.subject_id) in (${subjects.map((_, i) => `($${i * 2 + 1}, $${i * 2 + 2}::uuid)`).join(', ')})`, subjects.flat())).rows : [];
    return { buyerType, organisation, groups: groups as Array<{ id: string; name: string }> };
  }
}
