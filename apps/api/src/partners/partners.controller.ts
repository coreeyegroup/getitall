/**
 * HTTP endpoints of partners under /api/v1/partners: the partner file and its parts, verification by part,
 * activation by a second person, agreements, staff, categories, coverage, offers, expiring documents, and the
 * partner workspace ("my partners").
 *
 * Why it exists: the console (and the partner workspace) manage partners through one API.
 * Purpose: parse and validate input, call PartnersService with the caller and request metadata, return JSON.
 * Must never: query the database or decide permissions (the service does both), or echo a bank account number.
 * Dependencies: partners.service, core (actor, validate). Consumers: app.module.
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, Meta, type Actor, type RequestMeta } from '../core/actor';
import { badRequest } from '../core/errors';
import { Input } from '../core/validate';
import { CONSTITUTIONS, PARTS, PartnersService, STAFF_ROLES, type Part } from './partners.service';
import { PARTNER_TYPES, type PartnerType } from './rules';

const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const PHONE = /^[6-9][0-9]{9}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const PINCODE = /^[1-9][0-9]{5}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DOC = /^[a-z][a-z0-9_]{1,39}$/;
const IFSC = /^[A-Za-z]{4}0[A-Za-z0-9]{6}$/;
const HTTPS = /^https:\/\/\S+$/;
const TAX: Record<string, RegExp> = { pan: PAN, gstin: /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, udyam: /^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$/ };

function types(input: Input, required: boolean): PartnerType[] | undefined {
  const list = input.stringArray('types', { max: 5 });
  if (list === undefined) { if (required) input.problem('types', 'is required'); return undefined; }
  if (!list.length || list.some((t) => !(PARTNER_TYPES as readonly string[]).includes(t))) input.problem('types', `must be one or more of ${PARTNER_TYPES.join(', ')}`);
  return list as PartnerType[];
}

@Controller('partners')
export class PartnersController {
  constructor(private readonly partners: PartnersService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = { status: input.oneOf('status', ['applicant', 'active', 'suspended', 'closed'] as const), type: input.oneOf('type', PARTNER_TYPES), q: input.string('q', { max: 60 }), limit: input.integer('limit', { min: 1, max: 500 }) ?? 200 };
    input.done();
    return this.partners.list(actor, filter);
  }

  @Get('mine')
  mine(@CurrentActor() actor: Actor) { return this.partners.mine(actor); }

  @Get('documents/expiring')
  expiring(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const days = input.integer('days', { min: 0, max: 365 });
    input.done();
    return this.partners.expiring(actor, days);
  }

  @Get('agreements')
  agreements(@Query() query: unknown) {
    const input = new Input(query);
    const partnerType = input.oneOf('partnerType', PARTNER_TYPES);
    input.done();
    return this.partners.listAgreements(partnerType);
  }

  @Post('agreements')
  createAgreement(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const agreement = {
      partnerType: input.oneOf('partnerType', PARTNER_TYPES, true) as PartnerType, title: input.required('title', { max: 200 }), body: input.required('body', { max: 100_000 }),
      commissionBp: input.integer('commissionBp', { min: 0, max: 10_000 }) ?? null, feeTerms: input.string('feeTerms', { max: 2000 }) ?? '',
    };
    input.done();
    if (agreement.title.length < 2) throw badRequest('The title is too short.', [{ field: 'title', message: 'needs at least 2 characters' }]);
    if (agreement.body.length < 10) throw badRequest('The agreement text is too short.', [{ field: 'body', message: 'needs at least 10 characters' }]);
    return this.partners.createAgreement(actor, meta, agreement);
  }

  @Post('agreements/:id/publish') @HttpCode(200)
  publishAgreement(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.partners.publishAgreement(actor, meta, id); }

  @Get('offers')
  offers(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const itemId = input.uuid('itemId', true) as string;
    const nodeId = input.uuid('nodeId');
    input.done();
    return this.partners.offersForItem(actor, itemId, nodeId);
  }

  @Patch('offers/:id')
  updateOffer(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = {
      version: input.integer('version', { required: true, min: 1 }) as number,
      priceListId: input.has('priceListId') ? (input.uuid('priceListId') ?? null) : undefined,
      minOrderQty: input.integer('minOrderQty', { min: 1, max: 1_000_000 }),
      leadTimeHours: input.has('leadTimeHours') ? (input.nullableInteger('leadTimeHours', { min: 0, max: 8760 }) ?? null) : undefined,
      note: input.has('note') ? (input.string('note', { max: 500 }) ?? null) : undefined,
      status: input.oneOf('status', ['active', 'paused', 'retired'] as const),
    };
    input.done();
    return this.partners.updateOffer(actor, meta, id, change);
  }

  @Post('parts/:part/:id/decide') @HttpCode(200)
  decide(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('part') part: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    if (!(PARTS as readonly string[]).includes(part)) throw badRequest(`The part must be one of ${PARTS.join(', ')}.`);
    const input = new Input(body);
    const decision = { decision: input.oneOf('decision', ['verified', 'rejected'] as const, true) as 'verified' | 'rejected', reason: input.required('reason', { max: 1000 }), alone: input.boolean('alone') ?? false };
    input.done();
    if (decision.reason.trim().length < 3) throw badRequest('Say what was checked, or why it was rejected.', [{ field: 'reason', message: 'is too short' }]);
    return this.partners.decide(actor, meta, part as Part, id, decision);
  }

  @Post('tax-ids/:id/remove') @HttpCode(200)
  removeTaxId(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.partners.removeTaxId(actor, meta, id); }

  @Post('documents/:id/remove') @HttpCode(200)
  removeDocument(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.partners.removeDocument(actor, meta, id); }

  @Post('staff/:id/remove') @HttpCode(200)
  removeStaff(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.partners.removeStaff(actor, meta, id); }

  @Post('categories/:id/remove') @HttpCode(200)
  removeCategory(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.partners.removeCategory(actor, meta, id); }

  @Post('coverage/:id/remove') @HttpCode(200)
  removeCoverage(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.partners.removeCoverage(actor, meta, id); }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.partners.get(actor, id); }

  @Post()
  create(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const partner = {
      legalName: input.required('legalName', { max: 200 }), tradeName: input.string('tradeName', { max: 200 }) ?? null,
      constitution: input.oneOf('constitution', CONSTITUTIONS, true) as (typeof CONSTITUTIONS)[number], types: types(input, true) as PartnerType[],
      homeNodeId: input.uuid('homeNodeId', true) as string, phone: input.string('phone', { pattern: PHONE, patternHint: 'must be a 10-digit mobile number' }) ?? null,
      email: input.string('email', { max: 200, pattern: EMAIL, patternHint: 'must be an email address' }) ?? null, address: input.string('address', { max: 500 }) ?? null,
      pincode: input.string('pincode', { pattern: PINCODE, patternHint: 'must be a 6-digit pincode' }) ?? null,
    };
    input.done();
    return this.partners.create(actor, meta, partner);
  }

  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const optional = (field: string, options: { max?: number; pattern?: RegExp; patternHint?: string }) => (input.has(field) ? (input.string(field, options) ?? null) : undefined);
    const change = {
      version: input.integer('version', { required: true, min: 1 }) as number, legalName: input.string('legalName', { max: 200 }), tradeName: optional('tradeName', { max: 200 }),
      constitution: input.oneOf('constitution', CONSTITUTIONS), types: types(input, false), phone: optional('phone', { pattern: PHONE, patternHint: 'must be a 10-digit mobile number' }),
      email: optional('email', { max: 200, pattern: EMAIL }), address: optional('address', { max: 500 }), pincode: optional('pincode', { pattern: PINCODE }),
    };
    input.done();
    return this.partners.update(actor, meta, id, change);
  }

  @Post(':id/status') @HttpCode(200)
  setStatus(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = { version: input.integer('version', { required: true, min: 1 }) as number, status: input.oneOf('status', ['active', 'suspended', 'closed'] as const, true) as 'active' | 'suspended' | 'closed', reason: input.required('reason', { max: 1000 }) };
    input.done();
    return this.partners.setStatus(actor, meta, id, change);
  }

  @Post(':id/activate') @HttpCode(200)
  activate(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const note = input.required('note', { max: 1000 });
    input.done();
    return this.partners.requestActivation(actor, meta, id, note);
  }

  @Post(':id/tax-ids')
  addTaxId(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const kind = input.oneOf('kind', ['pan', 'gstin', 'udyam'] as const, true) as 'pan' | 'gstin' | 'udyam';
    const value = (input.required('value', { max: 20 }) ?? '').toUpperCase().trim();
    input.done();
    if (!TAX[kind].test(value)) throw badRequest(`That is not a valid ${kind.toUpperCase()}.`, [{ field: 'value', message: `is not a ${kind.toUpperCase()}` }]);
    return this.partners.addTaxId(actor, meta, id, { kind, value });
  }

  @Post(':id/bank-accounts')
  addBankAccount(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const bank = {
      holderName: input.required('holderName', { max: 200 }), ifsc: (input.required('ifsc', { pattern: IFSC, patternHint: 'must be an IFSC such as HDFC0001234' }) ?? '').toUpperCase(),
      accountNumber: input.secret('accountNumber', 18), method: (input.oneOf('method', ['cancelled_cheque', 'penny_drop'] as const) ?? 'cancelled_cheque') as 'cancelled_cheque' | 'penny_drop',
    };
    input.done();
    return this.partners.addBankAccount(actor, meta, id, bank);
  }

  @Post(':id/documents')
  addDocument(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const doc = {
      docType: input.required('docType', { pattern: DOC, patternHint: 'must be a short code such as fssai or brand_authorisation' }),
      categoryId: input.uuid('categoryId') ?? null, brandId: input.uuid('brandId') ?? null, number: input.string('number', { max: 80 }) ?? null,
      issuedOn: input.string('issuedOn', { pattern: DAY, patternHint: 'must be a date (YYYY-MM-DD)' }) ?? null, expiresOn: input.string('expiresOn', { pattern: DAY, patternHint: 'must be a date (YYYY-MM-DD)' }) ?? null,
      fileUrl: input.string('fileUrl', { max: 1000, pattern: HTTPS, patternHint: 'must be an https link' }) ?? null, note: input.string('note', { max: 500 }) ?? null,
    };
    input.done();
    return this.partners.addDocument(actor, meta, id, doc);
  }

  @Post(':id/agreements/:versionId/accept') @HttpCode(200)
  accept(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Param('versionId', ParseUUIDPipe) versionId: string) {
    return this.partners.accept(actor, meta, id, versionId);
  }

  @Post(':id/staff')
  addStaff(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const staff = { personId: input.uuid('personId', true) as string, role: input.oneOf('role', STAFF_ROLES, true) as (typeof STAFF_ROLES)[number] };
    input.done();
    return this.partners.addStaff(actor, meta, id, staff);
  }

  @Post(':id/categories')
  requestCategory(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const categoryId = input.uuid('categoryId', true) as string;
    input.done();
    return this.partners.requestCategory(actor, meta, id, categoryId);
  }

  @Post(':id/coverage')
  addCoverage(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const coverage = { nodeId: input.uuid('nodeId', true) as string, pincodes: input.stringArray('pincodes', { pattern: PINCODE, max: 500 }) };
    input.done();
    return this.partners.addCoverage(actor, meta, id, coverage);
  }

  @Post(':id/offers')
  createOffer(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const offer = {
      itemId: input.uuid('itemId', true) as string, nodeId: input.uuid('nodeId') ?? null, priceListId: input.uuid('priceListId') ?? null,
      minOrderQty: input.integer('minOrderQty', { min: 1, max: 1_000_000 }), leadTimeHours: input.nullableInteger('leadTimeHours', { min: 0, max: 8760 }) ?? null,
      note: input.string('note', { max: 500 }) ?? null,
    };
    input.done();
    return this.partners.createOffer(actor, meta, id, offer);
  }
}
