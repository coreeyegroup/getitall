/**
 * HTTP endpoints for fulfilment (/api/v1/orders/{id}/accept…, /api/v1/returns, /api/v1/invoices/{id}).
 *
 * Why it exists: sellers and operations teams move orders from placed to delivered, buyers return what they bought,
 *   and everyone who may see an order may read its invoice and credit notes.
 * Purpose: parse and validate input, call FulfilmentService with the caller and request metadata, return JSON.
 * Must never: query the database or decide permissions (the service does both), or accept an amount.
 * Dependencies: fulfilment.service, core (actor, validate). Consumers: app.module.
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CurrentActor, Meta, type Actor, type RequestMeta } from '../core/actor';
import { Input } from '../core/validate';
import { FulfilmentService, TRACKING_STATUSES } from './fulfilment.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Controller()
export class FulfilmentController {
  constructor(private readonly fulfilment: FulfilmentService) {}

  @Post('orders/:id/accept') @HttpCode(200)
  accept(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.fulfilment.accept(actor, meta, id); }

  @Post('orders/:id/reject') @HttpCode(200)
  reject(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const reason = input.required('reason', { max: 300 });
    input.done();
    return this.fulfilment.reject(actor, meta, id, reason);
  }

  @Post('orders/:id/pack') @HttpCode(200)
  pack(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.fulfilment.pack(actor, meta, id); }

  @Post('orders/:id/dispatch') @HttpCode(200)
  dispatch(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const shipment = {
      courier: input.oneOf('courier', ['manual', 'sandbox'] as const) ?? 'manual', courierName: input.string('courierName', { max: 80 }) ?? null,
      awb: input.string('awb', { max: 40 }) ?? null, trackingUrl: input.string('trackingUrl', { max: 500 }) ?? null,
    };
    input.done();
    return this.fulfilment.dispatch(actor, meta, id, shipment);
  }

  @Post('orders/:id/tracking') @HttpCode(200)
  tracking(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const update = { status: input.oneOf('status', TRACKING_STATUSES, true) as (typeof TRACKING_STATUSES)[number], note: input.string('note', { max: 300 }) ?? null };
    input.done();
    return this.fulfilment.updateTracking(actor, meta, id, update);
  }

  @Post('orders/:id/returns')
  requestReturn(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const reason = input.required('reason', { max: 500 });
    const raw = input.raw('lines');
    const lines: Array<{ lineId: string; quantity: number }> = [];
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 100) input.problem('lines', 'must list 1 to 100 lines');
    else {
      for (const item of raw as Array<Record<string, unknown>>) {
        const lineId = item?.lineId;
        const quantity = item?.quantity;
        if (typeof lineId !== 'string' || !UUID.test(lineId) || !Number.isSafeInteger(quantity) || (quantity as number) < 1) { input.problem('lines', 'each needs a lineId and a whole quantity of 1 or more'); break; }
        lines.push({ lineId, quantity: quantity as number });
      }
    }
    if (reason && reason.length < 3) input.problem('reason', 'must be at least 3 characters');
    input.done();
    return this.fulfilment.requestReturn(actor, meta, id, { lines, reason });
  }

  @Get('returns')
  returns(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = { status: input.oneOf('status', ['requested', 'approved', 'rejected', 'received', 'cancelled'] as const), limit: input.integer('limit', { min: 1, max: 500 }) ?? 100 };
    input.done();
    return this.fulfilment.listReturns(actor, filter);
  }

  @Get('returns/:id')
  getReturn(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.fulfilment.getReturn(actor, id); }

  @Post('returns/:id/decide') @HttpCode(200)
  decide(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const decision = { decision: input.oneOf('decision', ['approved', 'rejected'] as const, true) as 'approved' | 'rejected', note: input.string('note', { max: 300 }) ?? null };
    input.done();
    return this.fulfilment.decideReturn(actor, meta, id, decision);
  }

  @Post('returns/:id/receive') @HttpCode(200)
  receive(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const receipt = { restock: input.boolean('restock') ?? true, note: input.string('note', { max: 300 }) ?? null };
    input.done();
    return this.fulfilment.receiveReturn(actor, meta, id, receipt);
  }

  @Get('invoices/:id')
  document(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.fulfilment.document(actor, id); }
}
