/**
 * HTTP endpoints for stock (/api/v1/inventory): locations, levels, the stock ledger, receiving and adjusting stock.
 *
 * Why it exists: stock controllers and partner staff keep stock in the console through one API.
 * Purpose: parse and validate input, call InventoryService with the caller and request metadata, return JSON.
 * Must never: query the database or decide permissions (the service does both).
 * Dependencies: inventory.service, core (actor, validate). Consumers: app.module.
 */
import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, Meta, type Actor, type RequestMeta } from '../core/actor';
import { Input, UUID } from '../core/validate';
import { InventoryService, LOCATION_KINDS } from './inventory.service';

const CODE = /^[a-z0-9][a-z0-9-]{1,59}$/;
const PINCODE = /^[1-9][0-9]{5}$/;

@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get('locations')
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = { partnerId: input.uuid('partnerId'), nodeId: input.uuid('nodeId'), status: input.oneOf('status', ['active', 'paused', 'closed'] as const) };
    input.done();
    return this.inventory.listLocations(actor, filter);
  }

  @Get('locations/:id')
  get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.inventory.getLocation(actor, id); }

  @Post('locations')
  create(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const location = {
      code: input.required('code', { pattern: CODE, patternHint: 'must be 2 to 60 lowercase letters, digits or dashes' }), name: input.required('name', { max: 120 }),
      kind: input.oneOf('kind', LOCATION_KINDS, true) as (typeof LOCATION_KINDS)[number], partnerId: input.uuid('partnerId') ?? null, nodeId: input.uuid('nodeId', true) as string,
      servesNodeIds: input.stringArray('servesNodeIds', { pattern: UUID, max: 200 }), address: input.string('address', { max: 500 }) ?? null,
      pincode: input.string('pincode', { pattern: PINCODE, patternHint: 'must be a 6-digit pincode' }) ?? null, priority: input.integer('priority', { min: 1, max: 1000 }),
    };
    input.done();
    return this.inventory.createLocation(actor, meta, location);
  }

  @Patch('locations/:id')
  update(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = {
      version: input.integer('version', { required: true, min: 1 }) as number, name: input.string('name', { max: 120 }), kind: input.oneOf('kind', LOCATION_KINDS),
      servesNodeIds: input.stringArray('servesNodeIds', { pattern: UUID, max: 200 }),
      address: input.has('address') ? input.string('address', { max: 500 }) ?? null : undefined,
      pincode: input.has('pincode') ? input.string('pincode', { pattern: PINCODE, patternHint: 'must be a 6-digit pincode' }) ?? null : undefined,
      priority: input.integer('priority', { min: 1, max: 1000 }), status: input.oneOf('status', ['active', 'paused', 'closed'] as const),
    };
    input.done();
    return this.inventory.updateLocation(actor, meta, id, change);
  }

  @Post('locations/:id/receive')
  receive(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const receipt = {
      variantId: input.uuid('variantId', true) as string, units: input.integer('units', { required: true, min: 1, max: 10_000_000 }) as number,
      reason: input.string('reason', { max: 500 }) ?? null, reorderLevel: input.has('reorderLevel') ? input.nullableInteger('reorderLevel', { min: 0, max: 10_000_000 }) : undefined,
    };
    input.done();
    return this.inventory.receive(actor, meta, id, receipt);
  }

  @Post('locations/:id/adjust')
  adjust(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = {
      variantId: input.uuid('variantId', true) as string, delta: input.integer('delta', { required: true, min: -10_000_000, max: 10_000_000 }) as number,
      kind: input.oneOf('kind', ['adjust', 'write_off'] as const) ?? 'adjust', reason: input.required('reason', { max: 500 }),
    };
    input.done();
    return this.inventory.adjust(actor, meta, id, change);
  }

  @Get('locations/:id/movements')
  movements(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Query() query: unknown) {
    const input = new Input(query);
    const filter = { locationId: id, variantId: input.uuid('variantId'), before: input.date('before'), limit: input.integer('limit', { min: 1, max: 500 }) ?? 100 };
    input.done();
    return this.inventory.movements(actor, filter);
  }
}
