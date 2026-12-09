/**
 * HTTP endpoints for customer support on WhatsApp and Telegram (/api/v1/conversations).
 *
 * Why it exists: Meta and Telegram deliver messages to signed public webhooks; support staff work the inbox from the
 *   console; customers connect their chats to their account from the website.
 * Purpose: the WhatsApp verification handshake (GET) and the webhooks of both messengers (POST, raw body: main.ts
 *   reads this route as bytes so the signature is checked on exactly what arrived); the inbox (list, read, reply, note,
 *   take, assign, hand back to the bot, resolve); channel status; link codes and connected chats for the caller; and
 *   (/api/v1/support-channels, 0.30.0) the console page that adds, changes, tests, connects and deletes connections.
 * Must never: parse and re-serialise a webhook body before its signature is checked, or decide permissions (the
 *   service does).
 * Dependencies: conversations.service, core (actor, errors, validate). Consumers: app.module.
 */
import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentActor, Meta, Public, type Actor, type RequestMeta } from '../core/actor';
import { badRequest, forbidden } from '../core/errors';
import { Input } from '../core/validate';
import { AccessService } from '../core/access.service';
import { ConversationsService } from './conversations.service';
import { ChannelConfigService } from './channel-config.service';
import type { Channel } from './channels';

@Controller('conversations')
export class ConversationsController {
  constructor(private readonly conversations: ConversationsService, private readonly access: AccessService) {}

  @Public() @Get('webhooks/whatsapp') @Header('content-type', 'text/plain; charset=utf-8')
  verify(@Query('hub.mode') mode?: string, @Query('hub.verify_token') token?: string, @Query('hub.challenge') challenge?: string) {
    return this.conversations.whatsappChallenge(mode, token, challenge);
  }

  @Public() @Post('webhooks/:channel') @HttpCode(200)
  webhook(@Param('channel') channel: string, @Req() request: Request, @Meta() meta: RequestMeta) {
    if (!Buffer.isBuffer(request.body)) throw badRequest('The message body is missing.');
    const headers: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(request.headers)) headers[key.toLowerCase()] = Array.isArray(value) ? value[0] : value;
    return this.conversations.ingest(channel, request.body.toString('utf8'), headers, meta);
  }

  @Get('status')
  status(@CurrentActor() actor: Actor) {
    if (!this.access.holdsAnywhere(actor, 'support:conversations:read') && !this.access.holdsAnywhere(actor, 'settings:read')) throw forbidden();
    return this.conversations.status();
  }

  @Post('link-code') @HttpCode(201)
  linkCode(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta) { return this.conversations.createLinkCode(actor, meta); }

  @Get('my-chats')
  myChats(@CurrentActor() actor: Actor) { return this.conversations.myContacts(actor); }

  @Post('my-chats/:id/unlink') @HttpCode(200)
  unlink(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.conversations.unlink(actor, meta, id); }

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = {
      queue: input.oneOf('queue', ['bot', 'customer_experience', 'partner_support', 'grievance'] as const),
      status: input.oneOf('status', ['open', 'bot', 'waiting_agent', 'assigned', 'waiting_customer', 'resolved'] as const),
      mine: input.boolean('mine'),
      limit: input.integer('limit', { min: 1, max: 500 }) ?? 100,
    };
    input.done();
    return this.conversations.list(actor, filter);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.conversations.get(actor, id); }

  @Post(':id/reply') @HttpCode(201)
  reply(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const value = { text: input.required('text', { max: 4000 }), useTemplate: input.boolean('useTemplate') };
    input.done();
    return this.conversations.reply(actor, meta, id, value);
  }

  @Post(':id/notes') @HttpCode(201)
  note(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const text = input.required('text', { max: 4000 });
    input.done();
    return this.conversations.note(actor, meta, id, text);
  }

  @Post(':id/take') @HttpCode(200)
  take(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const version = input.integer('version', { required: true, min: 1 }) as number;
    input.done();
    return this.conversations.assign(actor, meta, id, actor.personId, version);
  }

  @Post(':id/assign') @HttpCode(200)
  assign(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const assigneeId = input.raw('assigneeId') === null ? null : (input.uuid('assigneeId', true) as string);
    const version = input.integer('version', { required: true, min: 1 }) as number;
    input.done();
    return this.conversations.assign(actor, meta, id, assigneeId, version);
  }

  @Post(':id/hand-back') @HttpCode(200)
  handBack(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.conversations.handBack(actor, meta, id); }

  @Post(':id/resolve') @HttpCode(200)
  resolve(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const note = input.string('note', { max: 2000 });
    input.done();
    return this.conversations.resolve(actor, meta, id, note);
  }
}

const channelOf = (value: string): Channel => {
  if (value !== 'whatsapp' && value !== 'telegram') throw badRequest('The channel must be whatsapp or telegram.');
  return value;
};

@Controller('support-channels')
export class SupportChannelsController {
  constructor(private readonly channels: ChannelConfigService) {}

  @Get()
  view(@CurrentActor() actor: Actor) { return this.channels.view(actor); }

  @Put(':channel')
  save(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('channel') channel: string, @Body() body: unknown) {
    const input = new Input(body);
    const version = input.integer('version', { required: true, min: 0 }) as number;
    const fields: Record<string, string | undefined> = {};
    for (const name of ['botToken', 'accessToken', 'appSecret', 'phoneNumberId', 'wabaId', 'appId', 'graphVersion']) fields[name] = input.string(name, { max: 600 });
    input.done();
    return this.channels.save(actor, meta, channelOf(channel), fields, version);
  }

  @Post(':channel/switch') @HttpCode(200)
  setEnabled(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('channel') channel: string, @Body() body: unknown) {
    const input = new Input(body);
    const enabled = input.boolean('enabled');
    const version = input.integer('version', { required: true, min: 0 }) as number;
    input.done();
    if (enabled === undefined) throw badRequest('Say whether to switch it on or off.', [{ field: 'enabled', message: 'is required' }]);
    return this.channels.setEnabled(actor, meta, channelOf(channel), enabled, version);
  }

  @Post(':channel/test') @HttpCode(200)
  test(@CurrentActor() actor: Actor, @Param('channel') channel: string) { return this.channels.test(actor, channelOf(channel)); }

  @Post(':channel/connect-webhook') @HttpCode(200)
  connect(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('channel') channel: string, @Body() body: unknown) {
    const input = new Input(body);
    const baseUrl = input.required('baseUrl', { max: 200 });
    input.done();
    return this.channels.connectWebhook(actor, meta, channelOf(channel), baseUrl);
  }

  @Delete(':channel') @HttpCode(200)
  remove(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('channel') channel: string) { return this.channels.remove(actor, meta, channelOf(channel)); }
}
