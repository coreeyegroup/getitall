/**
 * HTTP endpoints for payments (/api/v1/payments): gateway webhooks (public, signed) and the money ledger.
 *
 * Why it exists: gateways tell GETITALL that money arrived through signed webhooks; finance reads the ledger.
 * Purpose: hand the raw webhook body and headers to PaymentsService (the body is kept raw for the signature check;
 *   main.ts parses this route as raw bytes); list ledger entries for staff in scope.
 * Must never: parse and re-serialise a webhook body before its signature is checked, or decide permissions.
 * Dependencies: payments.service, core (actor, validate). Consumers: app.module.
 */
import { Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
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
}
