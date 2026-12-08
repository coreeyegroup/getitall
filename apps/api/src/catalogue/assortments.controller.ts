/**
 * HTTP endpoints for assortments (/api/v1/catalogue/assortments) and AMC templates (/api/v1/catalogue/amc-templates).
 *
 * Why it exists: the console manages institution assortments and annual maintenance contract templates through one API.
 * Purpose: parse and validate input, call AssortmentsService with the caller and request metadata, return JSON.
 * Must never: query the database or decide permissions (the service does both).
 * Dependencies: assortments.service, core (actor, validate). Consumers: app.module.
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, Meta, type Actor, type RequestMeta } from '../core/actor';
import { Input, UUID } from '../core/validate';
import { AMC_BUYER_TYPES, AMC_PARTS, AssortmentsService } from './assortments.service';

const CODE = /^[a-z0-9][a-z0-9-]{1,59}$/;
const CODE_HINT = 'must be 2 to 60 lowercase letters, digits or dashes';
const PAISE = { min: 0, max: 1_000_000_000_00 };

function buyerTypes(input: Input) {
  const list = input.stringArray('buyerTypes', { max: 3 });
  if (list && list.some((t) => !(AMC_BUYER_TYPES as readonly string[]).includes(t))) input.problem('buyerTypes', `must be some of ${AMC_BUYER_TYPES.join(', ')}`);
  return list as Array<(typeof AMC_BUYER_TYPES)[number]> | undefined;
}

@Controller('catalogue')
export class AssortmentsController {
  constructor(private readonly assortments: AssortmentsService) {}

  @Get('assortments')
  list(@CurrentActor() actor: Actor) { return this.assortments.list(actor); }

  @Get('assortments/:id')
  get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.assortments.get(actor, id); }

  @Post('assortments')
  create(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const assortment = { code: input.required('code', { pattern: CODE, patternHint: CODE_HINT }), name: input.required('name', { max: 120 }), description: input.string('description', { max: 2000 }) ?? '' };
    input.done();
    return this.assortments.create(actor, meta, assortment);
  }

  @Patch('assortments/:id')
  update(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = {
      version: input.integer('version', { required: true, min: 1 }) as number, name: input.string('name', { max: 120 }), description: input.string('description', { max: 2000 }),
      status: input.oneOf('status', ['active', 'retired'] as const),
    };
    input.done();
    return this.assortments.update(actor, meta, id, change);
  }

  @Post('assortments/:id/items') @HttpCode(200)
  setItems(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = { add: input.stringArray('add', { pattern: UUID, max: 5000 }) ?? [], remove: input.stringArray('remove', { pattern: UUID, max: 5000 }) ?? [] };
    input.done();
    return this.assortments.setItems(actor, meta, id, change);
  }

  @Post('assortments/:id/targets')
  addTarget(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const target = {
      targetType: input.oneOf('targetType', ['organisation', 'group'] as const, true) as 'organisation' | 'group', targetId: input.uuid('targetId', true) as string,
      restrictTo: input.boolean('restrictTo') ?? true,
    };
    input.done();
    return this.assortments.addTarget(actor, meta, id, target);
  }

  @Post('assortment-targets/:id/remove') @HttpCode(200)
  removeTarget(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.assortments.removeTarget(actor, meta, id); }

  @Get('amc-templates')
  listAmc(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const status = input.oneOf('status', ['draft', 'active', 'retired'] as const);
    input.done();
    return this.assortments.listAmc(actor, status);
  }

  @Get('amc-templates/:id')
  getAmc(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.assortments.getAmc(actor, id); }

  @Post('amc-templates')
  createAmc(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const amc = {
      code: input.required('code', { pattern: CODE, patternHint: CODE_HINT }), name: input.required('name', { max: 200 }), description: input.string('description', { max: 5000 }) ?? '',
      serviceItemIds: input.stringArray('serviceItemIds', { pattern: UUID, max: 50 }) ?? [], visitsPerYear: input.integer('visitsPerYear', { required: true, min: 0, max: 365 }) as number,
      responseHours: input.nullableInteger('responseHours', { min: 1, max: 720 }) ?? null, parts: input.oneOf('parts', AMC_PARTS) ?? 'charged',
      partsNote: input.string('partsNote', { max: 2000 }) ?? '', priceYearPaise: input.nullableInteger('priceYearPaise', PAISE) ?? null,
      priceMonthPaise: input.nullableInteger('priceMonthPaise', PAISE) ?? null, perSite: input.boolean('perSite') ?? true, buyerTypes: buyerTypes(input),
    };
    input.done();
    return this.assortments.createAmc(actor, meta, amc);
  }

  @Patch('amc-templates/:id')
  updateAmc(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = {
      version: input.integer('version', { required: true, min: 1 }) as number, name: input.string('name', { max: 200 }), description: input.string('description', { max: 5000 }),
      serviceItemIds: input.stringArray('serviceItemIds', { pattern: UUID, max: 50 }), visitsPerYear: input.integer('visitsPerYear', { min: 0, max: 365 }),
      responseHours: input.has('responseHours') ? (input.nullableInteger('responseHours', { min: 1, max: 720 }) ?? null) : undefined, parts: input.oneOf('parts', AMC_PARTS),
      partsNote: input.string('partsNote', { max: 2000 }), priceYearPaise: input.has('priceYearPaise') ? (input.nullableInteger('priceYearPaise', PAISE) ?? null) : undefined,
      priceMonthPaise: input.has('priceMonthPaise') ? (input.nullableInteger('priceMonthPaise', PAISE) ?? null) : undefined, perSite: input.boolean('perSite'),
      buyerTypes: buyerTypes(input), status: input.oneOf('status', ['draft', 'active', 'retired'] as const),
    };
    input.done();
    return this.assortments.updateAmc(actor, meta, id, change);
  }
}
