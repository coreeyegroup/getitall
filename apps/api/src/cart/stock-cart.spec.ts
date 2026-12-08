/**
 * Phase 3 stock, shop and cart (build 0.26.0): stock locations serve their place and every place below it; receipts,
 * corrections and large write-offs (second person) go through the append-only ledger; the shop shows only what
 * sells at the place with its retail price and stock; the cart prices every line through the resolver, checks
 * stock with the seller, groups lines by seller and lists every problem; partner staff keep their own stock only.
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
import { createApp } from '../main';

const databaseUrl = process.env.GETITALL_TEST_DATABASE_URL;
const skip = !databaseUrl && 'GETITALL_TEST_DATABASE_URL not set';
const vars = {
  GETITALL_ENV: 'test', LOG_LEVEL: 'error', DATABASE_URL: databaseUrl, DATABASE_REQUIRED: 'true',
  GETITALL_SECRET_KEY: Buffer.alloc(32, 8).toString('base64'), MESSAGING_PROVIDER: 'memory',
};
const root = join(__dirname, '..', '..', '..', '..');

let app: INestApplication;
let pool: Pool;
let base = '';

type Json = Record<string, any>;
async function call(token: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${base}/api/v1${path}`, {
    method, headers: { 'content-type': 'application/json', 'user-agent': 'stock-cart-spec', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Json };
}
const ok = async (promise: Promise<{ status: number; body: Json }>, status = 200) => {
  const result = await promise;
  assert.equal(result.status, status, JSON.stringify(result.body).slice(0, 2000));
  return result.body;
};
const admin = (args: string[], input?: string) => execFileSync(process.execPath, [join(__dirname, '..', 'admin.js'), ...args], {
  env: { ...process.env, ...vars, GETITALL_RELEASE_DIR: root }, encoding: 'utf8', input,
});
const password = (loginId: string, secret: string) => call(null, 'POST', '/auth/password/login', { loginId, password: secret });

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

test('Phase 3 stock, shop and cart', { skip, timeout: 300_000 }, async () => {
  admin(['bootstrap-owner', 'Owner One', '9500000001']);
  admin(['set-login', '9500000001', 'owner.one'], 'owner passphrase 01');
  const owner = (await ok(password('owner.one', 'owner passphrase 01'))).token;
  const newPerson = async (name: string, phone: string, loginId: string) => {
    const person = await ok(call(owner, 'POST', '/identity/people', { name, phone }), 201);
    await ok(call(owner, 'PUT', `/identity/people/${person.id}/login`, { loginId, password: `first passphrase ${phone}` }));
    const first = (await ok(password(loginId, `first passphrase ${phone}`))).token;
    await ok(call(first, 'POST', '/auth/password/change', { currentPassword: `first passphrase ${phone}`, newPassword: `second passphrase ${phone}` }));
    return { id: person.id as string, token: (await ok(password(loginId, `second passphrase ${phone}`))).token as string };
  };
  await newPerson('Second Admin', '9500000002', 'second.admin');
  admin(['grant', '9500000002', 'platform_admin']);
  const checker = (await ok(password('second.admin', 'second passphrase 9500000002'))).token;
  const setting = async (key: string, scopeNodeId: string | null, value: unknown) => {
    const result = await ok(call(owner, 'POST', '/settings/changes', { key, scopeNodeId, value }), 201);
    if (result.approvalId) await ok(call(checker, 'POST', `/approvals/${result.approvalId}/approve`, {}));
  };

  const india = (await ok(call(owner, 'GET', '/geography/nodes?level=country'))).data[0];
  const ka = await ok(call(owner, 'POST', '/geography/nodes', { level: 'state', parentId: india.id, code: 'KA', name: 'Karnataka', gstStateCode: '29' }), 201);
  const blr = await ok(call(owner, 'POST', '/geography/nodes', { level: 'city', parentId: ka.id, code: 'BLR', name: 'Bengaluru' }), 201);
  const mys = await ok(call(owner, 'POST', '/geography/nodes', { level: 'city', parentId: ka.id, code: 'MYS', name: 'Mysuru' }), 201);
  const hsr = await ok(call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: blr.id, code: 'HSR', name: 'HSR Layout', pincodes: ['560102'] }), 201);
  const vvm = await ok(call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: mys.id, code: 'VVM', name: 'VV Mohalla', pincodes: ['570002'] }), 201);

  const cleaning = await ok(call(owner, 'POST', '/catalogue/categories', { code: 'cleaning', name: 'Cleaning supplies', kind: 'product', hsnSac: '3402', gstRateBp: 1800, returnDays: 7 }), 201);
  const item = await ok(call(owner, 'POST', '/catalogue/items', { kind: 'product', categoryId: cleaning.id, code: 'floor-cleaner-5l', name: 'Floor cleaner 5 l' }), 201);
  const saved = await ok(call(owner, 'PUT', `/catalogue/items/${item.id}/draft`, { draft: { name: 'Floor cleaner 5 l', description: 'Cleans floors.', variants: [
    { code: 'citrus', name: 'Citrus', mrpPaise: 100000, packs: [{ code: 'single', name: 'Single', units: 1 }, { code: 'twin', name: 'Twin pack', units: 2 }] },
  ] } }));
  await ok(call(owner, 'POST', `/catalogue/items/${item.id}/submit`));
  const citrus = saved.draft.variants[0];
  const twin = citrus.packs.find((p: Json) => p.code === 'twin');
  await ok(call(owner, 'PUT', '/catalogue/availability', { subjectType: 'category', subjectId: cleaning.id, nodeId: null, kind: 'on' }));
  const retail = await ok(call(owner, 'POST', '/pricing/lists', { code: 'retail', name: 'Retail', targetType: 'everyone', includesGst: true }), 201);
  await ok(call(owner, 'PUT', `/pricing/lists/${retail.id}/lines`, { variantId: citrus.id, pricePaise: 90000 }));
  await ok(call(owner, 'PUT', `/pricing/lists/${retail.id}/lines`, { variantId: citrus.id, packId: twin.id, pricePaise: 170000 }));
  await ok(call(owner, 'PATCH', `/pricing/lists/${retail.id}`, { version: retail.version, status: 'active' }));

  // ── stock: a Bengaluru warehouse serves every Bengaluru area, not Mysuru ──
  const warehouse = await ok(call(owner, 'POST', '/inventory/locations', { code: 'blr-wh-1', name: 'Bengaluru warehouse', kind: 'warehouse', nodeId: blr.id, pincode: '560068' }), 201);
  await ok(call(owner, 'POST', `/inventory/locations/${warehouse.id}/receive`, { variantId: citrus.id, units: 100, reason: 'Opening stock' }), 201);
  const writeOff = await ok(call(owner, 'POST', `/inventory/locations/${warehouse.id}/adjust`, { variantId: citrus.id, delta: -60, kind: 'write_off', reason: 'Damaged in rain' }), 201);
  assert.equal(writeOff.approvalRequired, true, 'more than 50 units needs a second person');
  assert.equal((await call(owner, 'POST', `/approvals/${writeOff.approvalId}/approve`, {})).body.code, 'maker_cannot_check');
  await ok(call(checker, 'POST', `/approvals/${writeOff.approvalId}/approve`, {}));
  const small = await ok(call(owner, 'POST', `/inventory/locations/${warehouse.id}/adjust`, { variantId: citrus.id, delta: -30, reason: 'Count correction' }), 201);
  assert.deepEqual([small.onHand, small.available], [10, 10]);
  assert.equal((await call(owner, 'POST', `/inventory/locations/${warehouse.id}/adjust`, { variantId: citrus.id, delta: -11, reason: 'Too many' })).body.code, 'insufficient_stock');
  const ledger = await ok(call(owner, 'GET', `/inventory/locations/${warehouse.id}/movements`));
  assert.deepEqual(ledger.data.map((m: Json) => [m.kind, m.onHandDelta, m.onHandAfter]), [['adjust', -30, 10], ['write_off', -60, 40], ['receive', 100, 100]]);
  await assert.rejects(pool.query(`update inventory.movements set on_hand_delta = 0`), /append-only/);
  const location = await ok(call(owner, 'GET', `/inventory/locations/${warehouse.id}`));
  assert.deepEqual(location.levels.map((l: Json) => [l.variantName, l.onHand, l.reserved]), [['Citrus', 10, 0]]);
  assert.equal((await call(owner, 'PATCH', `/inventory/locations/${warehouse.id}`, { version: location.version, status: 'closed' })).status, 409, 'stock still recorded');

  // ── the shop is public: Area A finds it with its price and stock ──
  const found = await ok(call(null, 'GET', `/shop/search?q=floor%20citrus&pincode=560102`));
  assert.equal(found.data.length, 0, 'every word must match the name, code, brand or category');
  const search = await ok(call(null, 'GET', `/shop/search?q=floor&pincode=560102`));
  assert.deepEqual(search.data.map((r: Json) => [r.name, r.pricePaise, r.sellerName, r.inStock]), [['Floor cleaner 5 l', 90000, 'GETITALL', true]]);
  assert.equal(search.place.id, hsr.id);
  assert.equal((await call(null, 'GET', `/shop/search?q=floor&pincode=110001`)).body.code, 'not_served');
  const page = await ok(call(null, 'GET', `/shop/items/${item.id}?nodeId=${hsr.id}`));
  assert.deepEqual(page.offers.map((o: Json) => [o.packName ?? 'single', o.unitGrossPaise, o.inStock, o.stockUnits]), [['single', 90000, true, 10], ['Twin pack', 170000, true, 10]], 'a pack without its own price line is left out');
  assert.equal(page.returnDays, 7);
  await ok(call(owner, 'PUT', '/catalogue/availability', { subjectType: 'item', subjectId: item.id, nodeId: mys.id, kind: 'off' }));
  assert.equal((await ok(call(null, 'GET', `/shop/search?q=floor&nodeId=${vvm.id}`))).data.length, 0, 'switched off in Mysuru');
  await ok(call(owner, 'PUT', '/catalogue/availability', { subjectType: 'item', subjectId: item.id, nodeId: mys.id, kind: 'on' }));

  // ── a customer's cart ──
  const asha = await newPerson('Asha Customer', '9500000101', 'asha.customer');
  assert.equal((await call(asha.token, 'GET', '/inventory/locations')).status, 403, 'customers do not see stock locations');
  let cart = await ok(call(asha.token, 'GET', '/cart'));
  assert.deepEqual([cart.id, cart.ready, cart.problems], [null, false, ['Choose where to deliver (area or pincode).', 'The cart is empty.']]);
  cart = await ok(call(asha.token, 'PUT', '/cart/lines', { variantId: citrus.id, quantity: 3 }));
  cart = await ok(call(asha.token, 'PUT', '/cart/lines', { variantId: citrus.id, packId: twin.id, quantity: 2 }));
  cart = await ok(call(asha.token, 'PUT', '/cart/place', { pincode: '560102' }));
  assert.equal(cart.nodeId, hsr.id);
  assert.deepEqual(cart.lines.map((l: Json) => [l.packName, l.quantity, l.units, l.totalGrossPaise, l.sellerName]), [[null, 3, 3, 270000, 'GETITALL'], ['Twin pack', 2, 4, 340000, 'GETITALL']]);
  assert.deepEqual([cart.sellers.length, cart.totalGrossPaise, cart.ready], [1, 610000, true]);
  assert.equal(cart.gstPaise, cart.totalGrossPaise - cart.totalNetPaise);
  cart = await ok(call(asha.token, 'PUT', '/cart/lines', { variantId: citrus.id, quantity: 8, add: true }));
  assert.equal(cart.lines[0].quantity, 11);
  assert.equal(cart.ready, false);
  assert.match(cart.problems.join(' '), /Only 10 units are in stock with this seller here/);
  cart = await ok(call(asha.token, 'PUT', '/cart/lines', { variantId: citrus.id, quantity: 0 }));
  assert.deepEqual([cart.lines.length, cart.ready], [1, true]);
  assert.equal((await call(asha.token, 'GET', `/cart?organisationId=${warehouse.id}`)).status, 403, 'not a buyer for that account');

  // Mysuru has no stock record: it sells while inventory.untracked_sells is on, and stops when switched off there.
  cart = await ok(call(asha.token, 'PUT', '/cart/place', { nodeId: vvm.id }));
  assert.deepEqual([cart.lines[0].stock.tracked, cart.ready], [false, true]);
  await setting('inventory.untracked_sells', mys.id, false);
  cart = await ok(call(asha.token, 'GET', '/cart'));
  assert.equal(cart.ready, false);
  assert.match(cart.problems.join(' '), /no stock of it here/);

  // ── partner staff keep their own stock only ──
  const partner = await ok(call(owner, 'POST', '/partners', { legalName: 'Mysore Traders', constitution: 'proprietor', types: ['distributor'], homeNodeId: mys.id }), 201);
  const other = await ok(call(owner, 'POST', '/partners', { legalName: 'Other Traders', constitution: 'proprietor', types: ['distributor'], homeNodeId: mys.id }), 201);
  const ravi = await newPerson('Ravi Seller', '9500000201', 'ravi.seller');
  await ok(call(owner, 'POST', `/partners/${partner.id}/staff`, { personId: ravi.id, role: 'owner' }), 201);
  const store = await ok(call(ravi.token, 'POST', '/inventory/locations', { code: 'mys-traders', name: 'Mysore Traders godown', kind: 'partner_store', partnerId: partner.id, nodeId: mys.id }), 201);
  await ok(call(ravi.token, 'POST', `/inventory/locations/${store.id}/receive`, { variantId: citrus.id, units: 5 }), 201);
  assert.equal((await call(ravi.token, 'POST', '/inventory/locations', { code: 'other-store', name: 'Other godown', kind: 'partner_store', partnerId: other.id, nodeId: mys.id })).status, 403);
  assert.equal((await call(ravi.token, 'POST', `/inventory/locations/${warehouse.id}/receive`, { variantId: citrus.id, units: 5 })).status, 403);
  assert.deepEqual((await ok(call(ravi.token, 'GET', '/inventory/locations'))).data.map((l: Json) => l.code), ['mys-traders']);
});
