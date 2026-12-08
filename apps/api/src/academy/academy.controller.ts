/**
 * HTTP endpoints of the academy under /api/v1/academy: the course list, tests, modules, attempts, skill grants and
 * who holds which skill.
 *
 * Why it exists: the console's academy page and the partner workspace take and manage training through one API.
 * Purpose: parse and validate input, call AcademyService with the caller and request metadata, return JSON.
 * Must never: query the database, decide permissions (the service does both) or mark a test itself.
 * Dependencies: academy.service, core (actor, validate). Consumers: app.module.
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, Meta, type Actor, type RequestMeta } from '../core/actor';
import { badRequest } from '../core/errors';
import { Input } from '../core/validate';
import { AcademyService, type Question } from './academy.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HTTPS = /^https:\/\/\S+$/;

function questions(input: Input, required: boolean): Question[] | undefined {
  const raw = input.raw('questions');
  if (raw === undefined) { if (required) input.problem('questions', 'is required'); return undefined; }
  if (!Array.isArray(raw)) { input.problem('questions', 'must be a list'); return undefined; }
  return raw.map((q: unknown) => {
    const o = (q && typeof q === 'object' ? q : {}) as Record<string, unknown>;
    return {
      text: typeof o.text === 'string' ? o.text.slice(0, 1000) : '',
      options: Array.isArray(o.options) ? o.options.map((x) => String(x).slice(0, 300)) : [],
      answer: typeof o.answer === 'number' ? o.answer : -1,
    };
  });
}

@Controller('academy')
export class AcademyController {
  constructor(private readonly academy: AcademyService) {}

  @Get()
  catalogue() { return this.academy.catalogue(); }

  @Get('holders')
  holders(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = { personId: input.uuid('personId'), skillId: input.uuid('skillId') };
    input.done();
    return this.academy.holders(actor, filter);
  }

  @Get('tests/:id')
  test(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.academy.getTest(actor, id); }

  @Post('modules')
  createModule(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const module = {
      skillId: input.uuid('skillId', true) as string, title: input.required('title', { max: 200 }), body: input.string('body', { max: 100_000 }) ?? '',
      videoUrl: input.string('videoUrl', { max: 500, pattern: HTTPS, patternHint: 'must start with https://' }) ?? null, sortOrder: input.integer('sortOrder', { min: 0, max: 10_000 }) ?? 0,
    };
    input.done();
    if (module.title.trim().length < 2) throw badRequest('The title is too short.', [{ field: 'title', message: 'needs at least 2 characters' }]);
    return this.academy.createModule(actor, meta, module);
  }

  @Patch('modules/:id')
  updateModule(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = {
      version: input.integer('version', { required: true, min: 1 }) as number, title: input.string('title', { max: 200 }), body: input.string('body', { max: 100_000 }),
      videoUrl: input.has('videoUrl') ? (input.string('videoUrl', { max: 500, pattern: HTTPS, patternHint: 'must start with https://' }) ?? null) : undefined,
      sortOrder: input.integer('sortOrder', { min: 0, max: 10_000 }), status: input.oneOf('status', ['active', 'retired'] as const),
    };
    input.done();
    if (change.title !== undefined && change.title.trim().length < 2) throw badRequest('The title is too short.', [{ field: 'title', message: 'needs at least 2 characters' }]);
    return this.academy.updateModule(actor, meta, id, change);
  }

  @Post('tests')
  createTest(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const test = {
      skillId: input.uuid('skillId', true) as string, title: input.required('title', { max: 200 }), questions: questions(input, true) as Question[],
      passMarkPct: input.integer('passMarkPct', { min: 1, max: 100 }),
    };
    input.done();
    if (test.title.trim().length < 2) throw badRequest('The title is too short.', [{ field: 'title', message: 'needs at least 2 characters' }]);
    return this.academy.createTest(actor, meta, test);
  }

  @Patch('tests/:id')
  updateTest(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = {
      version: input.integer('version', { required: true, min: 1 }) as number, title: input.string('title', { max: 200 }), questions: questions(input, false),
      passMarkPct: input.integer('passMarkPct', { min: 1, max: 100 }), status: input.oneOf('status', ['active', 'retired'] as const),
    };
    input.done();
    return this.academy.updateTest(actor, meta, id, change);
  }

  @Post('tests/:id/attempt') @HttpCode(200)
  attempt(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const raw = input.raw('answers');
    if (!Array.isArray(raw) || raw.length > 100 || raw.some((a) => !Number.isInteger(a) || a < 0 || a > 7)) input.problem('answers', 'must be a list of option numbers');
    input.done();
    return this.academy.attempt(actor, meta, id, raw as number[]);
  }

  @Post('grants')
  grant(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const grant = {
      personId: input.uuid('personId', true) as string, skillId: input.uuid('skillId', true) as string, note: input.required('note', { max: 1000 }),
      expiresOn: input.string('expiresOn', { pattern: DAY, patternHint: 'must be a date (YYYY-MM-DD)' }) ?? null,
    };
    input.done();
    if (grant.note.trim().length < 3) throw badRequest('Say why the skill is granted (for example the certificate).', [{ field: 'note', message: 'is too short' }]);
    return this.academy.grant(actor, meta, grant);
  }

  @Post('grants/:id/revoke') @HttpCode(200)
  revoke(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const reason = input.required('reason', { max: 1000 });
    input.done();
    if (reason.trim().length < 3) throw badRequest('Say why the skill is revoked.', [{ field: 'reason', message: 'is too short' }]);
    return this.academy.revoke(actor, meta, id, reason);
  }
}
