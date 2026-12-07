/**
 * HTTP endpoints of the catalogue under /api/v1/catalogue: categories, attributes, brands, skills, products and
 * services, publishing, and availability by place.
 *
 * Why it exists: the console, bulk upload and (from 0.24.0) partner workspaces change the catalogue through one API.
 * Purpose: parse and validate input, call CatalogueService with the caller and request metadata, return JSON.
 * Must never: query the database or decide permissions (the service does both).
 * Dependencies: catalogue.service, ./content (enums), core (actor, validate). Consumers: app.module.
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { CurrentActor, Meta, type Actor, type RequestMeta } from '../core/actor';
import { Input } from '../core/validate';
import { CatalogueService } from './catalogue.service';
import { ATTRIBUTE_TYPES, BUYER_TYPES, type BuyerType } from './content';

const CODE = /^[a-z0-9][a-z0-9-]{1,59}$/;
const ITEM_CODE = /^[a-z0-9][a-z0-9-]{1,79}$/;
const ATTRIBUTE_CODE = /^[a-z][a-z0-9_]{0,39}$/;
const HSN = /^[0-9]{4,8}$/;
const KINDS = ['product', 'service', 'both'] as const;
const STATUSES = ['active', 'retired'] as const;
const codeHint = 'must be lower-case letters, digits and dashes (e.g. kitchen-appliances)';
const limitOf = (input: Input, max = 200) => input.integer('limit', { min: 1, max }) ?? 50;

function buyerTypes(input: Input, field = 'buyerTypes'): BuyerType[] | undefined {
  const list = input.stringArray(field, { max: 3 });
  if (list && list.some((t) => !(BUYER_TYPES as readonly string[]).includes(t))) input.problem(field, `may hold only ${BUYER_TYPES.join(', ')}`);
  if (list && !list.length) input.problem(field, 'needs at least one buyer type');
  return list as BuyerType[] | undefined;
}

@Controller('catalogue')
export class CatalogueController {
  constructor(private readonly catalogue: CatalogueService) {}

  // ── categories and attributes ──
  @Get('categories')
  categories(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = { kind: input.oneOf('kind', ['product', 'service'] as const), status: input.oneOf('status', STATUSES) };
    input.done();
    return this.catalogue.listCategories(actor, filter);
  }

  @Get('categories/:id')
  category(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.catalogue.getCategory(actor, id); }

  @Post('categories')
  createCategory(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const category = {
      parentId: input.uuid('parentId') ?? null,
      code: input.required('code', { pattern: CODE, patternHint: codeHint }),
      name: input.required('name', { max: 120 }),
      kind: input.oneOf('kind', KINDS, true) as (typeof KINDS)[number],
      description: input.string('description', { max: 2000 }),
      hsnSac: input.string('hsnSac', { pattern: HSN, patternHint: 'must be 4 to 8 digits' }),
      gstRateBp: input.integer('gstRateBp', { min: 0, max: 2800 }),
      packagedGoods: input.boolean('packagedGoods'),
      returnDays: input.integer('returnDays', { min: 0, max: 365 }),
      buyerTypes: buyerTypes(input),
      requiredDocuments: input.stringArray('requiredDocuments', { max: 20 }),
      sortOrder: input.integer('sortOrder', { min: 0, max: 100000 }),
    };
    input.done();
    return this.catalogue.createCategory(actor, meta, category);
  }

  @Patch('categories/:id')
  updateCategory(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = {
      version: input.integer('version', { required: true, min: 1 }) as number,
      name: input.string('name', { max: 120 }),
      description: input.string('description', { max: 2000 }) ?? (input.raw('description') === '' ? '' : undefined),
      hsnSac: input.raw('hsnSac') === null ? null : input.string('hsnSac', { pattern: HSN, patternHint: 'must be 4 to 8 digits' }),
      gstRateBp: input.nullableInteger('gstRateBp', { min: 0, max: 2800 }),
      packagedGoods: input.boolean('packagedGoods'),
      returnDays: input.nullableInteger('returnDays', { min: 0, max: 365 }),
      buyerTypes: buyerTypes(input),
      requiredDocuments: input.stringArray('requiredDocuments', { max: 20 }),
      sortOrder: input.integer('sortOrder', { min: 0, max: 100000 }),
      status: input.oneOf('status', STATUSES),
    };
    input.done();
    return this.catalogue.updateCategory(actor, meta, id, change);
  }

  @Post('categories/:id/attributes')
  createAttribute(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const attribute = {
      code: input.required('code', { pattern: ATTRIBUTE_CODE, patternHint: 'must be lower-case letters, digits and underscores, starting with a letter' }),
      name: input.required('name', { max: 80 }),
      type: input.oneOf('type', ATTRIBUTE_TYPES, true) as (typeof ATTRIBUTE_TYPES)[number],
      unit: input.string('unit', { max: 20 }),
      options: input.stringArray('options', { max: 100 }),
      required: input.boolean('required'), shown: input.boolean('shown'), filter: input.boolean('filter'), variant: input.boolean('variant'),
      sortOrder: input.integer('sortOrder', { min: 0, max: 100000 }),
    };
    input.done();
    return this.catalogue.createAttribute(actor, meta, id, attribute);
  }

  @Patch('attributes/:id')
  updateAttribute(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = {
      version: input.integer('version', { required: true, min: 1 }) as number,
      name: input.string('name', { max: 80 }), unit: input.raw('unit') === null ? null : input.string('unit', { max: 20 }),
      options: input.stringArray('options', { max: 100 }),
      required: input.boolean('required'), shown: input.boolean('shown'), filter: input.boolean('filter'), variant: input.boolean('variant'),
      sortOrder: input.integer('sortOrder', { min: 0, max: 100000 }), status: input.oneOf('status', STATUSES),
    };
    input.done();
    return this.catalogue.updateAttribute(actor, meta, id, change);
  }

  // ── brands and skills ──
  @Get('brands')
  brands(@CurrentActor() actor: Actor) { return this.catalogue.listReference(actor, 'brands'); }

  @Post('brands')
  createBrand(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const brand = { code: input.required('code', { pattern: CODE, patternHint: codeHint }), name: input.required('name', { max: 120 }), authorisedSellersOnly: input.boolean('authorisedSellersOnly'), ownerPartnerId: input.uuid('ownerPartnerId') ?? null };
    input.done();
    return this.catalogue.createReference(actor, meta, 'brands', brand);
  }

  @Patch('brands/:id')
  updateBrand(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = { version: input.integer('version', { required: true, min: 1 }) as number, name: input.string('name', { max: 120 }), authorisedSellersOnly: input.boolean('authorisedSellersOnly'), ownerPartnerId: input.has('ownerPartnerId') ? (input.uuid('ownerPartnerId') ?? null) : undefined, status: input.oneOf('status', STATUSES) };
    input.done();
    return this.catalogue.updateReference(actor, meta, 'brands', id, change);
  }

  @Get('skills')
  skills(@CurrentActor() actor: Actor) { return this.catalogue.listReference(actor, 'skills'); }

  @Post('skills')
  createSkill(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const skill = { code: input.required('code', { pattern: CODE, patternHint: codeHint }), name: input.required('name', { max: 120 }), description: input.string('description', { max: 1000 }) };
    input.done();
    return this.catalogue.createReference(actor, meta, 'skills', skill);
  }

  @Patch('skills/:id')
  updateSkill(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = { version: input.integer('version', { required: true, min: 1 }) as number, name: input.string('name', { max: 120 }), description: input.string('description', { max: 1000 }), status: input.oneOf('status', STATUSES) };
    input.done();
    return this.catalogue.updateReference(actor, meta, 'skills', id, change);
  }

  // ── products and services ──
  @Get('items')
  items(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = {
      kind: input.oneOf('kind', ['product', 'service'] as const), categoryId: input.uuid('categoryId'),
      status: input.oneOf('status', ['draft', 'live', 'paused', 'retired'] as const), q: input.string('q', { max: 60 }),
      review: input.boolean('review'), limit: limitOf(input, 500),
    };
    input.done();
    return this.catalogue.listItems(actor, filter);
  }

  @Get('items/:id')
  item(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.catalogue.getItem(actor, id); }

  @Post('items')
  createItem(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const item = {
      kind: input.oneOf('kind', ['product', 'service'] as const, true) as 'product' | 'service',
      categoryId: input.uuid('categoryId', true) as string,
      code: input.required('code', { pattern: ITEM_CODE, patternHint: 'must be lower-case letters, digits and dashes (e.g. philips-hl7756)' }),
      name: input.required('name', { max: 200 }),
    };
    input.done();
    return this.catalogue.createItem(actor, meta, item);
  }

  /** The whole working copy; the server keeps ids of variants, packs and add-ons and gives new ones theirs. */
  @Put('items/:id/draft')
  saveDraft(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const categoryId = input.uuid('categoryId');
    input.done();
    return this.catalogue.saveDraft(actor, meta, id, input.raw('draft'), { categoryId });
  }

  @Get('items/:id/check')
  check(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.catalogue.checkDraft(actor, id); }

  @Post('items/:id/submit') @HttpCode(200)
  submit(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.catalogue.submit(actor, meta, id); }

  @Post('items/:id/withdraw') @HttpCode(200)
  withdraw(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.catalogue.withdraw(actor, meta, id); }

  @Post('items/:id/discard-draft') @HttpCode(200)
  discard(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.catalogue.discardDraft(actor, meta, id); }

  @Post('items/:id/status') @HttpCode(200)
  status(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const status = input.oneOf('status', ['live', 'paused', 'retired'] as const, true) as 'live' | 'paused' | 'retired';
    input.done();
    return this.catalogue.setStatus(actor, meta, id, status);
  }

  // ── availability ──
  @Get('availability')
  switches(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const nodeId = input.uuid('nodeId') ?? null;
    input.done();
    return this.catalogue.listSwitches(actor, nodeId);
  }

  @Put('availability')
  setSwitch(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const change = {
      subjectType: input.oneOf('subjectType', ['category', 'item'] as const, true) as 'category' | 'item',
      subjectId: input.uuid('subjectId', true) as string,
      nodeId: input.uuid('nodeId') ?? null,
      kind: input.oneOf('kind', ['on', 'off', 'inherit'] as const, true) as 'on' | 'off' | 'inherit',
      buyerTypes: buyerTypes(input) ?? null,
      validFrom: input.date('validFrom') ?? null,
      validTo: input.date('validTo') ?? null,
      note: input.string('note', { max: 500 }) ?? null,
    };
    if (change.validFrom && change.validTo && change.validTo <= change.validFrom) input.problem('validTo', 'must be after validFrom');
    input.done();
    return this.catalogue.setSwitch(actor, meta, change);
  }

  @Get('availability/explain')
  explain(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const itemId = input.uuid('itemId', true) as string;
    const nodeId = input.uuid('nodeId', true) as string;
    const buyerType = input.oneOf('buyerType', BUYER_TYPES);
    input.done();
    return this.catalogue.explain(actor, itemId, nodeId, buyerType);
  }
}
