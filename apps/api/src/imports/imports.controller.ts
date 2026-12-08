/**
 * HTTP endpoints of bulk imports under /api/v1/imports: the template per category, checking a file (the dry run),
 * the batches, their errors as CSV, applying and reverting.
 *
 * Why it exists: the console's import page uploads spreadsheets saved as CSV and follows each batch through one API.
 * Purpose: parse and validate input, call ImportsService with the caller and request metadata, return JSON (files
 *   come back as { fileName, csv } for the console to download).
 * Must never: query the database or decide permissions (the service does both), or accept a file larger than the
 *   body limit set for this route in main.ts.
 * Dependencies: imports.service, core (actor, validate). Consumers: app.module.
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CurrentActor, Meta, type Actor, type RequestMeta } from '../core/actor';
import { badRequest } from '../core/errors';
import { Input } from '../core/validate';
import { ImportsService, MODES, type Mode } from './imports.service';

@Controller('imports')
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const limit = input.integer('limit', { min: 1, max: 500 }) ?? 100;
    input.done();
    return this.imports.list(actor, limit);
  }

  @Get('template')
  template(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const categoryId = input.uuid('categoryId', true) as string;
    input.done();
    return this.imports.template(actor, categoryId);
  }

  @Post()
  check(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const file = {
      categoryId: input.uuid('categoryId', true) as string, mode: (input.oneOf('mode', MODES) ?? 'add_update') as Mode,
      fileName: input.string('fileName', { max: 200 }) ?? '', csv: input.raw('csv') as string,
    };
    if (typeof file.csv !== 'string' || !file.csv.trim()) input.problem('csv', 'must be the text of a CSV file');
    else if (file.csv.length > 8_000_000) input.problem('csv', 'must be at most 8 MB');
    input.done();
    return this.imports.check(actor, meta, file);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.imports.get(actor, id); }

  @Get(':id/errors')
  errors(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.imports.errorsCsv(actor, id); }

  @Post(':id/apply') @HttpCode(200)
  apply(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.imports.apply(actor, meta, id); }

  @Post(':id/revert') @HttpCode(200)
  revert(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const reason = input.required('reason', { max: 1000 });
    input.done();
    if (reason.trim().length < 3) throw badRequest('Say why the import is reverted.', [{ field: 'reason', message: 'is too short' }]);
    return this.imports.revert(actor, meta, id, reason);
  }
}
