/**
 * HTTP endpoints for payments (/api/v1/payments): gateway webhooks (public, signed), the money ledger and refunds.
 *
 * Why it exists: gateways tell GETITALL that money arrived through signed webhooks; finance reads the ledger.
 * Purpose: hand the raw webhook body and headers to PaymentsService (the body is kept raw for the signature check;
 *   main.ts parses this route as raw bytes); list ledger entries and refunds for staff in scope; record a bank
 *   transfer for a cash refund; send a failed gateway refund again.
 * Must never: parse and re-serialise a webhook body before its signature is checked, or decide permissions.
 * Dependencies: payments.service, core (actor, validate). Consumers: app.module.
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentActor, Meta, Public, type Actor, type RequestMeta } from '../core/actor';
import { badRequest } from '../core/errors';
import { Input } from '../core/validate';
import { PaymentsService } from './payments.service';

@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Public() @Post('webhooks/:gateway') @HttpCode(200)
  webhook(@Param('gateway') gateway: string, @Req() request: Request, @Meta() meta: RequestMeta) {
    if (!Buffer.isBuffer(request.body)) throw badRequest('The message body is missing.');
    const headers: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(request.headers)) headers[key.toLowerCase()] = Array.isArray(value) ? value[0] : value;
    return this.payments.webhook(gateway, request.body.toString('utf8'), headers, meta);
  }

  @Get('ledger')
  ledger(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = { checkoutId: input.uuid('checkoutId'), limit: input.integer('limit', { min: 1, max: 500 }) ?? 100 };
    input.done();
    return this.payments.ledger(actor, filter);
  }

  @Get('refunds')
  refunds(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = { status: input.oneOf('status', ['pending_approval', 'queued', 'sending', 'processing', 'awaiting_transfer', 'refunded', 'failed', 'rejected'] as const), limit: input.integer('limit', { min: 1, max: 500 }) ?? 100 };
    input.done();
    return this.payments.listRefunds(actor, filter);
  }

  @Post('refunds/:id/transferred') @HttpCode(200)
  transferred(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const reference = input.required('reference', { max: 60 });
    input.done();
    return this.payments.markTransferred(actor, meta, id, reference);
  }

  @Post('refunds/:id/retry') @HttpCode(200)
  retry(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.payments.retry(actor, meta, id); }
}
