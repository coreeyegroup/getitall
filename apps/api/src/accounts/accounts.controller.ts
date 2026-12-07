/**
 * HTTP endpoints of buyer accounts under /api/v1/accounts: businesses and institutions, their sites, people and
 * agreements, activation by a second person, and buyer groups.
 *
 * Why it exists: the console (and later the shop and partner workspace) manage buyer accounts through one API.
 * Purpose: parse and validate input, call AccountsService with the caller and request metadata, return JSON.
 * Must never: query the database or decide permissions (the service does both).
 * Dependencies: accounts.service, core (actor, validate). Consumers: app.module.
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, Meta, type Actor, type RequestMeta } from '../core/actor';
import { Input } from '../core/validate';
import { AccountsService, AGREEMENT_KINDS, MEMBER_ROLES, ORGANISATION_TYPES, type BuyingRules, type PaymentTerms } from './accounts.service';

const CODE = /^[a-z0-9][a-z0-9-]{1,59}$/;
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PINCODE = /^[1-9][0-9]{5}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function paymentTerms(input: Input): PaymentTerms | undefined {
  const raw = input.raw('paymentTerms');
  if (raw === undefined) return undefined;
  const t = new Input(raw);
  const terms = { method: t.oneOf('method', ['prepaid', 'pay_on_delivery', 'credit'] as const, true), creditDays: t.integer('creditDays', { min: 7, max: 90 }), creditLimitPaise: t.integer('creditLimitPaise', { min: 0, max: 100_000_000_000 }) };
  try { t.done(); } catch { input.problem('paymentTerms', 'needs method (prepaid, pay_on_delivery or credit), and creditDays 7 to 90 for credit'); }
  return Object.fromEntries(Object.entries(terms).filter(([, v]) => v !== undefined)) as unknown as PaymentTerms;
}
function buyingRules(input: Input): BuyingRules | undefined {
  const raw = input.raw('buyingRules');
  if (raw === undefined) return undefined;
  const r = new Input(raw);
  const rules = { approvalAbovePaise: r.integer('approvalAbovePaise', { min: 0, max: 100_000_000_000 }), allowedCategoryIds: r.stringArray('allowedCategoryIds', { pattern: UUID, max: 200 }), monthlyBudgetPaisePerSite: r.integer('monthlyBudgetPaisePerSite', { min: 0, max: 100_000_000_000 }) };
  try { r.done(); } catch { input.problem('buyingRules', 'has an invalid value'); }
  return Object.fromEntries(Object.entries(rules).filter(([, v]) => v !== undefined)) as BuyingRules;
}

@Controller('accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @Get('organisations')
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = { buyerType: input.oneOf('buyerType', ['business', 'institution'] as const), status: input.oneOf('status', ['pending', 'active', 'suspended', 'closed'] as const), q: input.string('q', { max: 60 }), limit: input.integer('limit', { min: 1, max: 500 }) ?? 200 };
    input.done();
    return this.accounts.list(actor, filter);
  }

  @Get('organisations/:id')
  get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.accounts.get(actor, id); }

  @Post('organisations')
  create(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const org = {
      buyerType: input.oneOf('buyerType', ['business', 'institution'] as const, true) as 'business' | 'institution',
      type: input.oneOf('type', ORGANISATION_TYPES, true) as (typeof ORGANISATION_TYPES)[number],
      legalName: input.required('legalName', { max: 200 }), tradeName: input.string('tradeName', { max: 200 }) ?? null,
      pan: input.string('pan', { pattern: PAN, patternHint: 'must be a PAN such as ABCDE1234F' }) ?? null,
      homeNodeId: input.uuid('homeNodeId', true) as string, paymentTerms: paymentTerms(input), buyingRules: buyingRules(input),
    };
    input.done();
    return this.accounts.create(actor, meta, org);
  }

  @Patch('organisations/:id')
  update(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = {
      version: input.integer('version', { required: true, min: 1 }) as number, legalName: input.string('legalName', { max: 200 }),
      tradeName: input.has('tradeName') ? (input.string('tradeName', { max: 200 }) ?? null) : undefined,
      pan: input.has('pan') ? (input.string('pan', { pattern: PAN, patternHint: 'must be a PAN such as ABCDE1234F' }) ?? null) : undefined,
      type: input.oneOf('type', ORGANISATION_TYPES), paymentTerms: paymentTerms(input), buyingRules: buyingRules(input),
      status: input.oneOf('status', ['active', 'suspended', 'closed'] as const),
    };
    input.done();
    return this.accounts.update(actor, meta, id, change);
  }

  @Post('organisations/:id/activate') @HttpCode(200)
  activate(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const note = input.required('note', { max: 1000 });
    input.done();
    return this.accounts.requestActivation(actor, meta, id, note);
  }

  @Post('organisations/:id/sites')
  addSite(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const site = {
      name: input.required('name', { max: 120 }), address: input.required('address', { max: 500 }), pincode: input.string('pincode', { pattern: PINCODE, patternHint: 'must be a 6-digit pincode' }) ?? null,
      gstin: input.string('gstin', { pattern: GSTIN, patternHint: 'must be a 15-character GSTIN' }) ?? null, uses: input.oneOf('uses', ['billing', 'shipping', 'both'] as const),
    };
    input.done();
    return this.accounts.addSite(actor, meta, id, site);
  }

  @Patch('sites/:id')
  updateSite(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = {
      version: input.integer('version', { required: true, min: 1 }) as number, name: input.string('name', { max: 120 }), address: input.string('address', { max: 500 }),
      pincode: input.has('pincode') ? (input.string('pincode', { pattern: PINCODE }) ?? null) : undefined,
      gstin: input.has('gstin') ? (input.string('gstin', { pattern: GSTIN, patternHint: 'must be a 15-character GSTIN' }) ?? null) : undefined,
      uses: input.oneOf('uses', ['billing', 'shipping', 'both'] as const), status: input.oneOf('status', ['active', 'closed'] as const),
    };
    input.done();
    return this.accounts.updateSite(actor, meta, id, change);
  }

  @Post('organisations/:id/members')
  addMember(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const member = { personId: input.uuid('personId', true) as string, role: input.oneOf('role', MEMBER_ROLES, true) as (typeof MEMBER_ROLES)[number], siteIds: input.stringArray('siteIds', { pattern: UUID, max: 200 }) };
    input.done();
    return this.accounts.addMember(actor, meta, id, member);
  }

  @Post('members/:id/remove') @HttpCode(200)
  removeMember(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.accounts.removeMember(actor, meta, id); }

  @Post('organisations/:id/agreements')
  addAgreement(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const agreement = {
      kind: input.oneOf('kind', AGREEMENT_KINDS, true) as (typeof AGREEMENT_KINDS)[number], reference: input.required('reference', { max: 120 }),
      validFrom: input.string('validFrom', { pattern: DAY, patternHint: 'must be a date (YYYY-MM-DD)' }) ?? null, validTo: input.string('validTo', { pattern: DAY, patternHint: 'must be a date (YYYY-MM-DD)' }) ?? null,
      documentUrl: input.string('documentUrl', { max: 1000, pattern: /^https:\/\/\S+$/, patternHint: 'must be an https link' }) ?? null, note: input.string('note', { max: 1000 }) ?? null,
    };
    input.done();
    return this.accounts.addAgreement(actor, meta, id, agreement);
  }

  @Post('agreements/:id/end') @HttpCode(200)
  endAgreement(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.accounts.endAgreement(actor, meta, id); }

  // ── buyer groups ──
  @Get('groups')
  groups(@CurrentActor() actor: Actor) { return this.accounts.listGroups(actor); }

  @Get('groups/:id')
  group(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.accounts.getGroup(actor, id); }

  @Post('groups')
  createGroup(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const group = { code: input.required('code', { pattern: CODE, patternHint: 'must be lower-case letters, digits and dashes' }), name: input.required('name', { max: 120 }), description: input.string('description', { max: 1000 }) };
    input.done();
    return this.accounts.createGroup(actor, meta, group);
  }

  @Patch('groups/:id')
  updateGroup(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = { version: input.integer('version', { required: true, min: 1 }) as number, name: input.string('name', { max: 120 }), description: input.string('description', { max: 1000 }), status: input.oneOf('status', ['active', 'retired'] as const) };
    input.done();
    return this.accounts.updateGroup(actor, meta, id, change);
  }

  @Post('groups/:id/members') @HttpCode(200)
  addGroupMember(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const member = { subjectType: input.oneOf('subjectType', ['person', 'organisation'] as const, true) as 'person' | 'organisation', subjectId: input.uuid('subjectId', true) as string };
    const present = input.boolean('present') ?? true;
    input.done();
    return this.accounts.setGroupMember(actor, meta, id, member, present);
  }
}
