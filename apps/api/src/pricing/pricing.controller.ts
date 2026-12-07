/**
 * HTTP endpoints of pricing under /api/v1/pricing: price lists and lines, rules, price history, the "which price
 * and why" resolver, and quotes.
 *
 * Why it exists: the console (and later checkout, booking and partner workspaces) set and read prices through one API.
 * Purpose: parse and validate input (money as whole paise, rates as basis points), call PricingService, return JSON.
 * Must never: query the database or decide permissions (the service does both); accept fractional money.
 * Dependencies: pricing.service, core (actor, validate). Consumers: app.module.
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { CurrentActor, Meta, type Actor, type RequestMeta } from '../core/actor';
import { Input } from '../core/validate';
import { PricingService, type QuoteLineInput } from './pricing.service';
import type { Break, BuyerType, TargetType } from './rules';

const CODE = /^[a-z0-9][a-z0-9-]{1,59}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PAISE = 10_000_000_000;
const BUYER_TYPES = ['retail', 'business', 'institution'] as const;
const OPTIONS = ['single', 'good', 'better', 'best'] as const;

function breaks(input: Input): Break[] | undefined {
  const raw = input.raw('breaks');
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > 20) { input.problem('breaks', 'must be a list of at most 20 { minQty, pricePaise }'); return undefined; }
  return raw.map((b, i) => {
    const r = new Input(b);
    const value = { minQty: r.integer('minQty', { required: true, min: 2, max: 1_000_000 }) as number, pricePaise: r.integer('pricePaise', { required: true, min: 1, max: MAX_PAISE }) as number };
    try { r.done(); } catch { input.problem(`breaks[${i}]`, 'needs minQty of at least 2 and pricePaise above zero'); }
    return value;
  });
}

@Controller('pricing')
export class PricingController {
  constructor(private readonly pricing: PricingService) {}

  @Get('lists')
  lists(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = { status: input.oneOf('status', ['draft', 'active', 'retired'] as const), targetType: input.oneOf('targetType', ['everyone', 'buyer_type', 'group', 'organisation'] as const), q: input.string('q', { max: 60 }), sellerId: input.uuid('sellerId') };
    input.done();
    return this.pricing.listLists(actor, filter);
  }

  @Get('lists/:id')
  list(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.pricing.getList(actor, id); }

  @Post('lists')
  createList(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const targetType = input.oneOf('targetType', ['everyone', 'buyer_type', 'group', 'organisation'] as const, true) as TargetType;
    const list = {
      code: input.required('code', { pattern: CODE, patternHint: 'must be lower-case letters, digits and dashes' }), name: input.required('name', { max: 120 }), targetType,
      targetBuyerType: (input.oneOf('targetBuyerType', BUYER_TYPES) ?? null) as BuyerType | null, targetGroupId: input.uuid('targetGroupId') ?? null, targetOrganisationId: input.uuid('targetOrganisationId') ?? null,
      nodeId: input.uuid('nodeId') ?? null, includesGst: input.boolean('includesGst') ?? true, validFrom: input.date('validFrom') ?? null, validTo: input.date('validTo') ?? null, note: input.string('note', { max: 500 }) ?? null,
      sellerId: input.uuid('sellerId') ?? null,
    };
    if ((targetType === 'buyer_type') !== !!list.targetBuyerType) input.problem('targetBuyerType', 'is needed for, and only for, a buyer-type list');
    if ((targetType === 'group') !== !!list.targetGroupId) input.problem('targetGroupId', 'is needed for, and only for, a buyer-group list');
    if ((targetType === 'organisation') !== !!list.targetOrganisationId) input.problem('targetOrganisationId', 'is needed for, and only for, an account list');
    if (list.validFrom && list.validTo && list.validTo <= list.validFrom) input.problem('validTo', 'must be after validFrom');
    input.done();
    return this.pricing.createList(actor, meta, list);
  }

  @Patch('lists/:id')
  updateList(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = {
      version: input.integer('version', { required: true, min: 1 }) as number, name: input.string('name', { max: 120 }), includesGst: input.boolean('includesGst'),
      validFrom: input.has('validFrom') ? (input.date('validFrom') ?? null) : undefined, validTo: input.has('validTo') ? (input.date('validTo') ?? null) : undefined,
      note: input.has('note') ? (input.string('note', { max: 500 }) ?? null) : undefined, status: input.oneOf('status', ['active', 'retired'] as const),
    };
    input.done();
    return this.pricing.updateList(actor, meta, id, change);
  }

  @Put('lists/:id/lines')
  setLine(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const line = {
      variantId: input.uuid('variantId', true) as string, packId: input.uuid('packId') ?? null, pricePaise: input.integer('pricePaise', { required: true, min: 1, max: MAX_PAISE }) as number,
      strikePaise: input.nullableInteger('strikePaise', { min: 1, max: MAX_PAISE }) ?? null, breaks: breaks(input), minQty: input.integer('minQty', { min: 1, max: 1_000_000 }),
      maxQty: input.nullableInteger('maxQty', { min: 1, max: 1_000_000 }) ?? null, stepQty: input.integer('stepQty', { min: 1, max: 100_000 }),
    };
    input.done();
    return this.pricing.setLine(actor, meta, id, line);
  }

  @Post('lines/:id/retire') @HttpCode(200)
  retireLine(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.pricing.retireLine(actor, meta, id); }

  @Get('lines/:id/history')
  history(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.pricing.history(actor, id); }

  @Post('rules')
  createRule(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const rule = {
      name: input.required('name', { max: 120 }), sourceListId: input.uuid('sourceListId', true) as string, targetListId: input.uuid('targetListId', true) as string,
      adjustmentBp: input.integer('adjustmentBp', { required: true, min: -9000, max: 10000 }) as number, rounding: input.oneOf('rounding', ['none', 'rupee', 'nine'] as const) ?? 'none',
    };
    input.done();
    return this.pricing.createRule(actor, meta, rule);
  }

  @Post('rules/:id/apply') @HttpCode(200)
  applyRule(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.pricing.applyRule(actor, meta, id); }

  @Post('rules/:id/retire') @HttpCode(200)
  retireRule(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.pricing.retireRule(actor, meta, id); }

  /** Which price applies for a buyer, place, quantity and time, and why. */
  @Get('resolve')
  resolve(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const request = {
      variantId: input.uuid('variantId', true) as string, packId: input.uuid('packId') ?? null, nodeId: input.uuid('nodeId', true) as string,
      quantity: input.integer('quantity', { min: 1, max: 1_000_000 }) ?? 1, at: input.date('at'), buyerType: (input.oneOf('buyerType', BUYER_TYPES) ?? null) as BuyerType | null,
      organisationId: input.uuid('organisationId') ?? null, personId: input.uuid('personId') ?? null,
    };
    input.done();
    return this.pricing.resolve(actor, request);
  }

  // ── quotes ──
  @Get('quotes')
  quotes(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = { status: input.oneOf('status', ['draft', 'pending_approval', 'sent', 'accepted', 'rejected', 'expired', 'cancelled'] as const), organisationId: input.uuid('organisationId') };
    input.done();
    return this.pricing.listQuotes(actor, filter);
  }

  @Get('quotes/:id')
  quote(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.pricing.getQuote(actor, id); }

  @Post('quotes')
  createQuote(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const quote = {
      title: input.required('title', { max: 200 }), organisationId: input.uuid('organisationId') ?? null, personId: input.uuid('personId') ?? null, nodeId: input.uuid('nodeId', true) as string,
      validUntil: input.string('validUntil', { pattern: DAY, patternHint: 'must be a date (YYYY-MM-DD)' }) ?? null, terms: input.string('terms', { max: 5000 }),
    };
    input.done();
    return this.pricing.createQuote(actor, meta, quote);
  }

  @Put('quotes/:id')
  setQuote(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const version = input.integer('version', { required: true, min: 1 }) as number;
    const raw = input.raw('lines');
    const lines: QuoteLineInput[] = [];
    if (!Array.isArray(raw) || raw.length > 200) input.problem('lines', 'must be a list of at most 200 lines');
    else for (const [i, value] of raw.entries()) {
      const l = new Input(value);
      lines.push({
        option: l.oneOf('option', OPTIONS) ?? 'single', variantId: l.uuid('variantId') ?? null, packId: l.uuid('packId') ?? null, description: l.required('description', { max: 300 }),
        quantity: l.integer('quantity', { required: true, min: 1, max: 1_000_000 }) as number, pricePaise: l.nullableInteger('pricePaise', { min: 0, max: MAX_PAISE }) ?? null,
        gstRateBp: l.nullableInteger('gstRateBp', { min: 0, max: 2800 }) ?? null,
      });
      try { l.done(); } catch { input.problem(`lines[${i}]`, 'needs a description, a quantity and a price (or a catalogue variant with a list price)'); }
    }
    const change = { title: input.string('title', { max: 200 }), validUntil: input.has('validUntil') ? (input.string('validUntil', { pattern: DAY }) ?? null) : undefined, terms: input.string('terms', { max: 5000 }) };
    input.done();
    return this.pricing.setQuoteLines(actor, meta, id, version, lines, change);
  }

  @Post('quotes/:id/send') @HttpCode(200)
  send(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.pricing.sendQuote(actor, meta, id); }

  @Post('quotes/:id/respond') @HttpCode(200)
  respond(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const answer = { decision: input.oneOf('decision', ['accept', 'reject', 'withdraw'] as const, true) as 'accept' | 'reject' | 'withdraw', option: input.oneOf('option', OPTIONS) };
    input.done();
    return this.pricing.respondQuote(actor, meta, id, answer);
  }
}
