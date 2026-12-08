/**
 * HTTP endpoints for the shop (/api/v1/shop: search and product pages, public) and the cart (/api/v1/cart).
 *
 * Why it exists: the customer website, apps and the console's shop screens browse and fill a cart through one API.
 * Purpose: parse and validate input, call ShopService and CartService with the caller, return JSON.
 * Must never: query the database or decide permissions (the services do both), or accept a price from the client.
 * Dependencies: cart.service, shop.service, core (actor, validate). Consumers: app.module.
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { CurrentActor, Meta, Public, type Actor, type RequestMeta } from '../core/actor';
import { Input } from '../core/validate';
import { CartService } from './cart.service';
import { ShopService } from './shop.service';

const PINCODE = { pattern: /^[1-9][0-9]{5}$/, patternHint: 'must be a 6-digit pincode' };

@Controller()
export class CartController {
  constructor(private readonly cart: CartService, private readonly shop: ShopService) {}

  @Public() @Get('shop/search')
  search(@Query() query: unknown) {
    const input = new Input(query);
    const filter = {
      q: input.string('q', { max: 100 }), categoryId: input.uuid('categoryId'), nodeId: input.uuid('nodeId') ?? null, pincode: input.string('pincode', PINCODE) ?? null,
      limit: input.integer('limit', { min: 1, max: 50 }) ?? 20, offset: input.integer('offset', { min: 0, max: 400 }) ?? 0,
    };
    input.done();
    return this.shop.search(filter);
  }

  @Public() @Get('shop/items/:id')
  item(@Param('id', ParseUUIDPipe) id: string, @Query() query: unknown) {
    const input = new Input(query);
    const place = { nodeId: input.uuid('nodeId') ?? null, pincode: input.string('pincode', PINCODE) ?? null };
    input.done();
    return this.shop.item(id, place);
  }

  @Get('cart')
  get(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const organisationId = input.uuid('organisationId') ?? null;
    input.done();
    return this.cart.get(actor, organisationId);
  }

  @Get('cart/mine')
  mine(@CurrentActor() actor: Actor) { return this.cart.mine(actor); }

  @Put('cart/place')
  setPlace(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const place = { organisationId: input.uuid('organisationId') ?? null, nodeId: input.uuid('nodeId') ?? null, pincode: input.string('pincode', PINCODE) ?? null };
    input.done();
    return this.cart.setPlace(actor, meta, place);
  }

  @Put('cart/lines')
  setLine(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const line = {
      organisationId: input.uuid('organisationId') ?? null, variantId: input.uuid('variantId', true) as string, packId: input.uuid('packId') ?? null,
      quantity: input.integer('quantity', { required: true, min: 0, max: 100000 }) as number, add: input.boolean('add') ?? false,
    };
    input.done();
    return this.cart.setLine(actor, meta, line);
  }

  @Post('cart/clear') @HttpCode(200)
  clear(@CurrentActor() actor: Actor, @Body() body: unknown) {
    const input = new Input(body);
    const organisationId = input.uuid('organisationId') ?? null;
    input.done();
    return this.cart.clear(actor, organisationId);
  }
}
