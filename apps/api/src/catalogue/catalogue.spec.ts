/**
 * Phase 2 catalogue acceptance test (build 0.22.0): the authenticator is optional (and can be required again); the
 * catalogue team builds categories with attributes, products with variants and packs, services with options, skills
 * and add-ons; incomplete listings cannot go live; submissions from non-reviewers wait for a second person; variant
 * ids stay stable across edits; availability is switched per place and explained.
 * Runs the real HTTP API and the admin command line against GETITALL_TEST_DATABASE_URL (skipped without it).
 * Must never: run against a database whose name lacks "test" (resetTestDatabase refuses).
 */
import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { createPool, migrate, resetTestDatabase } from '@getitall/db';
import { loadEnv } from '@getitall/env';
import { createApp } from '../main';
import { codeAt, currentStep } from '../identity/totp';

const databaseUrl = process.env.GETITALL_TEST_DATABASE_URL;
const skip = !databaseUrl && 'GETITALL_TEST_DATABASE_URL not set';
const vars = {
  GETITALL_ENV: 'test', LOG_LEVEL: 'error', DATABASE_URL: databaseUrl, DATABASE_REQUIRED: 'true',
  GETITALL_SECRET_KEY: Buffer.alloc(32, 9).toString('base64'), MESSAGING_PROVIDER: 'memory',
};
const root = join(__dirname, '..', '..', '..', '..');

let app: INestApplication;
let base = '';

type Json = Record<string, any>;
async function call(token: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${base}/api/v1${path}`, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Json };
}
const ok = async (promise: Promise<{ status: number; body: Json }>, status = 200) => {
  const result = await promise;
  assert.equal(result.status, status, JSON.stringify(result.body));
  return result.body;
};
const admin = (args: string[], input?: string) => execFileSync(process.execPath, [join(__dirname, '..', 'admin.js'), ...args], {
  env: { ...process.env, ...vars, GETITALL_RELEASE_DIR: root }, encoding: 'utf8', input,
});
const password = (loginId: string, secret: string) => call(null, 'POST', '/auth/password/login', { loginId, password: secret });

before(async () => {
  if (!databaseUrl) return;
  const pool = createPool(databaseUrl, 'test-setup');
  await resetTestDatabase(pool);
  await migrate(pool, join(root, 'db', 'migrations'));
  await pool.end();
  app = await createApp(loadEnv(vars), { project: 'getitall-platform', version: '9.9.9', revision: 'test' }, { consoleDir: null });
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
});
after(async () => { await app?.close(); });

test('the authenticator is optional, personal once set up, and can be required by role', { skip, timeout: 120_000 }, async () => {
  admin(['bootstrap-owner', 'Owner One', '9100000001']);
  admin(['set-login', '9100000001', 'owner.one'], 'owner passphrase 01');
  const first = await ok(password('owner.one', 'owner passphrase 01'));
  assert.deepEqual(first.mfa, { required: false, enrolled: false, requiredByPolicy: false }, 'optional by default');
  await ok(call(first.token, 'GET', '/geography/nodes'));

  // Someone who sets one up is asked for it at every login.
  const { secret } = await ok(call(first.token, 'POST', '/auth/mfa/enrol'));
  await ok(call(first.token, 'POST', '/auth/mfa/verify', { code: codeAt(secret, currentStep()) }));
  const second = await ok(password('owner.one', 'owner passphrase 01'));
  assert.deepEqual(second.mfa, { required: true, enrolled: true, requiredByPolicy: false });
  assert.equal((await call(second.token, 'GET', '/geography/nodes')).body.code, 'mfa_required');
  await ok(call(second.token, 'POST', '/auth/mfa/verify', { code: codeAt(secret, currentStep() + 1) }));

  // A role can require it (break-glass setting from the server, audited); then it cannot be removed by its holder.
  assert.match(admin(['setting', 'identity.mfa_required_roles', 'owner,platform_admin']), /now "owner,platform_admin"/);
  assert.match(admin(['setting', 'identity.mfa_required_roles']), /= "owner,platform_admin"/);
  assert.throws(() => admin(['setting', 'identity.mfa_required_roles', 'Owner!']), /wrong format/);
  assert.equal((await call(second.token, 'POST', '/auth/mfa/remove', { code: codeAt(secret, currentStep()) })).body.code, 'mfa_required_by_policy');
  admin(['setting', 'identity.mfa_required_roles', '']);
  // Codes are accepted one step either side of now and never twice, so let the next code be fresh without waiting.
  const pool = createPool(databaseUrl!, 'test-mfa');
  await pool.query(`update identity.totp_factors set last_used_step = last_used_step - 3`);
  await pool.end();
  assert.equal((await call(second.token, 'POST', '/auth/mfa/remove', { code: '000000' })).status, 401, 'a wrong code removes nothing');
  await ok(call(second.token, 'POST', '/auth/mfa/remove', { code: codeAt(secret, currentStep() - 1) }));
  assert.deepEqual((await ok(password('owner.one', 'owner passphrase 01'))).mfa, { required: false, enrolled: false, requiredByPolicy: false });
  const audit = await ok(call((await ok(password('owner.one', 'owner passphrase 01'))).token, 'GET', '/audit?action=settings.value.changed'));
  assert.ok(audit.data.some((e: Json) => e.actorLabel === 'system:cli'), 'the server change is in the audit log');
});

test('Phase 2 catalogue: categories, products, services, review, stable variants, availability by place', { skip, timeout: 180_000 }, async () => {
  const owner = (await ok(password('owner.one', 'owner passphrase 01'))).token;

  // ── categories and attributes (inherited down the tree) ──
  const home = await ok(call(owner, 'POST', '/catalogue/categories', { code: 'home-appliances', name: 'Home appliances', kind: 'product', hsnSac: '8509', gstRateBp: 1800, packagedGoods: true }), 201);
  const kitchen = await ok(call(owner, 'POST', '/catalogue/categories', { parentId: home.id, code: 'kitchen', name: 'Kitchen', kind: 'product' }), 201);
  const mixers = await ok(call(owner, 'POST', '/catalogue/categories', { parentId: kitchen.id, code: 'mixer-grinders', name: 'Mixer grinders', kind: 'product' }), 201);
  assert.equal((await call(owner, 'POST', '/catalogue/categories', { parentId: kitchen.id, code: 'kitchen-repair', name: 'Repair', kind: 'service' })).status, 400, 'a product category holds product categories');
  assert.equal((await call(owner, 'POST', '/catalogue/categories', { code: 'kitchen', name: 'Again', kind: 'product' })).status, 409);
  await ok(call(owner, 'POST', `/catalogue/categories/${home.id}/attributes`, { code: 'warranty_years', name: 'Warranty', type: 'number', unit: 'years', required: true }), 201);
  await ok(call(owner, 'POST', `/catalogue/categories/${mixers.id}/attributes`, { code: 'wattage', name: 'Wattage', type: 'number', unit: 'W', variant: true, required: true, filter: true }), 201);
  await ok(call(owner, 'POST', `/catalogue/categories/${mixers.id}/attributes`, { code: 'colour', name: 'Colour', type: 'choice', options: ['black', 'white'], variant: true }), 201);
  assert.equal((await call(owner, 'POST', `/catalogue/categories/${mixers.id}/attributes`, { code: 'warranty_years', name: 'Again', type: 'text' })).status, 409, 'clashes with an inherited attribute');
  assert.equal((await call(owner, 'POST', `/catalogue/categories/${mixers.id}/attributes`, { code: 'jars', name: 'Jars', type: 'choice' })).status, 400, 'a choice needs options');
  const mixerCategory = await ok(call(owner, 'GET', `/catalogue/categories/${mixers.id}`));
  assert.deepEqual(mixerCategory.attributes.map((a: Json) => [a.code, a.inherited]), [['warranty_years', true], ['colour', false], ['wattage', false]]);
  const brand = await ok(call(owner, 'POST', '/catalogue/brands', { code: 'philips', name: 'Philips' }), 201);

  // ── a product: incomplete drafts cannot go live; legal fields are required for packaged goods ──
  const mixer = await ok(call(owner, 'POST', '/catalogue/items', { kind: 'product', categoryId: mixers.id, code: 'philips-hl7756', name: 'Philips HL7756 mixer grinder' }), 201);
  assert.equal(mixer.status, 'draft');
  assert.equal((await call(owner, 'POST', '/catalogue/items', { kind: 'service', categoryId: mixers.id, code: 'x-service', name: 'Wrong' })).status, 400);
  let draft: Json = { name: 'Philips HL7756 mixer grinder', brandId: brand.id, attributes: { warranty_years: 2 }, variants: [{ code: 'black-750', name: '750 W, black', attributes: { wattage: 750, colour: 'black' } }] };
  const saved = await ok(call(owner, 'PUT', `/catalogue/items/${mixer.id}/draft`, { draft }));
  assert.equal(saved.draft.variants[0].packs[0].code, 'single', 'a product gets a single pack by default');
  const blocked = await call(owner, 'POST', `/catalogue/items/${mixer.id}/submit`);
  assert.equal(blocked.status, 400);
  const fields = blocked.body.errors.map((e: Json) => e.field);
  for (const field of ['variants[0].mrpPaise', 'variants[0].netQuantity', 'legal.manufacturer', 'legal.countryOfOrigin']) assert.ok(fields.includes(field), `${field} should be required: ${fields}`);
  assert.equal((await ok(call(owner, 'GET', `/catalogue/items/${mixer.id}/check`))).ready, false);
  assert.equal((await call(owner, 'PUT', `/catalogue/items/${mixer.id}/draft`, { draft: { ...draft, variants: [{ code: 'x', name: 'x', mrpPaise: 12.5 }] } })).status, 400, 'paise are whole numbers');
  draft = {
    ...saved.draft,
    legal: { manufacturer: 'Philips India Ltd', manufacturerAddress: 'Gurugram, Haryana', countryOfOrigin: 'India', customerCare: '1800 102 2929' },
    variants: [
      { ...saved.draft.variants[0], mrpPaise: 499900, netQuantity: '1', netUnit: 'piece', barcode: '8710103123456',
        packs: [saved.draft.variants[0].packs[0], { code: 'case-6', name: 'Case of 6', units: 6, buyerTypes: ['business', 'institution'], minQty: 1, stepQty: 1 }] },
      { code: 'white-750', name: '750 W, white', attributes: { wattage: 750, colour: 'white' }, mrpPaise: 499900, netQuantity: '1', netUnit: 'piece' },
    ],
  };
  const complete = await ok(call(owner, 'PUT', `/catalogue/items/${mixer.id}/draft`, { draft }));
  assert.equal((await ok(call(owner, 'GET', `/catalogue/items/${mixer.id}/check`))).ready, true);
  const published = await ok(call(owner, 'POST', `/catalogue/items/${mixer.id}/submit`));
  assert.deepEqual([published.published, published.item.version, published.item.status], [true, 1, 'live'], 'a reviewer publishes their own at once');
  const live = await ok(call(owner, 'GET', `/catalogue/items/${mixer.id}`));
  assert.equal(live.live.variants.length, 2);
  assert.equal(live.live.variants[0].mrpPaise, 499900);
  assert.deepEqual(live.live.variants[0].packs.map((p: Json) => p.code).sort(), ['case-6', 'single']);
  const blackId = complete.draft.variants[0].id;
  const whiteId = complete.draft.variants[1].id;

  // Edits wait in a draft while the live version stays on sale; removed variants are retired, ids are kept.
  await ok(call(owner, 'PUT', `/catalogue/items/${mixer.id}/draft`, { draft: { ...complete.draft, variants: [complete.draft.variants[0]] } }));
  assert.equal((await ok(call(owner, 'GET', `/catalogue/items/${mixer.id}`))).live.variants.length, 2, 'still two live variants while editing');
  await ok(call(owner, 'POST', `/catalogue/items/${mixer.id}/submit`));
  const edited = await ok(call(owner, 'GET', `/catalogue/items/${mixer.id}`));
  assert.deepEqual([edited.version, edited.live.variants.map((v: Json) => v.id), edited.retired.variants.map((v: Json) => v.id)], [2, [blackId], [whiteId]]);
  const other = await ok(call(owner, 'POST', '/catalogue/items', { kind: 'product', categoryId: mixers.id, code: 'other-mixer', name: 'Other mixer' }), 201);
  assert.equal((await call(owner, 'PUT', `/catalogue/items/${other.id}/draft`, { draft: { name: 'Other', variants: [{ id: blackId, code: 'steal', name: 'Steal' }] } })).status, 400, 'cannot take another item’s variant');

  // ── a service: options with durations, skills, a part from the product catalogue, add-ons ──
  const repair = await ok(call(owner, 'POST', '/catalogue/categories', { code: 'appliance-repair', name: 'Appliance repair', kind: 'service', hsnSac: '998719', gstRateBp: 1800 }), 201);
  const acService = await ok(call(owner, 'POST', '/catalogue/items', { kind: 'service', categoryId: repair.id, code: 'split-ac-service', name: 'Split AC service' }), 201);
  const serviceDraft = {
    name: 'Split AC service', description: 'Filter, coil and drain cleaning',
    variants: [{ code: '1-ton', name: '1 ton', durationMinutes: 45 }, { code: '1-5-ton', name: '1.5 ton', durationMinutes: 60 }],
    service: { pricingMethod: 'fixed', inclusions: ['Filter cleaning'], skills: ['ac-technician'], checklist: ['Before photo', 'After photo'], parts: [{ variantId: blackId, quantity: 1 }] },
    addons: [{ code: 'gas-top-up', name: 'Gas top-up', durationMinutes: 30 }],
  };
  await ok(call(owner, 'PUT', `/catalogue/items/${acService.id}/draft`, { draft: serviceDraft }));
  const noSkill = await call(owner, 'POST', `/catalogue/items/${acService.id}/submit`);
  assert.ok(noSkill.body.errors.some((e: Json) => e.field === 'service.skills'), 'an unknown skill blocks publishing');
  await ok(call(owner, 'POST', '/catalogue/skills', { code: 'ac-technician', name: 'AC technician' }), 201);
  assert.equal((await ok(call(owner, 'POST', `/catalogue/items/${acService.id}/submit`))).published, true);

  // ── someone without review rights submits; a reviewer other than them publishes ──
  const person = await ok(call(owner, 'POST', '/identity/people', { name: 'Cat Manager', phone: '9100000002' }), 201);
  assert.match(admin(['grant', '9100000002', 'catalogue_manager']), /break-glass/);
  await ok(call(owner, 'PUT', `/identity/people/${person.id}/login`, { loginId: 'cat.manager', password: 'first passphrase 02' }));
  const firstLogin = await ok(password('cat.manager', 'first passphrase 02'));
  await ok(call(firstLogin.token, 'POST', '/auth/password/change', { currentPassword: 'first passphrase 02', newPassword: 'manager passphrase 02' }));
  const manager = firstLogin.token;
  const kettle = await ok(call(manager, 'POST', '/catalogue/items', { kind: 'product', categoryId: kitchen.id, code: 'kettle-1l', name: 'Electric kettle 1 l' }), 201);
  await ok(call(manager, 'PUT', `/catalogue/items/${kettle.id}/draft`, { draft: {
    name: 'Electric kettle 1 l', attributes: { warranty_years: 1 }, legal: draft.legal,
    variants: [{ code: 'steel', name: 'Steel', mrpPaise: 149900, netQuantity: '1', netUnit: 'piece' }],
  } }));
  const sent = await ok(call(manager, 'POST', `/catalogue/items/${kettle.id}/submit`));
  assert.deepEqual([sent.published, sent.approvalRequired], [false, true]);
  assert.equal((await call(manager, 'PUT', `/catalogue/items/${kettle.id}/draft`, { draft: {} })).body.code, 'in_review', 'locked while in review');
  assert.equal((await ok(call(owner, 'GET', '/catalogue/items?review=true'))).data[0].id, kettle.id);
  await ok(call(owner, 'POST', `/approvals/${sent.approvalId}/approve`, {}));
  assert.deepEqual(await ok(call(owner, 'GET', `/catalogue/items/${kettle.id}`)).then((k) => [k.status, k.version, k.draftState]), ['live', 1, null]);

  // With the second-person setting on, even a reviewer's own submission waits.
  admin(['setting', 'catalogue.publish_second_person', 'true']);
  await ok(call(owner, 'PUT', `/catalogue/items/${mixer.id}/draft`, { draft: { ...edited.live, variants: edited.live.variants } }));
  const own = await ok(call(owner, 'POST', `/catalogue/items/${mixer.id}/submit`));
  assert.equal(own.approvalRequired, true);
  assert.equal((await call(owner, 'POST', `/approvals/${own.approvalId}/approve`, {})).body.code, 'maker_cannot_check');
  await ok(call(owner, 'POST', `/catalogue/items/${mixer.id}/withdraw`));
  assert.equal((await ok(call(owner, 'GET', `/approvals/${own.approvalId}`))).status, 'cancelled');
  await ok(call(owner, 'POST', `/catalogue/items/${mixer.id}/discard-draft`));
  admin(['setting', 'catalogue.publish_second_person', 'false']);

  // ── availability: nothing is offered until switched on; off wins; buyer types narrow; scoped operators ──
  const india = (await ok(call(owner, 'GET', '/geography/nodes?level=country'))).data[0];
  const ka = await ok(call(owner, 'POST', '/geography/nodes', { level: 'state', parentId: india.id, code: 'KA', name: 'Karnataka', gstStateCode: '29' }), 201);
  const blr = await ok(call(owner, 'POST', '/geography/nodes', { level: 'city', parentId: ka.id, code: 'BLR', name: 'Bengaluru' }), 201);
  const mys = await ok(call(owner, 'POST', '/geography/nodes', { level: 'city', parentId: ka.id, code: 'MYS', name: 'Mysuru' }), 201);
  const hsr = await ok(call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: blr.id, code: 'HSR', name: 'HSR Layout', pincodes: ['560102'] }), 201);
  const kor = await ok(call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: blr.id, code: 'KOR', name: 'Koramangala', pincodes: ['560034'] }), 201);
  const explain = (itemId: string, nodeId: string, buyerType?: string) => ok(call(owner, 'GET', `/catalogue/availability/explain?itemId=${itemId}&nodeId=${nodeId}${buyerType ? `&buyerType=${buyerType}` : ''}`));
  let answer = await explain(mixer.id, hsr.id);
  assert.equal(answer.available, false);
  assert.match(answer.reasons.join(' '), /Nothing switches it on/);
  await ok(call(owner, 'PUT', '/catalogue/availability', { subjectType: 'category', subjectId: home.id, nodeId: blr.id, kind: 'on' }));
  answer = await explain(mixer.id, hsr.id);
  assert.deepEqual([answer.available, answer.decisions[0].decidedAt], [true, 'Bengaluru (city)']);
  assert.equal((await explain(mixer.id, mys.id)).available, false, 'only Bengaluru was switched on');
  await ok(call(owner, 'PUT', '/catalogue/availability', { subjectType: 'item', subjectId: mixer.id, nodeId: hsr.id, kind: 'off', note: 'recall check' }));
  answer = await explain(mixer.id, hsr.id);
  assert.equal(answer.available, false);
  assert.match(answer.reasons.join(' '), /The item is switched off at HSR Layout \(area\)/);
  assert.equal((await explain(mixer.id, kor.id)).available, true, 'other areas are unaffected');
  await ok(call(owner, 'PUT', '/catalogue/availability', { subjectType: 'item', subjectId: mixer.id, nodeId: hsr.id, kind: 'inherit' }));
  assert.equal((await explain(mixer.id, hsr.id)).available, true, 'inherit removes the area switch');
  await ok(call(owner, 'PUT', '/catalogue/availability', { subjectType: 'category', subjectId: kitchen.id, nodeId: kor.id, kind: 'on', buyerTypes: ['retail'] }));
  assert.deepEqual((await explain(mixer.id, kor.id)).buyerTypes, ['retail']);
  assert.equal((await explain(mixer.id, kor.id, 'business')).available, false);
  assert.equal((await explain(mixer.id, hsr.id, 'business')).available, true);
  const future = new Date(Date.now() + 86_400_000).toISOString();
  await ok(call(owner, 'PUT', '/catalogue/availability', { subjectType: 'item', subjectId: kettle.id, nodeId: mys.id, kind: 'off', validFrom: future }));
  await ok(call(owner, 'PUT', '/catalogue/availability', { subjectType: 'category', subjectId: home.id, nodeId: mys.id, kind: 'on' }));
  assert.equal((await explain(kettle.id, mys.id)).available, true, 'a switch counts only from its start date');
  const switches = await ok(call(owner, 'GET', `/catalogue/availability?nodeId=${blr.id}`));
  assert.deepEqual(switches.data.map((s: Json) => [s.subjectName, s.kind]), [['Home appliances', 'on']]);
  // A city operator switches only inside their city.
  const lead = await ok(call(owner, 'POST', '/identity/people', { name: 'City Lead', phone: '9100000003' }), 201);
  admin(['grant', '9100000003', 'city_manager', mys.id]);
  await ok(call(owner, 'PUT', `/identity/people/${lead.id}/login`, { loginId: 'city.lead', password: 'first passphrase 03' }));
  const leadLogin = await ok(password('city.lead', 'first passphrase 03'));
  await ok(call(leadLogin.token, 'POST', '/auth/password/change', { currentPassword: 'first passphrase 03', newPassword: 'city passphrase 003' }));
  assert.equal((await call(leadLogin.token, 'PUT', '/catalogue/availability', { subjectType: 'item', subjectId: mixer.id, nodeId: blr.id, kind: 'off' })).status, 403);
  await ok(call(leadLogin.token, 'PUT', '/catalogue/availability', { subjectType: 'item', subjectId: mixer.id, nodeId: mys.id, kind: 'off' }));
  assert.equal((await call(leadLogin.token, 'POST', '/catalogue/categories', { code: 'nope', name: 'Nope', kind: 'product' })).status, 403, 'operators do not edit the catalogue');

  // ── pause and retire take an item off sale; search finds items; everything is audited ──
  await ok(call(owner, 'POST', `/catalogue/items/${kettle.id}/status`, { status: 'paused' }));
  assert.match((await explain(kettle.id, hsr.id)).reasons.join(' '), /The item is paused/);
  assert.equal((await ok(call(owner, 'GET', '/search?q=kettle'))).items[0].id, kettle.id);
  const actions = (await ok(call(owner, 'GET', '/audit?subjectType=catalogue.item&limit=200'))).data.map((e: Json) => e.action);
  for (const action of ['catalogue.item.created', 'catalogue.item.draft_saved', 'catalogue.item.published', 'catalogue.item.withdrawn', 'catalogue.availability.switched', 'catalogue.item.paused']) {
    assert.ok(actions.includes(action), `audit should hold ${action}`);
  }
});
