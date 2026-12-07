/**
 * Phase 1 acceptance test (blueprint exit gate): an admin creates a state, city, areas, departments and users and
 * changes settings with approval, without a developer; permission, scope, maker-checker, login and audit rules hold.
 * Runs the real HTTP API and the admin command line against GETITALL_TEST_DATABASE_URL (skipped without it).
 * Must never: run against a database whose name lacks "test" (resetTestDatabase refuses).
 */
import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { createPool, migrate, resetTestDatabase, uuidv7 } from '@getitall/db';
import { loadEnv } from '@getitall/env';
import { createApp } from './main';
import { memoryOutbox } from './messaging/messaging.service';
import { codeAt, currentStep } from './identity/totp';
import { normalisePhone } from './core/validate';

const databaseUrl = process.env.GETITALL_TEST_DATABASE_URL;
const skip = !databaseUrl && 'GETITALL_TEST_DATABASE_URL not set';
const secretKey = Buffer.alloc(32, 7).toString('base64');
const vars = { GETITALL_ENV: 'test', LOG_LEVEL: 'error', DATABASE_URL: databaseUrl, DATABASE_REQUIRED: 'true', GETITALL_SECRET_KEY: secretKey, MESSAGING_PROVIDER: 'memory' };
const release = { project: 'getitall-platform', version: '9.9.9', revision: 'test' } as const;
const root = join(__dirname, '..', '..', '..');

let app: INestApplication;
let base = '';

type Json = Record<string, any>;
async function call(token: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Json };
}
const ok = async (promise: Promise<{ status: number; body: Json }>, status = 200) => {
  const result = await promise;
  assert.equal(result.status, status, JSON.stringify(result.body));
  return result.body;
};
const admin = (...args: string[]) => execFileSync(process.execPath, [join(__dirname, 'admin.js'), ...args], {
  env: { ...process.env, ...vars, GETITALL_RELEASE_DIR: root }, encoding: 'utf8',
});

const secrets = new Map<string, string>();
/** Logs in with a phone code and, for staff, the authenticator (enrolling on first use). */
async function login(raw: string): Promise<string> {
  const phone = normalisePhone(raw)!;
  await ok(call(null, 'POST', '/auth/otp/request', { phone }), 202);
  const code = memoryOutbox.filter((m) => m.to === phone).at(-1)!.params.code;
  const session = await ok(call(null, 'POST', '/auth/otp/verify', { phone, code }));
  if (session.mfa.required) {
    if (!session.mfa.enrolled) secrets.set(phone, (await ok(call(session.token, 'POST', '/auth/mfa/enrol'))).secret);
    // Each person logs in once in these tests, so the current step's code is never a reuse.
    await ok(call(session.token, 'POST', '/auth/mfa/verify', { code: codeAt(secrets.get(phone)!, currentStep()) }));
  }
  return session.token;
}

before(async () => {
  if (!databaseUrl) return;
  const pool = createPool(databaseUrl, 'test-setup');
  await resetTestDatabase(pool);
  await migrate(pool, join(root, 'db', 'migrations'));
  // Most of these tests log in with mobile codes, which are off by default since 0.21.0 (user ID is the main method).
  await pool.query(`insert into settings.values (id, key, kind, value, note) values ($1, 'identity.login.phone_code_enabled', 'set', 'true', 'tests')`, [uuidv7()]);
  // The authenticator is optional by default since 0.22.0; these tests cover staff who must use it.
  await pool.query(`insert into settings.values (id, key, kind, value, note) values ($1, 'identity.staff_mfa_required', 'set', 'true', 'tests')`, [uuidv7()]);
  await pool.end();
  app = await createApp(loadEnv(vars), release, { consoleDir: null });
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
});
after(async () => { await app?.close(); });

test('Phase 1 gate: owner, places, people, roles, approvals, settings, scopes, audit', { skip, timeout: 180_000 }, async () => {
  // ── first owner from the server command line; nothing works without login ──
  assert.match(admin('bootstrap-owner', 'Owner One', '9000000001'), /Owner Owner One/);
  assert.throws(() => admin('bootstrap-owner', 'Someone Else', '9000000009'), /already exists/);
  assert.equal((await call(null, 'GET', '/geography/nodes')).status, 401);

  // ── staff must pass the second factor before reading data ──
  await ok(call(null, 'POST', '/auth/otp/request', { phone: '9000000001' }), 202);
  const firstCode = memoryOutbox.at(-1)!.params.code;
  const pending = await ok(call(null, 'POST', '/auth/otp/verify', { phone: '+919000000001', code: firstCode }));
  assert.deepEqual(pending.mfa, { required: true, enrolled: false, requiredByPolicy: true });
  const blocked = await call(pending.token, 'GET', '/geography/nodes');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, 'mfa_required');
  assert.equal((await call(null, 'POST', '/auth/otp/verify', { phone: '9000000001', code: firstCode })).status, 401, 'a code works once');
  const owner = await login('+919000000001');

  // ── geography: state, cities, areas with pincodes and a polygon, a centre ──
  const india = (await ok(call(owner, 'GET', '/geography/nodes?level=country'))).data[0];
  const ka = await ok(call(owner, 'POST', '/geography/nodes', { level: 'state', parentId: india.id, code: 'KA', name: 'Karnataka', gstStateCode: '29' }), 201);
  const blr = await ok(call(owner, 'POST', '/geography/nodes', { level: 'city', parentId: ka.id, code: 'BLR', name: 'Bengaluru' }), 201);
  const mys = await ok(call(owner, 'POST', '/geography/nodes', { level: 'city', parentId: ka.id, code: 'MYS', name: 'Mysuru' }), 201);
  const square = { type: 'Polygon', coordinates: [[[77.60, 12.92], [77.64, 12.92], [77.64, 12.95], [77.60, 12.95], [77.60, 12.92]]] };
  const kor = await ok(call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: blr.id, code: 'KORAMANGALA', name: 'Koramangala', pincodes: ['560034'], polygon: square, status: 'pilot' }), 201);
  const hsr = await ok(call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: blr.id, code: 'HSR', name: 'HSR Layout', pincodes: ['560102'] }), 201);
  const hub = await ok(call(owner, 'POST', '/geography/nodes', { level: 'centre', parentId: kor.id, code: 'KOR-HUB', name: 'Koramangala service hub', centreType: 'service_hub' }), 201);
  await ok(call(owner, 'PUT', `/geography/centres/${hub.id}/areas/${kor.id}`, { maxDistanceM: 5000, maxMinutes: 45 }));
  assert.deepEqual((await ok(call(owner, 'GET', `/geography/centres/${hub.id}/areas`))).data.map((l: Json) => [l.areaCode, l.maxDistanceM, l.maxMinutes]), [['KORAMANGALA', 5000, 45]]);
  assert.ok((await ok(call(owner, 'GET', '/identity/permissions'))).data.some((p: Json) => p.key === 'approvals:decide'), 'the console reads the permission catalogue');
  assert.equal((await call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: ka.id, code: 'X', name: 'Wrong level' })).status, 400);
  assert.equal((await call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: blr.id, code: 'DUP', name: 'Dup', pincodes: ['560034'] })).status, 409, 'a pincode resolves to one area');
  assert.equal((await call(owner, 'POST', '/geography/nodes', { level: 'city', parentId: ka.id, code: 'BLR', name: 'Again' })).status, 409);
  assert.equal((await ok(call(owner, 'GET', '/geography/resolve?pincode=560102'))).area.code, 'HSR');
  assert.equal((await ok(call(owner, 'GET', '/geography/resolve?lat=12.93&lng=77.62'))).area.code, 'KORAMANGALA');
  const paused = await ok(call(owner, 'PATCH', `/geography/nodes/${hsr.id}`, { version: 1, status: 'paused' }));
  assert.equal(paused.version, 2);
  assert.equal((await call(owner, 'PATCH', `/geography/nodes/${hsr.id}`, { version: 1, name: 'Stale' })).status, 412);

  // ── departments and a new role: permissions need a second person ──
  const dept = await ok(call(owner, 'POST', '/identity/departments', { code: 'field_quality', name: 'Field quality' }), 201);
  assert.equal(dept.code, 'field_quality');
  assert.equal((await call(owner, 'POST', '/identity/roles', { departmentCode: 'field_quality', code: 'quality_viewer', name: 'Quality viewer', level: 'viewer', permissions: ['geography:manage'] })).status, 400, 'viewer roles are read-only');
  const role = await ok(call(owner, 'POST', '/identity/roles', { departmentCode: 'field_quality', code: 'quality_auditor', name: 'Quality auditor', level: 'viewer', permissions: ['geography:read', 'audit:read'] }), 201);
  assert.equal(role.pendingPermissions.status, 'pending');

  // ── people; role grants go through maker-checker; the maker cannot check ──
  const asha = await ok(call(owner, 'POST', '/identity/people', { name: 'Asha Admin', phone: '9000000002' }), 201);
  const ashaGrant = await ok(call(owner, 'POST', '/identity/assignments', { personId: asha.id, roleCode: 'platform_admin', scopeNodeId: null }), 201);
  const own = await call(owner, 'POST', `/approvals/${ashaGrant.approvalId}/approve`, {});
  assert.equal(own.status, 403);
  assert.equal(own.body.code, 'maker_cannot_check');

  // A second administrator, granted from the server (break-glass, audited), approves.
  await ok(call(owner, 'POST', '/identity/people', { name: 'Ravi Checker', phone: '9000000003' }), 201);
  assert.match(admin('grant', '9000000003', 'platform_admin'), /break-glass/);
  const ravi = await login('9000000003');
  await ok(call(ravi, 'POST', `/approvals/${ashaGrant.approvalId}/approve`, { reason: 'joined platform team' }));
  assert.equal((await call(ravi, 'POST', `/approvals/${ashaGrant.approvalId}/approve`, {})).status, 409, 'decided once');
  await ok(call(ravi, 'POST', `/approvals/${role.pendingPermissions.approvalId}/approve`, {}));
  const roles = (await ok(call(owner, 'GET', '/identity/roles'))).data;
  assert.deepEqual(roles.find((r: Json) => r.code === 'quality_auditor').permissions, ['audit:read', 'geography:read']);
  const ashaToken = await login('9000000002');
  assert.equal((await ok(call(ashaToken, 'GET', '/auth/me'))).assignments[0].roleCode, 'platform_admin');

  // ── a city manager works only inside their city ──
  const meena = await ok(call(owner, 'POST', '/identity/people', { name: 'Meena City', phone: '9000000004' }), 201);
  const meenaGrant = await ok(call(owner, 'POST', '/identity/assignments', { personId: meena.id, roleCode: 'city_manager', scopeNodeId: blr.id }), 201);
  await ok(call(ravi, 'POST', `/approvals/${meenaGrant.approvalId}/approve`, {}));
  const meenaToken = await login('9000000004');
  const seen = (await ok(call(meenaToken, 'GET', '/geography/nodes'))).data.map((n: Json) => n.code).sort();
  assert.deepEqual(seen, ['BLR', 'HSR', 'IN', 'KA', 'KOR-HUB', 'KORAMANGALA'], 'own city, its areas and centres, and the way up; not Mysuru');
  await ok(call(meenaToken, 'POST', '/geography/nodes', { level: 'area', parentId: blr.id, code: 'INDIRANAGAR', name: 'Indiranagar', pincodes: ['560038'] }), 201);
  assert.equal((await call(meenaToken, 'POST', '/geography/nodes', { level: 'area', parentId: mys.id, code: 'VV', name: 'VV Mohalla' })).status, 403);
  assert.equal((await call(meenaToken, 'GET', `/geography/nodes/${mys.id}`)).status, 404);
  assert.equal((await call(meenaToken, 'POST', '/identity/assignments', { personId: meena.id, roleCode: 'platform_admin', scopeNodeId: blr.id })).status, 403);
  assert.equal((await call(meenaToken, 'GET', '/identity/roles')).status, 403);
  const masked = (await ok(call(meenaToken, 'GET', '/identity/people'))).data;
  assert.ok(masked.every((p: Json) => p.phone.includes('******')), 'scoped readers see masked phone numbers');
  const kiran = await ok(call(owner, 'POST', '/identity/people', { name: 'Kiran Area', phone: '9000000005', email: 'kiran@example.com' }), 201);
  const kiranGrant = await ok(call(owner, 'POST', '/identity/assignments', { personId: kiran.id, roleCode: 'area_manager', scopeNodeId: kor.id }), 201);
  await ok(call(ravi, 'POST', `/approvals/${kiranGrant.approvalId}/approve`, {}));
  const kiranSeen = await ok(call(meenaToken, 'GET', `/identity/people/${kiran.id}`));
  assert.deepEqual([kiranSeen.phone, kiranSeen.email], ['+91******005', '***'], 'detail view is masked for scoped readers too');
  assert.equal((await ok(call(meenaToken, 'GET', `/identity/people/${meena.id}`))).phone, '+919000000004', 'own record in full');
  assert.equal((await ok(call(owner, 'GET', `/identity/people/${kiran.id}`))).phone, '+919000000005');
  assert.equal((await call(meenaToken, 'GET', `/identity/people/${asha.id}`)).status, 404, 'people outside the scope stay invisible');

  // Overlapping polygons: the smallest area wins, whatever the length of its coordinates.
  const inner = { type: 'Polygon', coordinates: [[[77.611111, 12.931111], [77.619999, 12.931111], [77.619999, 12.939999], [77.611111, 12.939999], [77.611111, 12.931111]]] };
  await ok(call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: blr.id, code: 'KOR-INNER', name: 'Koramangala inner', polygon: inner }), 201);
  assert.equal((await ok(call(owner, 'GET', '/geography/resolve?lat=12.935&lng=77.615'))).area.code, 'KOR-INNER');
  assert.equal((await ok(call(owner, 'GET', '/geography/resolve?lat=12.945&lng=77.635'))).area.code, 'KORAMANGALA');

  // ── settings: scopes, inheritance, schedule, validation, maker-checker for risky ones ──
  await ok(call(meenaToken, 'POST', '/settings/changes', { key: 'delivery.same_day_cutoff', scopeNodeId: blr.id, value: '13:00' }), 201);
  await ok(call(owner, 'POST', '/settings/changes', { key: 'delivery.same_day_cutoff', scopeNodeId: hsr.id, value: '12:00' }), 201);
  const at = async (node: string, key: string) => (await ok(call(owner, 'GET', `/settings/effective?nodeId=${node}`))).data.find((s: Json) => s.key === key);
  assert.deepEqual([(await at(kor.id, 'delivery.same_day_cutoff')).value, (await at(kor.id, 'delivery.same_day_cutoff')).source], ['13:00', 'inherited']);
  assert.deepEqual([(await at(hsr.id, 'delivery.same_day_cutoff')).value, (await at(hsr.id, 'delivery.same_day_cutoff')).source], ['12:00', 'this scope']);
  assert.equal((await at(mys.id, 'delivery.same_day_cutoff')).value, '14:00', 'default elsewhere');
  assert.equal((await call(meenaToken, 'POST', '/settings/changes', { key: 'delivery.same_day_cutoff', scopeNodeId: mys.id, value: '11:00' })).status, 403);
  assert.equal((await call(owner, 'POST', '/settings/changes', { key: 'delivery.same_day_cutoff', scopeNodeId: null, value: '25:00' })).status, 400);
  assert.equal((await call(owner, 'POST', '/settings/changes', { key: 'identity.otp.ttl_seconds', scopeNodeId: blr.id, value: 120 })).status, 400, 'platform-only setting');
  const future = new Date(Date.now() + 7 * 86400_000).toISOString();
  await ok(call(owner, 'POST', '/settings/changes', { key: 'delivery.quick_enabled', scopeNodeId: kor.id, value: true, validFrom: future }), 201);
  const quick = await at(kor.id, 'delivery.quick_enabled');
  assert.equal(quick.value, false);
  assert.equal(quick.scheduled[0].value, true);
  const risky = await ok(call(owner, 'POST', '/settings/changes', { key: 'cart.unified_multi_seller', scopeNodeId: null, value: false }), 201);
  assert.equal(risky.approvalRequired, true);
  assert.equal((await at(kor.id, 'cart.unified_multi_seller')).value, true, 'not applied before approval');
  await ok(call(ashaToken, 'POST', `/approvals/${risky.approvalId}/approve`, {}));
  assert.equal((await at(kor.id, 'cart.unified_multi_seller')).value, false);
  await ok(call(meenaToken, 'POST', '/settings/changes', { key: 'delivery.same_day_cutoff', scopeNodeId: blr.id, reset: true }), 201);
  assert.equal((await at(kor.id, 'delivery.same_day_cutoff')).value, '14:00', 'reset falls back to the default');
  // A scheduled reset survives a later change made today (timeline rows are never edited).
  await ok(call(owner, 'POST', '/settings/changes', { key: 'delivery.quick_promise_minutes', scopeNodeId: kor.id, value: 20 }), 201);
  await ok(call(owner, 'POST', '/settings/changes', { key: 'delivery.quick_promise_minutes', scopeNodeId: kor.id, reset: true, validFrom: future }), 201);
  await ok(call(owner, 'POST', '/settings/changes', { key: 'delivery.quick_promise_minutes', scopeNodeId: kor.id, value: 25 }), 201);
  const promise = await at(kor.id, 'delivery.quick_promise_minutes');
  assert.deepEqual([promise.value, promise.scheduled.map((x: Json) => x.kind)], [25, ['reset']]);
  const history = await ok(call(owner, 'GET', `/settings/history/delivery.same_day_cutoff?scopeNodeId=${blr.id}`));
  assert.equal(history.data[0].changedBy, 'Meena City');

  // ── audit log: every change recorded, append-only, scoped ──
  const log = (await ok(call(owner, 'GET', '/audit?limit=500'))).data.map((e: Json) => e.action);
  for (const action of ['geography.node.created', 'geography.node.status_changed', 'identity.assignment.granted', 'identity.assignment.granted_break_glass', 'approvals.request.approved', 'settings.value.changed', 'identity.role.permissions_changed', 'identity.mfa.enrolled']) {
    assert.ok(log.includes(action), `audit has ${action}`);
  }
  assert.equal((await call(meenaToken, 'GET', '/audit')).status, 403, 'city managers do not read the audit log');
  const pool = createPool(databaseUrl!, 'test-check');
  await assert.rejects(pool.query(`update audit.entries set action = 'x'`), /append-only/);
  await assert.rejects(pool.query(`delete from audit.entries`), /append-only/);
  const codes = (await pool.query(`select count(*)::int as n from audit.entries where detail::text ~ '\\+91[0-9]{10}|"[6-9][0-9]{9}"'`)).rows[0].n;
  assert.equal(codes, 0, 'no full phone numbers in the audit log');
  await pool.end();

  // ── search, and leaving: disabling a person ends their sessions ──
  const found = await ok(call(owner, 'GET', '/search?q=bengal'));
  assert.equal(found.places[0].code, 'BLR');
  const person = await ok(call(owner, 'GET', `/identity/people/${meena.id}`));
  await ok(call(owner, 'PATCH', `/identity/people/${meena.id}`, { version: person.version, status: 'disabled' }));
  assert.equal((await call(meenaToken, 'GET', '/auth/me')).status, 401);
  await ok(call(null, 'POST', '/auth/otp/request', { phone: '9000000004' }), 202);
  assert.equal(memoryOutbox.filter((m) => m.to === '+919000000004').length, 1, 'no code is sent to a disabled account');
});

test('login codes: wrong guesses lock the code; request limits; no account enumeration', { skip, timeout: 60_000 }, async () => {
  const phone = '+919111111111';
  await ok(call(null, 'POST', '/auth/otp/request', { phone }), 202);
  for (let i = 0; i < 5; i++) assert.equal((await call(null, 'POST', '/auth/otp/verify', { phone, code: '000000' })).status, 401);
  assert.equal((await call(null, 'POST', '/auth/otp/verify', { phone, code: memoryOutbox.at(-1)!.params.code })).status, 429);
  for (let i = 0; i < 4; i++) await ok(call(null, 'POST', '/auth/otp/request', { phone }), 202);
  assert.equal((await call(null, 'POST', '/auth/otp/request', { phone })).status, 429);
  assert.equal((await call(null, 'POST', '/auth/otp/request', { phone: '12345' })).status, 400);
  const customer = await login('9222222222');
  const me = await ok(call(customer, 'GET', '/auth/me'));
  assert.deepEqual([me.staff, me.assignments.length], [false, 0], 'self sign-up creates a customer without staff access');
  assert.equal((await call(customer, 'GET', '/geography/nodes')).body.data.length, 0);
  assert.equal((await call(customer, 'GET', '/audit')).status, 403);
});

test('wrong authenticator codes lock the second factor for every session and log the person out', { skip, timeout: 60_000 }, async () => {
  const phone = '+919333333333';
  const pool = createPool(databaseUrl!, 'test-lock');
  await pool.query(`insert into identity.persons (id, name, phone) values ('01a24e74-0000-7000-8000-00000000abcd', 'Lock Test', $1)`, [phone]);
  await pool.end();
  admin('grant', phone, 'internal_auditor');
  const start = async () => {
    await ok(call(null, 'POST', '/auth/otp/request', { phone }), 202);
    return (await ok(call(null, 'POST', '/auth/otp/verify', { phone, code: memoryOutbox.filter((m) => m.to === phone).at(-1)!.params.code }))).token as string;
  };
  const first = await start();
  const secret = (await ok(call(first, 'POST', '/auth/mfa/enrol'))).secret as string;
  await ok(call(first, 'POST', '/auth/mfa/verify', { code: codeAt(secret, currentStep()) }));
  const second = await start();
  const wrong = codeAt(secret, currentStep() + 5);
  for (let i = 0; i < 4; i++) assert.equal((await call(second, 'POST', '/auth/mfa/verify', { code: wrong })).status, 401);
  assert.equal((await call(second, 'POST', '/auth/mfa/verify', { code: wrong })).status, 429);
  assert.equal((await call(first, 'GET', '/auth/me')).status, 401, 'every session ended');
  const third = await start();
  assert.equal((await call(third, 'POST', '/auth/mfa/verify', { code: codeAt(secret, currentStep() + 1) })).status, 429, 'locked even with a right code');
  assert.match(admin('login-code', phone), /Login code \d{6}/);
});

test('console session cookie: HttpOnly, never readable as a token, and changes need the console header', { skip, timeout: 60_000 }, async () => {
  const phone = '+919444444444';
  await ok(call(null, 'POST', '/auth/otp/request', { phone }), 202);
  const code = memoryOutbox.filter((m) => m.to === phone).at(-1)!.params.code;
  const response = await fetch(`${base}/api/v1/auth/otp/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone, code, session: 'cookie' }) });
  assert.equal(response.status, 200);
  const body = (await response.json()) as Json;
  assert.equal(body.token, undefined, 'the token stays out of reach of page scripts');
  const setCookie = response.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /^getitall_session=[A-Za-z0-9_-]{20,}; Path=\/api\/v1; Max-Age=\d+; HttpOnly; SameSite=Strict$/);
  const cookie = setCookie.split(';')[0];
  const send = (method: string, path: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/v1${path}`, { method, headers: { cookie, 'content-type': 'application/json', ...headers }, body: method === 'GET' ? undefined : '{}' });
  assert.equal((await send('GET', '/auth/me')).status, 200, 'reads work with the cookie');
  const forged = await send('POST', '/auth/logout');
  assert.equal(forged.status, 403, 'a change without the console header is refused (cross-site request forgery)');
  assert.equal(((await forged.json()) as Json).code, 'csrf');
  assert.equal((await send('GET', '/auth/me', { authorization: 'Bearer not-a-valid-token-at-all-xx' })).status, 401, 'a bearer header wins over the cookie');
  const logout = await send('POST', '/auth/logout', { 'x-getitall-client': 'console' });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie') ?? '', /^getitall_session=; Path=\/api\/v1; Max-Age=0; HttpOnly; SameSite=Strict$/);
  assert.equal((await send('GET', '/auth/me')).status, 401, 'the session ended on the server too');
  assert.equal((await call(null, 'POST', '/auth/otp/verify', { phone, code: '123456', session: 'token' })).status, 400);
});

test('user ID login: methods switch, passwords, lockout, admin-set passwords must be replaced', { skip, timeout: 120_000 }, async () => {
  const pool = createPool(databaseUrl!, 'test-password');
  const setting = (key: string, value: unknown) => pool.query(`insert into settings.values (id, key, kind, value, note) values ($1, $2, 'set', $3, 'tests')`, [uuidv7(), key, JSON.stringify(value)]);
  const admin2 = (args: string[], input: string) => execFileSync(process.execPath, [join(__dirname, 'admin.js'), ...args], {
    env: { ...process.env, ...vars, GETITALL_RELEASE_DIR: root }, encoding: 'utf8', input,
  });
  try {
    assert.deepEqual((await ok(call(null, 'GET', '/auth/methods'))), { userId: true, phoneCode: true, email: false });

    // The owner sets their own user ID and password on the server (password on standard input).
    const ownerPhone = '+919000000001';
    assert.throws(() => admin2(['set-login', ownerPhone, 'owner'], 'short'), /Password must be at least 12 characters/);
    assert.match(admin2(['set-login', ownerPhone, 'Owner'], 'a long boss passphrase'), /user ID owner/);
    const wrong = await call(null, 'POST', '/auth/password/login', { loginId: 'owner', password: 'not the passphrase' });
    const unknown = await call(null, 'POST', '/auth/password/login', { loginId: 'nobody-here', password: 'not the passphrase' });
    assert.deepEqual([wrong.status, unknown.status, wrong.body.detail], [401, 401, unknown.body.detail], 'unknown user IDs look the same as wrong passwords');
    const session = await ok(call(null, 'POST', '/auth/password/login', { loginId: ' OWNER ', password: 'a long boss passphrase' }));
    assert.deepEqual([session.mfa.required, session.mfa.enrolled, session.passwordChangeRequired], [true, true, false]);
    assert.equal((await call(session.token, 'GET', '/geography/nodes')).status, 403, 'the authenticator is still required');
    const secret = secrets.get(ownerPhone)!;
    await ok(call(session.token, 'POST', '/auth/mfa/verify', { code: codeAt(secret, currentStep() + 1) }));
    assert.equal((await ok(call(session.token, 'GET', '/auth/me'))).loginId, 'owner');

    // An administrator sets someone's user ID: they must replace the password (after their second factor).
    const person = await ok(call(session.token, 'POST', '/identity/people', { name: 'Password Person', phone: '9555555555' }), 201);
    assert.equal((await call(session.token, 'PUT', `/identity/people/${session.person.id}/login`, { loginId: 'ownertwo', password: 'another long passphrase' })).status, 400, 'not for yourself');
    await ok(call(session.token, 'PUT', `/identity/people/${person.id}/login`, { loginId: 'pw.person', password: 'temporary passphrase 1' }));
    assert.equal((await call(session.token, 'PUT', `/identity/people/${person.id}/login`, { loginId: 'owner', password: 'temporary passphrase 1' })).status, 409, 'user IDs are unique');
    const first = await ok(call(null, 'POST', '/auth/password/login', { loginId: 'pw.person', password: 'temporary passphrase 1' }));
    assert.equal(first.passwordChangeRequired, true);
    assert.equal((await call(first.token, 'GET', '/geography/nodes')).body.code, 'password_change_required');
    assert.equal((await call(first.token, 'POST', '/auth/password/change', { currentPassword: 'temporary passphrase 1', newPassword: 'short' })).status, 400);
    assert.equal((await call(first.token, 'POST', '/auth/password/change', { currentPassword: 'wrong one entirely', newPassword: 'my own passphrase 22' })).status, 401);
    await ok(call(first.token, 'POST', '/auth/password/change', { currentPassword: 'temporary passphrase 1', newPassword: 'my own passphrase 22' }));
    assert.equal((await call(first.token, 'GET', '/geography/nodes')).status, 200, 'free to work after choosing a password');

    // Any reset of credentials, from the server too, ends the person's existing sessions.
    assert.match(admin2(['set-login', '9555555555', 'pw.person'], 'my own passphrase 22'), /user ID pw.person/);
    assert.equal((await call(first.token, 'GET', '/auth/me')).status, 401, 'a session must not outlive a password reset');

    // Recovering someone who holds a role (password or authenticator) needs a second person.
    const raviId = (await pool.query(`select id from identity.persons where phone = '+919000000003'`)).rows[0].id;
    const passwordReset = await ok(call(session.token, 'PUT', `/identity/people/${raviId}/login`, { loginId: 'ravi', password: 'temporary passphrase 3' }));
    const factorReset = await ok(call(session.token, 'POST', `/identity/people/${raviId}/mfa-reset`));
    assert.deepEqual([passwordReset.approvalRequired, factorReset.approvalRequired], [true, true]);
    assert.equal((await call(null, 'POST', '/auth/password/login', { loginId: 'ravi', password: 'temporary passphrase 3' })).status, 401, 'nothing changes before approval');
    assert.equal((await pool.query(`select count(*)::int as n from identity.totp_factors where person_id = $1`, [raviId])).rows[0].n, 1);
    assert.equal((await call(session.token, 'POST', `/approvals/${passwordReset.approvalId}/approve`, {})).body.code, 'maker_cannot_check');
    await ok(call(null, 'POST', '/auth/otp/request', { phone: '+919000000002' }), 202);
    const asha = await ok(call(null, 'POST', '/auth/otp/verify', { phone: '+919000000002', code: memoryOutbox.filter((m) => m.to === '+919000000002').at(-1)!.params.code }));
    await ok(call(asha.token, 'POST', '/auth/mfa/verify', { code: codeAt(secrets.get('+919000000002')!, currentStep() + 1) }));
    await ok(call(asha.token, 'POST', `/approvals/${passwordReset.approvalId}/approve`, {}));
    await ok(call(asha.token, 'POST', `/approvals/${factorReset.approvalId}/approve`, {}));
    const recovered = await ok(call(null, 'POST', '/auth/password/login', { loginId: 'ravi', password: 'temporary passphrase 3' }));
    assert.deepEqual([recovered.passwordChangeRequired, recovered.mfa.enrolled], [true, false]);
    // The owner can switch that off (a risky setting): then one administrator resets at once.
    await setting('identity.recovery.second_person_required', false);
    const direct = await ok(call(session.token, 'PUT', `/identity/people/${raviId}/login`, { loginId: 'ravi', password: 'temporary passphrase 4' }));
    assert.deepEqual([direct.approvalRequired, direct.loginId], [undefined, 'ravi']);
    assert.equal((await call(recovered.token, 'GET', '/auth/me')).status, 401, 'the reset ended the session');
    await setting('identity.recovery.second_person_required', true);

    // Wrong passwords lock the user ID for the lock time, even for the right password.
    await setting('identity.password.max_failures', 3);
    for (let i = 0; i < 2; i++) assert.equal((await call(null, 'POST', '/auth/password/login', { loginId: 'pw.person', password: 'nope nope nope' })).status, 401);
    assert.equal((await call(null, 'POST', '/auth/password/login', { loginId: 'pw.person', password: 'nope nope nope' })).status, 429);
    assert.equal((await call(null, 'POST', '/auth/password/login', { loginId: 'pw.person', password: 'my own passphrase 22' })).status, 429);
    await pool.query(`update identity.password_credentials set locked_until = null where login_id = 'pw.person'`);
    await ok(call(null, 'POST', '/auth/password/login', { loginId: 'pw.person', password: 'my own passphrase 22' }));

    // Methods are settings: mobile codes off refuses them; switching every method off keeps user ID on.
    await setting('identity.login.phone_code_enabled', false);
    assert.equal((await call(null, 'POST', '/auth/otp/request', { phone: '9555555555' })).body.code, 'login_method_disabled');
    assert.throws(() => admin('login-code', '9555555555'), /mobile code is switched off/);
    await setting('identity.login.user_id_enabled', false);
    assert.deepEqual(await ok(call(null, 'GET', '/auth/methods')), { userId: true, phoneCode: false, email: false }, 'never locked out');
    await setting('identity.login.phone_code_enabled', true);
    assert.equal((await call(null, 'POST', '/auth/password/login', { loginId: 'pw.person', password: 'my own passphrase 22' })).body.code, 'login_method_disabled');
    await setting('identity.login.user_id_enabled', true);
  } finally {
    await pool.end();
  }
});
