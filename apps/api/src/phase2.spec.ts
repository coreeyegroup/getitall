/**
 * Phase 2 exit test (build 0.25.0): a professional without a service's skill cannot be offered for it and can after
 * passing the academy test; a 500-row product file with errors is rejected row by row, corrected, imported, updated
 * and reverted; an institution limited to its assortment can be priced and quoted only what is in it; an AMC template
 * is drafted and activated.
 * Runs the real HTTP API and the admin command line against GETITALL_TEST_DATABASE_URL (skipped without it).
 * Must never: run against a database whose name lacks "test" (resetTestDatabase refuses).
 */
import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import type { Pool } from 'pg';
import { createPool, migrate, resetTestDatabase } from '@getitall/db';
import { loadEnv } from '@getitall/env';
import { createApp } from './main';
import { parseCsv, toCsv } from './imports/csv';

const databaseUrl = process.env.GETITALL_TEST_DATABASE_URL;
const skip = !databaseUrl && 'GETITALL_TEST_DATABASE_URL not set';
const vars = {
  GETITALL_ENV: 'test', LOG_LEVEL: 'error', DATABASE_URL: databaseUrl, DATABASE_REQUIRED: 'true',
  GETITALL_SECRET_KEY: Buffer.alloc(32, 6).toString('base64'), MESSAGING_PROVIDER: 'memory',
};
const root = join(__dirname, '..', '..', '..');

let app: INestApplication;
let pool: Pool;
let base = '';

type Json = Record<string, any>;
async function call(token: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${base}/api/v1${path}`, {
    method, headers: { 'content-type': 'application/json', 'user-agent': 'phase2-spec', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Json };
}
const ok = async (promise: Promise<{ status: number; body: Json }>, status = 200) => {
  const result = await promise;
  assert.equal(result.status, status, JSON.stringify(result.body).slice(0, 2000));
  return result.body;
};
const admin = (args: string[], input?: string) => execFileSync(process.execPath, [join(__dirname, 'admin.js'), ...args], {
  env: { ...process.env, ...vars, GETITALL_RELEASE_DIR: root }, encoding: 'utf8', input,
});
const password = (loginId: string, secret: string) => call(null, 'POST', '/auth/password/login', { loginId, password: secret });
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

before(async () => {
  if (!databaseUrl) return;
  pool = createPool(databaseUrl, 'test-setup');
  await resetTestDatabase(pool);
  await migrate(pool, join(root, 'db', 'migrations'));
  app = await createApp(loadEnv(vars), { project: 'getitall-platform', version: '9.9.9', revision: 'test' }, { consoleDir: null });
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
});
after(async () => { await app?.close(); await pool?.end(); });

test('Phase 2 exit: skill gating, bulk import with dry run and revert, institution assortment and quote, AMC', { skip, timeout: 600_000 }, async () => {
  admin(['bootstrap-owner', 'Owner One', '9400000001']);
  admin(['set-login', '9400000001', 'owner.one'], 'owner passphrase 01');
  const owner = (await ok(password('owner.one', 'owner passphrase 01'))).token;
  const newPerson = async (name: string, phone: string, loginId: string) => {
    const person = await ok(call(owner, 'POST', '/identity/people', { name, phone }), 201);
    await ok(call(owner, 'PUT', `/identity/people/${person.id}/login`, { loginId, password: `first passphrase ${phone}` }));
    const first = (await ok(password(loginId, `first passphrase ${phone}`))).token;
    await ok(call(first, 'POST', '/auth/password/change', { currentPassword: `first passphrase ${phone}`, newPassword: `second passphrase ${phone}` }));
    return { id: person.id as string, token: (await ok(password(loginId, `second passphrase ${phone}`))).token as string };
  };
  await newPerson('Second Admin', '9400000002', 'second.admin');
  admin(['grant', '9400000002', 'platform_admin']);
  const checker = (await ok(password('second.admin', 'second passphrase 9400000002'))).token;
  const approve = async (result: Json) => { if (result.approvalId) await ok(call(checker, 'POST', `/approvals/${result.approvalId}/approve`, {})); };
  const setting = async (key: string, scopeNodeId: string | null, value: unknown) => approve(await ok(call(owner, 'POST', '/settings/changes', { key, scopeNodeId, value }), 201));
  const resolve = (q: Record<string, string | number>) => ok(call(owner, 'GET', `/pricing/resolve?${new URLSearchParams(Object.entries({ quantity: 1, ...q }).map(([k, v]) => [k, String(v)] as [string, string]))}`));

  const india = (await ok(call(owner, 'GET', '/geography/nodes?level=country'))).data[0];
  const ka = await ok(call(owner, 'POST', '/geography/nodes', { level: 'state', parentId: india.id, code: 'KA', name: 'Karnataka', gstStateCode: '29' }), 201);
  const blr = await ok(call(owner, 'POST', '/geography/nodes', { level: 'city', parentId: ka.id, code: 'BLR', name: 'Bengaluru' }), 201);
  const hsr = await ok(call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: blr.id, code: 'HSR', name: 'HSR Layout', pincodes: ['560102'] }), 201);

  // ── 1. skill gating: a service that needs a skill, a professional who does not hold it yet ──
  const skill = await ok(call(owner, 'POST', '/catalogue/skills', { code: 'ac-gas-charging', name: 'AC gas charging' }), 201);
  const repairs = await ok(call(owner, 'POST', '/catalogue/categories', { code: 'ac-repair', name: 'AC repair', kind: 'service', hsnSac: '998719', gstRateBp: 1800 }), 201);
  const gas = await ok(call(owner, 'POST', '/catalogue/items', { kind: 'service', categoryId: repairs.id, code: 'ac-gas-refill', name: 'AC gas refill' }), 201);
  const gasDraft = await ok(call(owner, 'PUT', `/catalogue/items/${gas.id}/draft`, { draft: { name: 'AC gas refill', variants: [{ code: 'split', name: 'Split AC', durationMinutes: 90 }], service: { pricingMethod: 'inspect_quote', skills: ['ac-gas-charging'] } } }));
  await ok(call(owner, 'POST', `/catalogue/items/${gas.id}/submit`));
  await ok(call(owner, 'PUT', '/catalogue/availability', { subjectType: 'category', subjectId: repairs.id, nodeId: null, kind: 'on' }));
  const agreement = await ok(call(owner, 'POST', '/partners/agreements', { partnerType: 'professional', title: 'Professional agreement', body: 'Terms of serving on GETITALL.' }), 201);
  await ok(call(owner, 'POST', `/partners/agreements/${agreement.id}/publish`));
  const pro = await ok(call(owner, 'POST', '/partners', { legalName: 'Ravi Kumar', constitution: 'individual', types: ['professional'], homeNodeId: blr.id }), 201);
  const ravi = await newPerson('Ravi Kumar', '9400000201', 'ravi.kumar');
  await ok(call(owner, 'POST', `/partners/${pro.id}/staff`, { personId: ravi.id, role: 'owner' }), 201);
  const tax = await ok(call(owner, 'POST', `/partners/${pro.id}/tax-ids`, { kind: 'pan', value: 'CCCPK2222B' }), 201);
  const bank = await ok(call(owner, 'POST', `/partners/${pro.id}/bank-accounts`, { holderName: 'Ravi Kumar', ifsc: 'KKBK0000958', accountNumber: '1100098765' }), 201);
  await ok(call(owner, 'POST', `/partners/${pro.id}/coverage`, { nodeId: blr.id }), 201);
  const cat = await ok(call(owner, 'POST', `/partners/${pro.id}/categories`, { categoryId: repairs.id }), 201);
  await ok(call(checker, 'POST', `/partners/parts/business/${pro.id}/decide`, { decision: 'verified', reason: 'Seen' }));
  await ok(call(checker, 'POST', `/partners/parts/tax_id/${tax.id}/decide`, { decision: 'verified', reason: 'Seen' }));
  await ok(call(checker, 'POST', `/partners/parts/bank_account/${bank.id}/decide`, { decision: 'verified', reason: 'Seen' }));
  await ok(call(checker, 'POST', `/partners/parts/category/${cat.id}/decide`, { decision: 'verified', reason: 'Seen' }));
  for (const docType of ['identity', 'police_check']) {
    const d = await ok(call(ravi.token, 'POST', `/partners/${pro.id}/documents`, { docType, number: `${docType}-1`, expiresOn: future(400) }), 201);
    await ok(call(owner, 'POST', `/partners/parts/document/${d.id}/decide`, { decision: 'verified', reason: 'Original seen' }));
  }
  await ok(call(ravi.token, 'POST', `/partners/${pro.id}/agreements/${agreement.id}/accept`));
  await approve(await ok(call(owner, 'POST', `/partners/${pro.id}/activate`, { note: 'Verified' })));
  await ok(call(ravi.token, 'POST', `/partners/${pro.id}/offers`, { itemId: gas.id }), 201);
  let here = (await ok(call(owner, 'GET', `/partners/offers?itemId=${gas.id}&nodeId=${hsr.id}`))).here;
  assert.deepEqual(here.eligible, []);
  assert.ok(here.blocked[0].reasons.includes("no one on the partner's team holds ac-gas-charging (the academy test grants it)"), JSON.stringify(here.blocked));

  // A trainer writes the module and the test; the answers never reach the person taking it.
  await newPerson('Asha Trainer', '9400000301', 'asha.trainer');
  admin(['grant', '9400000301', 'trainer']);
  const trainer = (await ok(password('asha.trainer', 'second passphrase 9400000301'))).token;
  assert.equal((await call(ravi.token, 'POST', '/academy/modules', { skillId: skill.id, title: 'Gas charging', body: 'x' })).status, 403);
  await ok(call(trainer, 'POST', '/academy/modules', { skillId: skill.id, title: 'Gas charging safely', body: 'Check for leaks first. Weigh the refrigerant.', videoUrl: 'https://videos.example/gas' }), 201);
  assert.equal((await call(trainer, 'POST', '/academy/tests', { skillId: skill.id, title: 'Bad', questions: [{ text: 'q', options: ['a'], answer: 0 }] })).status, 400);
  const questions = [
    { text: 'What do you check before charging gas?', options: ['Leaks', 'The remote'], answer: 0 },
    { text: 'How is refrigerant measured?', options: ['By eye', 'By weight'], answer: 1 },
    { text: 'Which gas does a modern split AC use?', options: ['R32', 'Air', 'Water'], answer: 0 },
    { text: 'Who may charge gas?', options: ['Anyone', 'A trained technician'], answer: 1 },
    { text: 'Wear gloves?', options: ['Yes', 'No'], answer: 0 },
  ];
  const quiz = await ok(call(trainer, 'POST', '/academy/tests', { skillId: skill.id, title: 'AC gas charging test', questions, passMarkPct: 80 }), 201);
  const course = await ok(call(ravi.token, 'GET', '/academy'));
  assert.deepEqual(course.data.find((s: Json) => s.code === 'ac-gas-charging').tests.map((t: Json) => t.questionCount), [5]);
  const shown = await ok(call(ravi.token, 'GET', `/academy/tests/${quiz.id}`));
  assert.equal(JSON.stringify(shown.questions).includes('answer'), false, 'answers stay on the server');
  assert.equal((await ok(call(trainer, 'GET', `/academy/tests/${quiz.id}`))).questions[0].answer, 0);
  // Three of five right is 60%: a fail, and a retake must wait (setting).
  const fail = await ok(call(ravi.token, 'POST', `/academy/tests/${quiz.id}/attempt`, { answers: [0, 1, 0, 0, 1] }));
  assert.deepEqual([fail.scorePct, fail.passed, fail.skillGranted], [60, false, null]);
  assert.equal((await call(ravi.token, 'POST', `/academy/tests/${quiz.id}/attempt`, { answers: [0, 1, 0, 1, 0] })).status, 429);
  await setting('academy.retake_wait_minutes', null, 0);
  const pass = await ok(call(ravi.token, 'POST', `/academy/tests/${quiz.id}/attempt`, { answers: [0, 1, 0, 1, 0] }));
  assert.deepEqual([pass.scorePct, pass.passed, pass.skillGranted], [100, true, 'AC gas charging']);
  here = (await ok(call(owner, 'GET', `/partners/offers?itemId=${gas.id}&nodeId=${hsr.id}`))).here;
  assert.deepEqual(here.eligible.map((o: Json) => o.partnerName), ['Ravi Kumar'], 'after passing, the professional can be offered');
  const gasPrice = await resolve({ variantId: gasDraft.draft.variants[0].id, nodeId: hsr.id });
  assert.ok(gasPrice.steps.some((s: string) => /Ravi Kumar offers it here without a price/.test(s)));
  const mine = await ok(call(ravi.token, 'GET', `/academy/holders?personId=${ravi.id}`));
  assert.deepEqual([mine.data.map((g: Json) => g.skillCode), mine.attempts.length], [['ac-gas-charging'], 2]);
  assert.equal((await call(ravi.token, 'GET', '/academy/holders')).status, 403, 'only for themself without academy:read');
  // A trainer revokes the skill: the offer stops; switching the setting off at a place lifts the gate there.
  await ok(call(trainer, 'POST', `/academy/grants/${mine.data[0].id}/revoke`, { reason: 'Failed a field audit' }));
  assert.equal((await ok(call(owner, 'GET', `/partners/offers?itemId=${gas.id}&nodeId=${hsr.id}`))).here.eligible.length, 0);
  await setting('academy.skills_required', blr.id, false);
  assert.equal((await ok(call(owner, 'GET', `/partners/offers?itemId=${gas.id}&nodeId=${hsr.id}`))).here.eligible.length, 1);
  await setting('academy.skills_required', blr.id, true);
  await ok(call(trainer, 'POST', '/academy/grants', { personId: ravi.id, skillId: skill.id, note: 'Manufacturer certificate RC-77', expiresOn: future(365) }), 201);
  assert.equal((await ok(call(owner, 'GET', `/partners/offers?itemId=${gas.id}&nodeId=${hsr.id}`))).here.eligible.length, 1);

  // ── 2. bulk import: 500 rows with errors, rejected row by row, corrected, imported, updated, reverted ──
  const grocery = await ok(call(owner, 'POST', '/catalogue/categories', { code: 'grocery', name: 'Grocery', kind: 'product', hsnSac: '1006', gstRateBp: 500, packagedGoods: true }), 201);
  await ok(call(owner, 'POST', `/catalogue/categories/${grocery.id}/attributes`, { code: 'grain', name: 'Grain', type: 'choice', options: ['Long', 'Short'], required: true }), 201);
  await ok(call(owner, 'POST', `/catalogue/categories/${grocery.id}/attributes`, { code: 'size_kg', name: 'Size', type: 'number', required: true, variant: true }), 201);
  await ok(call(owner, 'POST', '/catalogue/brands', { code: 'royal-grains', name: 'Royal Grains' }), 201);
  const template = await ok(call(owner, 'GET', `/imports/template?categoryId=${grocery.id}`));
  assert.equal(template.fileName, 'getitall-products-grocery.csv');
  const columns: string[] = template.columns;
  assert.deepEqual(columns.slice(-2), ['attr_grain', 'attr_size_kg']);
  const legal = { manufacturer: 'Royal Grains Pvt Ltd', manufacturer_address: '1 Mill Road, Mandya', country_of_origin: 'India', customer_care: '1800 123 456' };
  const row = (i: number, variant: number, over: Record<string, string> = {}) => {
    const values: Record<string, string> = {
      item_code: `rice-${i}`, name: `Rice ${i}`, brand_code: 'royal-grains', variant_code: `${variant}kg`, variant_name: `${variant} kg`, mrp_rupees: `${100 + i}.${variant}0`,
      net_quantity: String(variant), net_unit: 'kg', attr_grain: i % 2 ? 'Long' : 'short', attr_size_kg: String(variant), ...legal, ...over,
    };
    return columns.map((c) => values[c] ?? '');
  };
  const rows: string[][] = [];
  for (let i = 1; i <= 250; i++) for (const v of [1, 5]) rows.push(row(i, v));
  const broken = rows.map((r) => [...r]);
  const at = (c: string) => columns.indexOf(c);
  broken[2][at('mrp_rupees')] = 'ninety';             // row 3: not an amount
  broken[9][at('attr_grain')] = 'Medium';             // row 10: not an option
  broken[20][at('brand_code')] = 'no-such-brand';     // row 21: unknown brand (and row 22 now disagrees with it)
  broken[41][at('country_of_origin')] = '';            // row 42 (rice-21 5kg): still filled from row 41 for the item, so fine
  broken[60][at('net_unit')] = 'bags';                // row 61: not a unit
  broken[63][at('name')] = 'Another name';            // row 64: disagrees with row 63
  broken[100][at('manufacturer')] = '';
  broken[101][at('manufacturer')] = '';                // rows 101-102: a packaged product needs its maker
  const brokenCsv = toCsv(columns, broken);
  assert.equal((await call(owner, 'POST', '/imports', { categoryId: grocery.id, mode: 'add', csv: 'item_code,variant_code,colour\nx,y,z\n' })).status, 400, 'unknown column');
  const checked = await ok(call(owner, 'POST', '/imports', { categoryId: grocery.id, mode: 'add', fileName: 'rice.csv', csv: brokenCsv }), 201);
  assert.equal(checked.rowCount, 500);
  const errorRows = checked.errors.map((e: Json) => e.rowNo);
  assert.deepEqual(errorRows, [3, 10, 21, 22, 61, 64, 101], JSON.stringify(checked.errors));
  const byRow = new Map(checked.errors.map((e: Json) => [e.rowNo, e.errors.join(' ')]));
  assert.match(byRow.get(3) as string, /mrp_rupees must be an amount/);
  assert.match(byRow.get(10) as string, /Grain must be one of Long, Short/);
  assert.match(byRow.get(21) as string, /no active brand no-such-brand/);
  assert.match(byRow.get(22) as string, /differ from the item's first row \(row 21\): brand_code/);
  assert.match(byRow.get(61) as string, /net_unit must be one of/);
  assert.match(byRow.get(64) as string, /differ from the item's first row \(row 63\): name/);
  assert.match(byRow.get(101) as string, /manufacturer: manufacturer, packer or importer name is required/);
  assert.equal((await pool.query(`select count(*)::int as n from catalogue.items where category_id = $1`, [grocery.id])).rows[0].n, 0, 'the dry run changed nothing');
  assert.equal((await call(owner, 'POST', `/imports/${checked.id}/apply`)).status, 400, 'a file with errors cannot be applied');
  const withErrors = await ok(call(owner, 'GET', `/imports/${checked.id}/errors`));
  const back = parseCsv(withErrors.csv);
  assert.deepEqual([back.header.at(-1), back.rows.length], ['errors', 500]);
  assert.match(back.rows[2].at(-1) as string, /mrp_rupees/);
  assert.equal(back.rows[0].at(-1), '');

  // Corrected, the same file checks clean and imports in one batch.
  const good = await ok(call(owner, 'POST', '/imports', { categoryId: grocery.id, mode: 'add', fileName: 'rice-fixed.csv', csv: toCsv(columns, rows) }), 201);
  assert.deepEqual([good.errorCount, good.adds, good.updates], [0, 250, 0]);
  const applied = await ok(call(owner, 'POST', `/imports/${good.id}/apply`));
  assert.deepEqual([applied.applied, applied.adds], [true, 250]);
  const live = (await pool.query(`select count(*)::int as n from catalogue.items where category_id = $1 and status = 'live'`, [grocery.id])).rows[0].n;
  assert.equal(live, 250);
  const rice7 = (await pool.query(`select id from catalogue.items where code = 'rice-7'`)).rows[0].id;
  const rice7Item = await ok(call(owner, 'GET', `/catalogue/items/${rice7}`));
  assert.deepEqual([rice7Item.live.variants.length, rice7Item.live.variants[1].mrpPaise, rice7Item.live.attributes.grain], [2, 10750, 'Long']);
  assert.equal((await call(owner, 'POST', `/imports/${good.id}/apply`)).status, 409, 'applied once');
  assert.match((await ok(call(owner, 'POST', '/imports', { categoryId: grocery.id, mode: 'add', csv: toCsv(columns, [row(7, 1)]) }), 201)).errors[0].errors[0], /already exists/);
  assert.match((await ok(call(owner, 'POST', '/imports', { categoryId: grocery.id, mode: 'update', csv: toCsv(columns, [row(999, 1)]) }), 201)).errors[0].errors[0], /No item has the code rice-999/);

  // An update batch: a new name and a new 10 kg variant on rice-7, keeping its variants and packs; and one new item.
  const update = toCsv(['item_code', 'name', 'variant_code', 'variant_name', 'mrp_rupees', 'net_quantity', 'net_unit', 'attr_size_kg'], [
    ['rice-7', 'Rice 7 premium', '10kg', '10 kg', '990', '10', 'kg', '10'],
  ]);
  const updateBatch = await ok(call(owner, 'POST', '/imports', { categoryId: grocery.id, mode: 'add_update', csv: update }), 201);
  assert.deepEqual([updateBatch.errorCount, updateBatch.updates], [0, 1], JSON.stringify(updateBatch.errors));
  await ok(call(owner, 'POST', `/imports/${updateBatch.id}/apply`));
  const updated = await ok(call(owner, 'GET', `/catalogue/items/${rice7}`));
  assert.deepEqual([updated.name, updated.live.variants.map((v: Json) => v.code)], ['Rice 7 premium', ['1kg', '5kg', '10kg']]);
  assert.equal(updated.live.variants[0].id, rice7Item.live.variants[0].id, 'variant ids are kept, so prices still point at them');
  await ok(call(owner, 'POST', `/imports/${updateBatch.id}/revert`, { reason: 'Wrong name from the supplier' }));
  const restored = await ok(call(owner, 'GET', `/catalogue/items/${rice7}`));
  assert.deepEqual([restored.name, restored.live.variants.map((v: Json) => v.code)], ['Rice 7', ['1kg', '5kg']]);
  assert.equal((await call(owner, 'POST', `/imports/${updateBatch.id}/revert`, { reason: 'again' })).status, 409);

  // A second person must approve when the setting asks for it.
  await setting('catalogue.publish_second_person', null, true);
  const another = await ok(call(owner, 'POST', '/imports', { categoryId: grocery.id, mode: 'add', csv: toCsv(columns, [row(300, 1)]) }), 201);
  const pending = await ok(call(owner, 'POST', `/imports/${another.id}/apply`));
  assert.equal(pending.applied, false);
  assert.equal((await call(owner, 'POST', `/approvals/${pending.approvalId}/approve`, {})).body.code, 'maker_cannot_check');
  await ok(call(checker, 'POST', `/approvals/${pending.approvalId}/approve`, {}));
  assert.equal((await ok(call(owner, 'GET', `/imports/${another.id}`))).status, 'applied');
  await setting('catalogue.publish_second_person', null, false);

  // Revert is refused while an imported item has changed since, and goes through once it is back.
  const rice9 = (await pool.query(`select id from catalogue.items where code = 'rice-9'`)).rows[0].id;
  const rice9Live = (await ok(call(owner, 'GET', `/catalogue/items/${rice9}`))).live;
  await ok(call(owner, 'PUT', `/catalogue/items/${rice9}/draft`, { draft: { ...rice9Live, name: 'Rice 9 renamed' } }));
  const refused = await call(owner, 'POST', `/imports/${good.id}/revert`, { reason: 'Supplier withdrew the range' });
  assert.equal(refused.status, 409);
  assert.match(refused.body.detail, /rice-9 has a draft in progress.*Nothing was changed/);
  await ok(call(owner, 'POST', `/catalogue/items/${rice9}/discard-draft`));
  const reverted = await ok(call(owner, 'POST', `/imports/${good.id}/revert`, { reason: 'Supplier withdrew the range' }));
  assert.equal(reverted.items, 250);
  assert.equal((await pool.query(`select count(*)::int as n from catalogue.items where category_id = $1 and status = 'retired'`, [grocery.id])).rows[0].n, 250);
  const batches = await ok(call(owner, 'GET', '/imports'));
  assert.deepEqual(batches.data.find((b: Json) => b.id === good.id).status, 'reverted');

  // ── 3. an institution limited to its assortment ──
  const cleaning = await ok(call(owner, 'POST', '/catalogue/categories', { code: 'cleaning', name: 'Cleaning', kind: 'product', hsnSac: '3402', gstRateBp: 1800 }), 201);
  const product = async (code: string, name: string) => {
    const item = await ok(call(owner, 'POST', '/catalogue/items', { kind: 'product', categoryId: cleaning.id, code, name }), 201);
    const draft = await ok(call(owner, 'PUT', `/catalogue/items/${item.id}/draft`, { draft: { name, variants: [{ code: '5l', name: '5 litre', mrpPaise: 90000 }] } }));
    await ok(call(owner, 'POST', `/catalogue/items/${item.id}/submit`));
    return { id: item.id as string, variantId: draft.draft.variants[0].id as string };
  };
  const disinfectant = await product('hospital-disinfectant', 'Hospital disinfectant');
  const perfume = await product('room-perfume', 'Room perfume');
  await ok(call(owner, 'PUT', '/catalogue/availability', { subjectType: 'category', subjectId: cleaning.id, nodeId: null, kind: 'on' }));
  const retail = await ok(call(owner, 'POST', '/pricing/lists', { code: 'retail', name: 'Retail', targetType: 'everyone', includesGst: true }), 201);
  for (const p of [disinfectant, perfume]) await ok(call(owner, 'PUT', `/pricing/lists/${retail.id}/lines`, { variantId: p.variantId, pricePaise: 85000 }));
  await ok(call(owner, 'PATCH', `/pricing/lists/${retail.id}`, { version: (await ok(call(owner, 'GET', `/pricing/lists/${retail.id}`))).version, status: 'active' }));
  admin(['setting', 'buyers.institution_enabled', 'true', blr.id]);
  const hospital = await ok(call(owner, 'POST', '/accounts/organisations', { buyerType: 'institution', type: 'hospital', legalName: 'City General Hospital', homeNodeId: blr.id }), 201);
  await ok(call(owner, 'POST', `/accounts/organisations/${hospital.id}/sites`, { name: 'Main campus', address: '1 Hospital Road, HSR', pincode: '560102' }), 201);
  await ok(call(owner, 'POST', `/accounts/organisations/${hospital.id}/agreements`, { kind: 'rate_contract', reference: 'CGH/2027/1', validFrom: '2026-12-01', validTo: '2027-11-30' }), 201);
  await approve(await ok(call(owner, 'POST', `/accounts/organisations/${hospital.id}/activate`, { note: 'Registration checked' })));
  const approved = await ok(call(owner, 'POST', '/catalogue/assortments', { code: 'hospital-approved', name: 'Hospital approved list' }), 201);
  await ok(call(owner, 'POST', `/catalogue/assortments/${approved.id}/items`, { add: [disinfectant.id] }));
  // Before the assortment applies, the hospital may buy both; after, only what is in it.
  assert.equal((await resolve({ variantId: perfume.variantId, nodeId: hsr.id, organisationId: hospital.id })).available, true);
  const target = await ok(call(owner, 'POST', `/catalogue/assortments/${approved.id}/targets`, { targetType: 'organisation', targetId: hospital.id, restrictTo: true }), 201);
  const blocked = await resolve({ variantId: perfume.variantId, nodeId: hsr.id, organisationId: hospital.id });
  assert.equal(blocked.available, false);
  assert.ok(blocked.reasons.includes('This buyer may buy only from the assortment Hospital approved list, and this item is not in it.'), JSON.stringify(blocked.reasons));
  assert.equal((await resolve({ variantId: disinfectant.variantId, nodeId: hsr.id, organisationId: hospital.id })).available, true);
  assert.equal((await resolve({ variantId: perfume.variantId, nodeId: hsr.id })).available, true, 'retail buyers are never limited');
  const quote = await ok(call(owner, 'POST', '/pricing/quotes', { title: 'Disinfectant for 2027', organisationId: hospital.id, nodeId: hsr.id }), 201);
  const notAllowed = await call(owner, 'PUT', `/pricing/quotes/${quote.id}`, { version: quote.version, lines: [{ variantId: perfume.variantId, description: 'Room perfume', quantity: 10 }] });
  assert.equal(notAllowed.status, 400);
  assert.match(notAllowed.body.detail, /^Line 1: This buyer may buy only from the assortment Hospital approved list/);
  const quoted = await ok(call(owner, 'PUT', `/pricing/quotes/${quote.id}`, { version: quote.version, lines: [{ variantId: disinfectant.variantId, description: 'Hospital disinfectant', quantity: 40 }] }));
  assert.equal(quoted.lines[0].pricePaise, 85000);
  const file = await ok(call(owner, 'GET', `/catalogue/assortments/${approved.id}`));
  assert.deepEqual([file.items.map((i: Json) => i.code), file.targets[0].targetName], [['hospital-disinfectant'], 'City General Hospital']);
  await ok(call(owner, 'POST', `/catalogue/assortment-targets/${target.id}/remove`));
  assert.equal((await resolve({ variantId: perfume.variantId, nodeId: hsr.id, organisationId: hospital.id })).available, true);

  // ── 4. an AMC template: drafted, refused until complete, activated by a reviewer ──
  const amc = await ok(call(owner, 'POST', '/catalogue/amc-templates', { code: 'ac-care-yearly', name: 'AC care, yearly', serviceItemIds: [gas.id], visitsPerYear: 3, responseHours: 48, parts: 'charged' }), 201);
  assert.equal(amc.status, 'draft');
  assert.match((await call(owner, 'PATCH', `/catalogue/amc-templates/${amc.id}`, { version: amc.version, status: 'active' })).body.detail, /Set a price per year or per month/);
  assert.match((await call(owner, 'POST', '/catalogue/amc-templates', { code: 'bad-amc', name: 'Bad', serviceItemIds: [disinfectant.id], visitsPerYear: 1 })).body.detail, /covers services only/);
  const active = await ok(call(owner, 'PATCH', `/catalogue/amc-templates/${amc.id}`, { version: amc.version, priceYearPaise: 249900, status: 'active' }));
  assert.deepEqual([active.status, active.priceYearPaise, active.visitsPerYear], ['active', 249900, 3]);
  assert.equal((await ok(call(owner, 'GET', '/catalogue/amc-templates?status=active'))).data.length, 1);

  const audit = (await pool.query(`select distinct action from audit.entries`)).rows.map((r) => r.action as string);
  for (const action of ['academy.test.passed', 'academy.test.failed', 'academy.skill.granted', 'academy.skill.revoked', 'imports.batch.checked', 'imports.batch.applied', 'imports.batch.reverted', 'catalogue.assortment.target_added', 'catalogue.amc.activated']) {
    assert.ok(audit.includes(action), action);
  }
});
