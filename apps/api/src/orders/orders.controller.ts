/**
 * HTTP endpoints for checkout and orders (/api/v1/checkout, /api/v1/orders).
 *
 * Why it exists: customers check out and follow their orders; sellers and staff see the orders that are theirs.
 * Purpose: parse and validate input, call OrdersService with the caller and request metadata, return JSON.
 * Must never: query the database or decide permissions (the service does both), or accept a price or total.
 * Dependencies: orders.service, core (actor, validate). Consumers: app.module.
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CurrentActor, Meta, type Actor, type RequestMeta } from '../core/actor';
import { Input, normalisePhone } from '../core/validate';
import { ORDER_STATUSES, OrdersService } from './orders.service';

@Controller()
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Post('checkout')
  checkout(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const phoneText = input.required('contactPhone', { max: 20 });
    const contactPhone = phoneText ? normalisePhone(phoneText) : undefined;
    if (phoneText && !contactPhone) input.problem('contactPhone', 'must be a mobile number');
    const checkout = {
      organisationId: input.uuid('organisationId') ?? null, address: input.required('address', { max: 500 }), contactName: input.string('contactName', { max: 120 }) ?? null,
      contactPhone: contactPhone as string, paymentMethod: input.oneOf('paymentMethod', ['online', 'cod'] as const, true) as 'online' | 'cod',
      idempotencyKey: input.required('idempotencyKey', { pattern: /^[A-Za-z0-9_-]{8,80}$/, patternHint: 'must be 8 to 80 letters, digits, dashes or underscores' }),
      cartVersion: input.integer('cartVersion', { min: 0 }),
    };
    if (checkout.address && checkout.address.length < 5) input.problem('address', 'must be at least 5 characters');
    input.done();
    return this.orders.checkout(actor, meta, checkout);
  }

  @Get('checkout/:id')
  getCheckout(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.orders.getCheckout(actor, id); }

  @Post('checkout/:id/confirm') @HttpCode(200)
  confirm(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.orders.confirmPayment(actor, meta, id); }

  @Post('checkout/:id/sandbox-pay') @HttpCode(200)
  sandboxPay(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const outcome = input.oneOf('outcome', ['success', 'failure'] as const) ?? 'success';
    input.done();
    return this.orders.sandboxPay(actor, meta, id, outcome);
  }

  @Post('checkout/:id/refund') @HttpCode(200)
  refundCheckout(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const note = input.required('note', { max: 300 });
    input.done();
    return this.orders.refundCheckout(actor, meta, id, note);
  }

  @Get('orders/mine')
  mine(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const limit = input.integer('limit', { min: 1, max: 200 }) ?? 50;
    input.done();
    return this.orders.listMine(actor, limit);
  }

  @Get('orders')
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = {
      status: input.oneOf('status', ORDER_STATUSES), sellerId: input.uuid('sellerId'), nodeId: input.uuid('nodeId'), q: input.string('q', { max: 60 }),
      limit: input.integer('limit', { min: 1, max: 500 }) ?? 100,
    };
    input.done();
    return this.orders.list(actor, filter);
  }

  @Get('orders/:id')
  get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.orders.getOrder(actor, id); }

  @Post('orders/:id/cancel') @HttpCode(200)
  cancel(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const reason = input.required('reason', { max: 300 });
    input.done();
    return this.orders.cancel(actor, meta, id, reason);
  }
}
