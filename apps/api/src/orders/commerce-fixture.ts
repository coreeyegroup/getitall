/**
 * Test fixture for the Phase 3 commerce tests: a running API on a fresh test database with places, a catalogue, GETITALL
 * stock and prices, an active distributor with its own price list, offer and stock, and a customer.
 *
 * Why it exists: checkout, fulfilment, returns and the Phase 3 exit test all need the same realistic starting point;
 *   building it once keeps those tests short and identical in what they assume.
 * Purpose: `startCommerce()` resets and migrates GETITALL_TEST_DATABASE_URL, starts the API, and builds the world
 *   through the real HTTP API and admin command line (never by writing tables directly); returns tokens, ids and
 *   `call`/`ok` helpers.
 * Must never: be imported by application code, run against a database whose name lacks "test" (resetTestDatabase
 *   refuses), or use real people's numbers.
 * Dependencies: @getitall/db, @getitall/env, ../main. Consumers: orders/*.spec.ts, phase3.spec.ts.
 */
import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type { Pool } from 'pg';
import { createPool, migrate, resetTestDatabase } from '@getitall/db';
import { loadEnv } from '@getitall/env';
import { createApp } from '../main';
import { withGstinCheckDigit } from '../pricing/rules';

export type Json = Record<string, any>;
export interface Commerce {
  app: INestApplication; pool: Pool; base: string; vars: Record<string, string | undefined>;
  call: (token: string | null, method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: Json }>;
  ok: (promise: Promise<{ status: number; body: Json }>, status?: number) => Promise<Json>;
  admin: (args: string[], input?: string) => string;
  setting: (key: string, scopeNodeId: string | null, value: unknown) => Promise<void>;
  newPerson: (name: string, phone: string, loginId: string) => Promise<{ id: string; token: string }>;
  approve: (result: Json) => Promise<void>;
  owner: string; checker: string;
  places: { ka: Json; blr: Json; mys: Json; hsr: Json; vvm: Json };
  cleaning: Json; cleaner: Json; citrus: Json; dishwash: Json; dishwashVariant: Json;
  warehouse: Json; distributor: Json; distributorStore: Json; ravi: { id: string; token: string }; asha: { id: string; token: string };
  close: () => Promise<void>;
}


export async function startCommerce(databaseUrl: string, seed: number, extraEnv: Record<string, string> = {}): Promise<Commerce> {
  const vars: Record<string, string | undefined> = {
    GETITALL_ENV: 'test', LOG_LEVEL: 'error', DATABASE_URL: databaseUrl, DATABASE_REQUIRED: 'true',
    GETITALL_SECRET_KEY: Buffer.alloc(32, seed).toString('base64'), MESSAGING_PROVIDER: 'memory', ...extraEnv,
  };
  const root = join(__dirname, '..', '..', '..', '..');
  const pool = createPool(databaseUrl, 'test-setup');
  await resetTestDatabase(pool);
  await migrate(pool, join(root, 'db', 'migrations'));
  const app = await createApp(loadEnv(vars as NodeJS.ProcessEnv), { project: 'getitall-platform', version: '9.9.9', revision: 'test' }, { consoleDir: null });
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;

  const call = async (token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}/api/v1${path}`, {
      method, headers: { 'content-type': 'application/json', 'user-agent': 'commerce-spec', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json().catch(() => ({}))) as Json };
  };
  const ok = async (promise: Promise<{ status: number; body: Json }>, status = 200) => {
    const result = await promise;
    assert.equal(result.status, status, JSON.stringify(result.body).slice(0, 2000));
    return result.body;
  };
  const admin = (args: string[], input?: string) => execFileSync(process.execPath, [join(__dirname, '..', 'admin.js'), ...args], {
    env: { ...process.env, ...vars, GETITALL_RELEASE_DIR: root }, encoding: 'utf8', input,
  });
  const password = (loginId: string, secret: string) => call(null, 'POST', '/auth/password/login', { loginId, password: secret });
  const p = (n: number) => `9${String(seed).padStart(2, '0')}${String(n).padStart(7, '0')}`;

  admin(['bootstrap-owner', 'Owner One', p(1)]);
  admin(['set-login', p(1), 'owner.one'], 'owner passphrase 01');
  const owner = (await ok(password('owner.one', 'owner passphrase 01'))).token as string;
  const newPerson = async (name: string, phone: string, loginId: string) => {
    const person = await ok(call(owner, 'POST', '/identity/people', { name, phone }), 201);
    await ok(call(owner, 'PUT', `/identity/people/${person.id}/login`, { loginId, password: `first passphrase ${phone}` }));
    const first = (await ok(password(loginId, `first passphrase ${phone}`))).token;
    await ok(call(first, 'POST', '/auth/password/change', { currentPassword: `first passphrase ${phone}`, newPassword: `second passphrase ${phone}` }));
    return { id: person.id as string, token: (await ok(password(loginId, `second passphrase ${phone}`))).token as string };
  };
  await newPerson('Second Admin', p(2), 'second.admin');
  admin(['grant', p(2), 'platform_admin']);
  const checker = (await ok(password('second.admin', `second passphrase ${p(2)}`))).token as string;
  const approve = async (result: Json) => { if (result.approvalId) await ok(call(checker, 'POST', `/approvals/${result.approvalId}/approve`, {})); };
  const setting = async (key: string, scopeNodeId: string | null, value: unknown) => approve(await ok(call(owner, 'POST', '/settings/changes', { key, scopeNodeId, value }), 201));

  const india = (await ok(call(owner, 'GET', '/geography/nodes?level=country'))).data[0];
  const ka = await ok(call(owner, 'POST', '/geography/nodes', { level: 'state', parentId: india.id, code: 'KA', name: 'Karnataka', gstStateCode: '29' }), 201);
  const blr = await ok(call(owner, 'POST', '/geography/nodes', { level: 'city', parentId: ka.id, code: 'BLR', name: 'Bengaluru' }), 201);
  const mys = await ok(call(owner, 'POST', '/geography/nodes', { level: 'city', parentId: ka.id, code: 'MYS', name: 'Mysuru' }), 201);
  const hsr = await ok(call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: blr.id, code: 'HSR', name: 'HSR Layout', pincodes: ['560102'] }), 201);
  const vvm = await ok(call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: mys.id, code: 'VVM', name: 'VV Mohalla', pincodes: ['570002'] }), 201);

  // Catalogue: two cleaning products; GETITALL sells the floor cleaner, the distributor sells the dish wash.
  const cleaning = await ok(call(owner, 'POST', '/catalogue/categories', { code: 'cleaning', name: 'Cleaning supplies', kind: 'product', hsnSac: '3402', gstRateBp: 1800, returnDays: 7 }), 201);
  const cleaner = await ok(call(owner, 'POST', '/catalogue/items', { kind: 'product', categoryId: cleaning.id, code: 'floor-cleaner-5l', name: 'Floor cleaner 5 l' }), 201);
  const cleanerDraft = await ok(call(owner, 'PUT', `/catalogue/items/${cleaner.id}/draft`, { draft: { name: 'Floor cleaner 5 l', variants: [{ code: 'citrus', name: 'Citrus', mrpPaise: 100000 }] } }));
  await ok(call(owner, 'POST', `/catalogue/items/${cleaner.id}/submit`));
  const dishwash = await ok(call(owner, 'POST', '/catalogue/items', { kind: 'product', categoryId: cleaning.id, code: 'dish-wash-1l', name: 'Dish wash 1 l' }), 201);
  const dishDraft = await ok(call(owner, 'PUT', `/catalogue/items/${dishwash.id}/draft`, { draft: { name: 'Dish wash 1 l', variants: [{ code: 'lemon', name: 'Lemon', mrpPaise: 25000 }] } }));
  await ok(call(owner, 'POST', `/catalogue/items/${dishwash.id}/submit`));
  await ok(call(owner, 'PUT', '/catalogue/availability', { subjectType: 'category', subjectId: cleaning.id, nodeId: null, kind: 'on' }));
  const citrus = cleanerDraft.draft.variants[0];
  const dishwashVariant = dishDraft.draft.variants[0];

  const retail = await ok(call(owner, 'POST', '/pricing/lists', { code: 'retail', name: 'Retail', targetType: 'everyone', includesGst: true }), 201);
  await ok(call(owner, 'PUT', `/pricing/lists/${retail.id}/lines`, { variantId: citrus.id, pricePaise: 90000 }));
  await ok(call(owner, 'PATCH', `/pricing/lists/${retail.id}`, { version: retail.version, status: 'active' }));
  const warehouse = await ok(call(owner, 'POST', '/inventory/locations', { code: 'blr-wh-1', name: 'Bengaluru warehouse', kind: 'warehouse', nodeId: blr.id, pincode: '560068', address: 'Plot 4, Bommanahalli, Bengaluru' }), 201);
  await ok(call(owner, 'POST', `/inventory/locations/${warehouse.id}/receive`, { variantId: citrus.id, units: 10, reason: 'Opening stock' }), 201);

  // An active distributor covering Bengaluru, verified part by part, with its own list, offer and stock.
  const agreement = await ok(call(owner, 'POST', '/partners/agreements', { partnerType: 'distributor', title: 'Distributor agreement', body: 'Terms of selling on GETITALL.', commissionBp: 800 }), 201);
  await ok(call(owner, 'POST', `/partners/agreements/${agreement.id}/publish`));
  const distributor = await ok(call(owner, 'POST', '/partners', { legalName: 'Annapoorna Distributors LLP', tradeName: 'Annapoorna', constitution: 'llp', types: ['distributor'], homeNodeId: blr.id }), 201);
  const pan = 'AAAFA1234B';
  const taxIds = [
    await ok(call(owner, 'POST', `/partners/${distributor.id}/tax-ids`, { kind: 'pan', value: pan }), 201),
    await ok(call(owner, 'POST', `/partners/${distributor.id}/tax-ids`, { kind: 'gstin', value: withGstinCheckDigit(`29${pan}1Z`) }), 201),
  ];
  const bank = await ok(call(owner, 'POST', `/partners/${distributor.id}/bank-accounts`, { holderName: 'Annapoorna Distributors LLP', ifsc: 'HDFC0001234', accountNumber: '50100012345678' }), 201);
  await ok(call(owner, 'POST', `/partners/${distributor.id}/coverage`, { nodeId: blr.id }), 201);
  const category = await ok(call(owner, 'POST', `/partners/${distributor.id}/categories`, { categoryId: cleaning.id }), 201);
  await ok(call(checker, 'POST', `/partners/parts/business/${distributor.id}/decide`, { decision: 'verified', reason: 'Deed seen' }));
  for (const t of taxIds) await ok(call(checker, 'POST', `/partners/parts/tax_id/${t.id}/decide`, { decision: 'verified', reason: 'Matched' }));
  await ok(call(checker, 'POST', `/partners/parts/bank_account/${bank.id}/decide`, { decision: 'verified', reason: 'Cheque seen' }));
  await ok(call(checker, 'POST', `/partners/parts/category/${category.id}/decide`, { decision: 'verified', reason: 'Fine' }));
  await ok(call(owner, 'POST', `/partners/${distributor.id}/agreements/${agreement.id}/accept`));
  await approve(await ok(call(owner, 'POST', `/partners/${distributor.id}/activate`, { note: 'Verified' })));
  const ravi = await newPerson('Ravi Seller', p(201), 'ravi.seller');
  await ok(call(owner, 'POST', `/partners/${distributor.id}/staff`, { personId: ravi.id, role: 'owner' }), 201);
  const distList = await ok(call(owner, 'POST', '/pricing/lists', { code: 'annapoorna', name: 'Annapoorna', targetType: 'everyone', includesGst: true, sellerId: distributor.id }), 201);
  await ok(call(owner, 'PUT', `/pricing/lists/${distList.id}/lines`, { variantId: dishwashVariant.id, pricePaise: 20000 }));
  await ok(call(owner, 'PATCH', `/pricing/lists/${distList.id}`, { version: distList.version, status: 'active' }));
  await ok(call(owner, 'POST', `/partners/${distributor.id}/offers`, { itemId: dishwash.id, priceListId: distList.id }), 201);
  const distributorStore = await ok(call(ravi.token, 'POST', '/inventory/locations', { code: 'annapoorna-godown', name: 'Annapoorna godown', kind: 'partner_store', partnerId: distributor.id, nodeId: blr.id, pincode: '560034', address: '18 Koramangala, Bengaluru' }), 201);
  await ok(call(ravi.token, 'POST', `/inventory/locations/${distributorStore.id}/receive`, { variantId: dishwashVariant.id, units: 20 }), 201);

  await setting('feature.customer_ordering', blr.id, true);
  const asha = await newPerson('Asha Customer', p(101), 'asha.customer');
  return {
    app, pool, base, vars, call, ok, admin, setting, newPerson, approve, owner, checker, places: { ka, blr, mys, hsr, vvm }, cleaning, cleaner, citrus, dishwash, dishwashVariant,
    warehouse, distributor, distributorStore, ravi, asha,
    close: async () => { await app.close(); await pool.end(); },
  };
}
