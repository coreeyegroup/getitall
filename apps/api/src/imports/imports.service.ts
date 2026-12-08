/**
 * Imports module: checked bulk imports of products from a CSV file, one batch per file, with a dry run, all-or-nothing
 *   apply, and revert.
 *
 * Why it exists: "bulk upload: a spreadsheet template per category; a dry run shows every error by row before anything
 *   changes; import adds or updates in one batch; a batch can be reverted" and the exit test "a 500-row file with
 *   errors is rejected row by row, corrected, imported, then reverted" (Phase 2 specification).
 * Purpose: give a category's template; check a file by really running the import inside a savepoint that is rolled
 *   back, so the dry run applies exactly the rules the import will (the catalogue's publish rules included) and every
 *   problem is reported on its row; keep each batch with its rows and errors (downloadable as the same CSV with an
 *   errors column, to correct and upload again); apply a clean batch in one transaction (or ask a second person when
 *   the importer may not publish, or the second-person setting is on); revert an applied batch: items it added are
 *   retired and items it updated go back to what was live before, refused if any of them changed since.
 * Must never: change the catalogue during a dry run, apply a batch with errors or only part of a batch, revert over a
 *   later change, or let anyone without catalogue:import check, apply or revert.
 * Dependencies: core (db, access, errors), audit, approvals, settings, catalogue (publish, revert), ./csv, ./rules.
 *   Consumers: imports.controller.
 */
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import { PLATFORM } from '@getitall/permissions';
import type { PoolClient } from 'pg';
import type { Actor, AnyActor, RequestMeta } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService } from '../core/db.service';
import { badRequest, conflict, forbidden, notFound, ProblemError } from '../core/errors';
import { AuditService } from '../audit/audit.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { SettingsService } from '../settings/settings.service';
import { CatalogueService } from '../catalogue/catalogue.service';
import type { Draft } from '../catalogue/content';
import { parseCsv, toCsv } from './csv';
import { mergeDraft, readRows, templateColumns, type ItemGroup } from './rules';

export const MODES = ['add', 'update', 'add_update'] as const;
export type Mode = (typeof MODES)[number];

interface Outcome { itemId: string; code: string; action: 'added' | 'updated'; before: Draft | null; after: Draft | null; afterVersion: number }

const BATCH = `b.id, b.number, b.kind, b.mode, b.category_id as "categoryId", c.name as "categoryName", b.file_name as "fileName", b.status, b.row_count as "rowCount",
  b.error_count as "errorCount", b.item_count as "itemCount", b.created_at as "createdAt", p.name as "createdByName", b.applied_at as "appliedAt", b.reverted_at as "revertedAt",
  b.revert_reason as "revertReason", (select r.id from approvals.requests r where r.id = b.approval_id and r.status = 'pending') as "approvalId"`;
const BATCH_FROM = `imports.batches b join catalogue.categories c on c.id = b.category_id left join identity.persons p on p.id = b.created_by`;

/** Where a catalogue problem belongs in the file: its column name. */
function column(field: string): string {
  const f = field.replace(/^variants\[\d+\]\./, 'variant.');
  const map: Record<string, string> = {
    name: 'name', 'variant.name': 'variant_name', hsnSac: 'hsn', gstRateBp: 'gst_rate_pct', brandId: 'brand_code', 'variant.mrpPaise': 'mrp_rupees', 'variant.netQuantity': 'net_quantity',
    'variant.barcode': 'barcode', 'legal.manufacturer': 'manufacturer', 'legal.manufacturerAddress': 'manufacturer_address', 'legal.countryOfOrigin': 'country_of_origin',
    'legal.customerCare': 'customer_care', variants: 'variant_code', 'variant.code': 'variant_code', categoryId: 'category',
  };
  if (map[f]) return map[f];
  const attribute = /^(?:variant\.)?attributes\.([a-z0-9_]+)$/.exec(f);
  if (attribute) return `attr_${attribute[1]}`;
  return f;
}

@Injectable()
export class ImportsService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly settings: SettingsService,
    private readonly catalogue: CatalogueService,
  ) {}

  onModuleInit(): void {
    this.approvals.register('imports.batch.apply', async (client, request, checker, meta) => {
      const p = request.payload as { batchId: string };
      const batch = (await client.query(`select approval_id, status from imports.batches where id = $1 for update`, [p.batchId])).rows[0];
      if (!batch || batch.status !== 'checked' || batch.approval_id !== request.id) throw conflict('This import changed after it was sent for approval.');
      return this.applyBatch(client, checker, meta, p.batchId, { makerId: request.makerId, approvalId: request.id });
    });
  }

  private requireImport(actor: Actor) { if (!this.access.can(actor, 'catalogue:import', PLATFORM)) throw forbidden(); }

  /** The header of a category's file, with its attributes as attr_<code> columns. */
  async template(actor: Actor, categoryId: string) {
    this.requireImport(actor);
    const category = await this.catalogue.categoryAttributes(this.db.pool, categoryId);
    if (!category) throw notFound('Category');
    if (category.kind === 'service') throw badRequest('Bulk import takes products; this is a service category.');
    const code = (await this.db.pool.query(`select code from catalogue.categories where id = $1`, [categoryId])).rows[0].code as string;
    const columns = templateColumns(category.attributes);
    return {
      fileName: `getitall-products-${code}.csv`, columns, csv: toCsv(columns, []),
      attributes: category.attributes.map((a) => ({ column: `attr_${a.code}`, name: a.name, type: a.type, options: a.options, required: a.required, perVariant: a.variant })),
    };
  }

  async list(actor: Actor, limit: number) {
    this.requireImport(actor);
    return { data: (await this.db.pool.query(`select ${BATCH} from ${BATCH_FROM} order by b.created_at desc limit $1`, [limit])).rows };
  }

  async get(actor: Actor, id: string) {
    this.requireImport(actor);
    const batch = (await this.db.pool.query(`select ${BATCH} from ${BATCH_FROM} where b.id = $1`, [id])).rows[0];
    if (!batch) throw notFound('Import');
    const [errors, items] = await Promise.all([
      this.db.pool.query(`select row_no as "rowNo", item_code as "itemCode", errors from imports.rows where batch_id = $1 and jsonb_array_length(errors) > 0 order by row_no limit 500`, [id]),
      this.db.pool.query(`select x.item_id as "itemId", i.code, i.name, x.action, x.after_version as "afterVersion", i.version, i.status from imports.items x join catalogue.items i on i.id = x.item_id where x.batch_id = $1 order by i.code limit 5000`, [id]),
    ]);
    return { ...batch, errors: errors.rows, items: items.rows };
  }

  /** The file as uploaded, with an errors column, to correct and upload again. */
  async errorsCsv(actor: Actor, id: string) {
    this.requireImport(actor);
    const batch = (await this.db.pool.query(`select number, columns from imports.batches where id = $1`, [id])).rows[0];
    if (!batch) throw notFound('Import');
    const rows = (await this.db.pool.query(`select data, errors from imports.rows where batch_id = $1 order by row_no`, [id])).rows;
    const columns = batch.columns as string[];
    return {
      fileName: `${batch.number}-with-errors.csv`,
      csv: toCsv([...columns, 'errors'], rows.map((r) => [...columns.map((c) => (r.data as Record<string, string>)[c] ?? ''), (r.errors as string[]).join(' | ')])),
    };
  }

  /** The dry run: checks every row by running the import and rolling it back; keeps the batch to apply later. */
  async check(actor: Actor, meta: RequestMeta, input: { categoryId: string; mode: Mode; fileName: string; csv: string }) {
    this.requireImport(actor);
    const parsed = parseCsv(input.csv);
    if (parsed.problem) throw badRequest(parsed.problem);
    const maxRows = await this.settings.value<number>('imports.max_rows');
    if (parsed.rows.length > maxRows) throw badRequest(`The file has ${parsed.rows.length} rows; at most ${maxRows} are allowed in one import (setting imports.max_rows). Split it into smaller files.`);
    const category = await this.catalogue.categoryAttributes(this.db.pool, input.categoryId);
    if (!category) throw notFound('Category');
    if (category.kind === 'service') throw badRequest('Bulk import takes products; this is a service category.');
    if (category.status !== 'active') throw badRequest('This category is retired.');
    const read = readRows(parsed.header, parsed.rows, category.attributes);
    if (read.headerProblems.length) throw badRequest(read.headerProblems.join(' '));
    return this.db.tx(async (client) => {
      await client.query('savepoint trial');
      const outcomes = await this.run(client, actor, meta, { categoryId: input.categoryId, mode: input.mode, number: null }, read.groups, read.errors);
      await client.query('rollback to savepoint trial');
      const id = uuidv7();
      const number = `IMP-${(await client.query(`select nextval('imports.batch_numbers') as n`)).rows[0].n}`;
      const errorRows = [...read.errors.keys()];
      await client.query(
        `insert into imports.batches (id, number, kind, mode, category_id, columns, file_name, row_count, error_count, item_count, created_by) values ($1, $2, 'products', $3, $4, $5, $6, $7, $8, $9, $10)`,
        [id, number, input.mode, input.categoryId, parsed.header, input.fileName, parsed.rows.length, errorRows.length, outcomes.length, actor.personId]);
      const codeColumn = parsed.header.indexOf('item_code');
      await client.query(
        `insert into imports.rows (batch_id, row_no, data, errors, item_code) select $1, * from unnest($2::int[], $3::jsonb[], $4::jsonb[], $5::text[])`,
        [id, parsed.rows.map((_r, i) => i + 1), parsed.rows.map((r) => JSON.stringify(Object.fromEntries(parsed.header.map((h, j) => [h, r[j] ?? ''])))),
          parsed.rows.map((_r, i) => JSON.stringify(read.errors.get(i + 1) ?? [])), parsed.rows.map((r) => (r[codeColumn] ?? '').toLowerCase() || null)]);
      const adds = outcomes.filter((o) => o.action === 'added').length;
      await this.audit.write(client, actor, meta, { action: 'imports.batch.checked', subjectType: 'imports.batch', subjectId: id, detail: { number, fileName: input.fileName, mode: input.mode, rows: parsed.rows.length, errors: errorRows.length, adds, updates: outcomes.length - adds } });
      return {
        id, number, status: 'checked', rowCount: parsed.rows.length, errorCount: errorRows.length, itemCount: outcomes.length, adds, updates: outcomes.length - adds,
        errors: errorRows.sort((a, b) => a - b).slice(0, 500).map((rowNo) => ({ rowNo, errors: read.errors.get(rowNo) })),
      };
    });
  }

  /** Applies a clean batch, or sends it to a second person when the importer may not publish on their own. */
  async apply(actor: Actor, meta: RequestMeta, id: string) {
    this.requireImport(actor);
    const secondPerson = await this.settings.value<boolean>('catalogue.publish_second_person');
    return this.db.tx(async (client) => {
      const batch = (await client.query(`select number, status, error_count, item_count, approval_id, (select status from approvals.requests where id = approval_id) as approval_status from imports.batches where id = $1 for update`, [id])).rows[0];
      if (!batch) throw notFound('Import');
      if (batch.status !== 'checked') throw conflict(`This import is already ${batch.status}.`);
      if (batch.error_count > 0) throw badRequest(`This file has errors on ${batch.error_count} rows. Download it with the errors, correct them and check the file again.`);
      if (batch.approval_status === 'pending') throw conflict('This import is waiting for approval.', 'pending_approval');
      if (!this.access.can(actor, 'catalogue:review', PLATFORM) || secondPerson) {
        const request = await this.approvals.create(client, actor, meta, {
          kind: 'imports.batch.apply', summary: `Import ${batch.item_count} products (${batch.number})`, payload: { batchId: id }, scopeNodeId: null, requiredPermission: 'catalogue:review',
        });
        await client.query(`update imports.batches set approval_id = $2 where id = $1`, [id, request.approvalId]);
        return { applied: false, ...request };
      }
      return { applied: true, ...(await this.applyBatch(client, actor, meta, id, {})) };
    });
  }

  private async applyBatch(client: PoolClient, actor: AnyActor, meta: RequestMeta, id: string, extra: Record<string, unknown>) {
    const batch = (await client.query(`select number, mode, category_id, columns from imports.batches where id = $1`, [id])).rows[0];
    const rows = (await client.query(`select data from imports.rows where batch_id = $1 order by row_no`, [id])).rows;
    const columns = batch.columns as string[];
    const category = await this.catalogue.categoryAttributes(client, batch.category_id);
    if (!category || category.status !== 'active') throw conflict('The category was retired after the file was checked.');
    const read = readRows(columns, rows.map((r) => columns.map((c) => (r.data as Record<string, string>)[c] ?? '')), category.attributes);
    if (read.headerProblems.length || read.errors.size) throw conflict('The category changed after the file was checked. Check the file again.');
    const outcomes = await this.run(client, actor, meta, { categoryId: batch.category_id, mode: batch.mode, number: batch.number }, read.groups, read.errors);
    if (read.errors.size) {
      const first = [...read.errors.entries()].slice(0, 5).map(([rowNo, e]) => `row ${rowNo}: ${e.join(' ')}`).join('; ');
      throw conflict(`The catalogue changed after the file was checked, and ${read.errors.size} rows no longer import (${first}). Check the file again.`);
    }
    for (const o of outcomes) {
      await client.query(`insert into imports.items (batch_id, item_id, action, before, after, after_version, approval_id) values ($1, $2, $3, $4, $5, $6, $7)`,
        [id, o.itemId, o.action, o.before ? JSON.stringify(o.before) : null, o.after ? JSON.stringify(o.after) : null, o.afterVersion, (extra.approvalId as string) ?? null]);
    }
    const by = 'personId' in actor ? actor.personId : null;
    await client.query(`update imports.batches set status = 'applied', item_count = $2, applied_at = now(), applied_by = $3 where id = $1`, [id, outcomes.length, by]);
    const adds = outcomes.filter((o) => o.action === 'added').length;
    await this.audit.write(client, actor, meta, { action: 'imports.batch.applied', subjectType: 'imports.batch', subjectId: id, detail: { number: batch.number, adds, updates: outcomes.length - adds, ...extra } });
    return { id, number: batch.number, status: 'applied', adds, updates: outcomes.length - adds };
  }

  /** Retires what the batch added and puts back what it updated; refused, as a whole, if any item changed since. */
  async revert(actor: Actor, meta: RequestMeta, id: string, reason: string) {
    this.requireImport(actor);
    return this.db.tx(async (client) => {
      const batch = (await client.query(`select number, status from imports.batches where id = $1 for update`, [id])).rows[0];
      if (!batch) throw notFound('Import');
      if (batch.status !== 'applied') throw conflict(batch.status === 'reverted' ? 'This import was already reverted.' : 'This import was never applied.');
      const items = (await client.query(`select item_id, action, before, after, after_version from imports.items where batch_id = $1 order by item_id`, [id])).rows;
      const problems: string[] = [];
      for (const item of items) {
        const problem = await this.catalogue.importRevert(client, actor, meta, {
          itemId: item.item_id, action: item.action, before: item.before as Draft | null, after: item.after as Draft | null, afterVersion: item.after_version, extra: { importBatch: batch.number, revert: true },
        });
        if (problem) problems.push(problem);
      }
      if (problems.length) throw conflict(`This import cannot be reverted, because ${problems.slice(0, 10).join('; ')}${problems.length > 10 ? ` and ${problems.length - 10} more` : ''}. Nothing was changed.`, 'changed_since');
      await client.query(`update imports.batches set status = 'reverted', reverted_at = now(), reverted_by = $2, revert_reason = $3 where id = $1`, [id, actor.personId, reason]);
      await this.audit.write(client, actor, meta, { action: 'imports.batch.reverted', subjectType: 'imports.batch', subjectId: id, detail: { number: batch.number, items: items.length, reason } });
      return { id, number: batch.number, status: 'reverted', items: items.length };
    });
  }

  /**
   * Runs the import of each item group inside its own savepoint. An item that cannot import adds its problems to the
   * rows they belong to and leaves the catalogue as it was; the others go through.
   */
  private async run(client: PoolClient, actor: AnyActor, meta: RequestMeta, batch: { categoryId: string; mode: Mode; number: string | null }, groups: ItemGroup[], errors: Map<number, string[]>): Promise<Outcome[]> {
    const add = (rowNo: number, message: string) => errors.set(rowNo, [...(errors.get(rowNo) ?? []), message]);
    const targets = await this.catalogue.importTargets(client, groups.map((g) => g.code));
    const brandCodes = [...new Set(groups.map((g) => g.item.brandCode).filter((b): b is string => !!b))];
    const brands = new Map((brandCodes.length ? (await client.query(`select id, code from catalogue.brands where code = any($1::text[]) and status = 'active'`, [brandCodes])).rows : []).map((b) => [b.code as string, b.id as string]));
    const outcomes: Outcome[] = [];
    const extra = batch.number ? { importBatch: batch.number } : { dryRun: true };
    for (const group of groups) {
      const first = group.rows[0];
      const target = targets.get(group.code);
      if (target && batch.mode === 'add') { add(first, `Item ${group.code} already exists; use the mode "add or update" or "update" to change it.`); continue; }
      if (!target && batch.mode === 'update') { add(first, `No item has the code ${group.code}; use the mode "add" or "add or update" to add it.`); continue; }
      if (target) {
        if (target.kind !== 'product') { add(first, `${group.code} is a service; bulk import changes products.`); continue; }
        if (target.status === 'retired') { add(first, `${group.code} is retired; a retired item cannot come back.`); continue; }
        if (target.draftState) { add(first, `${group.code} has ${target.draftState === 'in_review' ? 'a draft waiting for review' : 'unpublished draft changes'}; publish or discard them first.`); continue; }
        if (target.categoryId !== batch.categoryId) { add(first, `${group.code} is in another category; import it with that category's template.`); continue; }
      }
      if (group.item.brandCode && !brands.has(group.item.brandCode)) { add(first, `brand_code: no active brand ${group.item.brandCode}.`); continue; }
      await client.query('savepoint item');
      try {
        const before = target ? await this.catalogue.liveDraft(client, target.id) : null;
        const { draft, variantRows } = mergeDraft(before, group, group.item.brandCode ? brands.get(group.item.brandCode) : undefined);
        const result = await this.catalogue.importPublish(client, actor, meta, { itemId: target?.id ?? null, categoryId: batch.categoryId, code: group.code, draft, extra });
        if ('problems' in result) {
          await client.query('rollback to savepoint item');
          for (const p of result.problems) {
            const index = /^variants\[(\d+)\]/.exec(p.field);
            const rowNo = index ? (variantRows.get(Number(index[1])) ?? first) : first;
            const where = index && !variantRows.has(Number(index[1])) ? `variant ${draft.variants[Number(index[1])]?.code ?? ''} (not in this file): ` : '';
            add(rowNo, `${where}${column(p.field)}: ${p.message}.`);
          }
          continue;
        }
        await client.query('release savepoint item');
        const after = batch.number ? await this.catalogue.liveDraft(client, result.id) : null;
        outcomes.push({ itemId: result.id, code: group.code, action: result.created ? 'added' : 'updated', before, after, afterVersion: result.version });
      } catch (error) {
        await client.query('rollback to savepoint item');
        if (!(error instanceof ProblemError)) throw error;
        add(first, (error.getResponse() as { detail: string }).detail);
      }
    }
    return outcomes;
  }
}
