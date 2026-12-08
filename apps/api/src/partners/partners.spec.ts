/**
 * Phase 2 partners acceptance test (build 0.24.0): a supplier, a distributor, a service company and a professional
 * onboarded, verified part by part by someone other than who entered each part, and activated by a second person;
 * agreements accepted; payouts held after a bank change; offers that may sell only with verified, in-date licences,
 * brand authorisation and coverage; the offer shown first by setting; the fourth availability switch; and the
 * partner workspace seeing only its own file.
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
import { withGstinCheckDigit } from '../pricing/rules';

const databaseUrl = process.env.GETITALL_TEST_DATABASE_URL;
const skip = !databaseUrl && 'GETITALL_TEST_DATABASE_URL not set';
const vars = {
  GETITALL_ENV: 'test', LOG_LEVEL: 'error', DATABASE_URL: databaseUrl, DATABASE_REQUIRED: 'true',
  GETITALL_SECRET_KEY: Buffer.alloc(32, 5).toString('base64'), MESSAGING_PROVIDER: 'memory',
};
const root = join(__dirname, '..', '..', '..', '..');

let app: INestApplication;
let pool: Pool;
let base = '';

type Json = Record<string, any>;
async function call(token: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${base}/api/v1${path}`, {
    method, headers: { 'content-type': 'application/json', 'user-agent': 'partners-spec', ...(token ? { authorization: `Bearer ${token}` } : {}) },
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

test('Phase 2 partners: verification by part, activation, agreements, offers, ranking, availability, workspace', { skip, timeout: 240_000 }, async () => {
  admin(['bootstrap-owner', 'Owner One', '9300000001']);
  admin(['set-login', '9300000001', 'owner.one'], 'owner passphrase 01');
  const owner = (await ok(password('owner.one', 'owner passphrase 01'))).token;
  const newPerson = async (name: string, phone: string, loginId: string) => {
    const person = await ok(call(owner, 'POST', '/identity/people', { name, phone }), 201);
    await ok(call(owner, 'PUT', `/identity/people/${person.id}/login`, { loginId, password: `first passphrase ${phone}` }));
    const first = (await ok(password(loginId, `first passphrase ${phone}`))).token;
    await ok(call(first, 'POST', '/auth/password/change', { currentPassword: `first passphrase ${phone}`, newPassword: `second passphrase ${phone}` }));
    return { id: person.id as string, token: (await ok(password(loginId, `second passphrase ${phone}`))).token as string };
  };
  const checkerPerson = await newPerson('Second Admin', '9300000002', 'second.admin');
  admin(['grant', '9300000002', 'platform_admin']);
  const checker = (await ok(password('second.admin', 'second passphrase 9300000002'))).token;
  const approve = async (result: Json) => { if (result.approvalId) await ok(call(checker, 'POST', `/approvals/${result.approvalId}/approve`, {})); };
  const setting = async (key: string, scopeNodeId: string | null, value: unknown) => approve(await ok(call(owner, 'POST', '/settings/changes', { key, scopeNodeId, value }), 201));

  // Places: Bengaluru with two areas, and Mysuru.
  const india = (await ok(call(owner, 'GET', '/geography/nodes?level=country'))).data[0];
  const ka = await ok(call(owner, 'POST', '/geography/nodes', { level: 'state', parentId: india.id, code: 'KA', name: 'Karnataka', gstStateCode: '29' }), 201);
  const blr = await ok(call(owner, 'POST', '/geography/nodes', { level: 'city', parentId: ka.id, code: 'BLR', name: 'Bengaluru' }), 201);
  const mys = await ok(call(owner, 'POST', '/geography/nodes', { level: 'city', parentId: ka.id, code: 'MYS', name: 'Mysuru' }), 201);
  const hsr = await ok(call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: blr.id, code: 'HSR', name: 'HSR Layout', pincodes: ['560102'] }), 201);
  const kor = await ok(call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: blr.id, code: 'KOR', name: 'Koramangala', pincodes: ['560034'] }), 201);

  // Catalogue: rice (grocery needs an FSSAI licence; its brand sells only through authorised sellers) and AC service.
  const grocery = await ok(call(owner, 'POST', '/catalogue/categories', { code: 'grocery', name: 'Grocery', kind: 'product', hsnSac: '1006', gstRateBp: 500, requiredDocuments: ['fssai'] }), 201);
  const repairs = await ok(call(owner, 'POST', '/catalogue/categories', { code: 'ac-repair', name: 'AC repair', kind: 'service', hsnSac: '998719', gstRateBp: 1800 }), 201);
  const brand = await ok(call(owner, 'POST', '/catalogue/brands', { code: 'royal-grains', name: 'Royal Grains', authorisedSellersOnly: true }), 201);
  const rice = await ok(call(owner, 'POST', '/catalogue/items', { kind: 'product', categoryId: grocery.id, code: 'basmati-5kg', name: 'Basmati rice 5 kg' }), 201);
  const riceDraft = await ok(call(owner, 'PUT', `/catalogue/items/${rice.id}/draft`, { draft: { name: 'Basmati rice 5 kg', brandId: brand.id, variants: [{ code: 'std', name: 'Standard', mrpPaise: 80000, packs: [{ code: 'single', name: 'Single', units: 1 }] }] } }));
  await ok(call(owner, 'POST', `/catalogue/items/${rice.id}/submit`));
  const riceVariant = riceDraft.draft.variants[0];
  const ac = await ok(call(owner, 'POST', '/catalogue/items', { kind: 'service', categoryId: repairs.id, code: 'ac-service', name: 'AC service' }), 201);
  const acDraft = await ok(call(owner, 'PUT', `/catalogue/items/${ac.id}/draft`, { draft: { name: 'AC service', variants: [{ code: 'split', name: 'Split AC', durationMinutes: 60 }], service: { pricingMethod: 'fixed', inclusions: ['Filter cleaning'], checklist: ['Before photo'] } } }));
  await ok(call(owner, 'POST', `/catalogue/items/${ac.id}/submit`));
  const acVariant = acDraft.draft.variants[0];
  for (const c of [grocery, repairs]) await ok(call(owner, 'PUT', '/catalogue/availability', { subjectType: 'category', subjectId: c.id, nodeId: null, kind: 'on' }));
  const resolve = (q: Record<string, string | number>) => ok(call(owner, 'GET', `/pricing/resolve?${new URLSearchParams(Object.entries({ quantity: 1, ...q }).map(([k, v]) => [k, String(v)] as [string, string]))}`));

  // Agreements: one published version per partner type.
  const agreements: Record<string, string> = {};
  for (const partnerType of ['supplier', 'distributor', 'service_company', 'professional']) {
    const draft = await ok(call(owner, 'POST', '/partners/agreements', { partnerType, title: `GETITALL ${partnerType} agreement`, body: 'Terms of selling and serving on GETITALL.', commissionBp: 800 }), 201);
    await ok(call(owner, 'POST', `/partners/agreements/${draft.id}/publish`));
    agreements[partnerType] = draft.id;
  }
  assert.equal((await call(checker, 'POST', '/partners/agreements', { partnerType: 'centre', title: 'x', body: 'Centre partner terms.' })).status, 400, 'title too short');
  await ok(call(checker, 'POST', '/partners/agreements', { partnerType: 'centre', title: 'Centre terms', body: 'Centre partner terms.' }), 201);

  // ── a distributor, entered by the owner and verified part by part by the second admin ──
  const dist = await ok(call(owner, 'POST', '/partners', { legalName: 'Annapoorna Distributors LLP', tradeName: 'Annapoorna', constitution: 'llp', types: ['distributor'], homeNodeId: blr.id, phone: '9300000101' }), 201);
  assert.deepEqual([dist.number, dist.status, dist.checkStatus], ['PT-1001', 'applicant', 'pending']);
  const pan = 'AAAFA1234B';
  await ok(call(owner, 'POST', `/partners/${dist.id}/tax-ids`, { kind: 'pan', value: pan }), 201);
  const wrongGstin = await call(owner, 'POST', `/partners/${dist.id}/tax-ids`, { kind: 'gstin', value: withGstinCheckDigit('29ABCDE1234F1Z') });
  assert.match(wrongGstin.body.detail, /belongs to PAN ABCDE1234F/);
  await ok(call(owner, 'POST', `/partners/${dist.id}/tax-ids`, { kind: 'gstin', value: withGstinCheckDigit(`29${pan}1Z`) }), 201);
  const bank = await ok(call(owner, 'POST', `/partners/${dist.id}/bank-accounts`, { holderName: 'Annapoorna Distributors LLP', ifsc: 'HDFC0001234', accountNumber: '50100012345678' }), 201);
  assert.equal(bank.accountLast4, '5678');
  const sealed = (await pool.query(`select account_sealed from partners.bank_accounts where id = $1`, [bank.id])).rows[0].account_sealed;
  assert.ok(!sealed.includes('50100012345678'), 'the account number is stored sealed');
  assert.equal((await call(owner, 'POST', `/partners/${dist.id}/documents`, { docType: 'fssai', categoryId: grocery.id, number: '11223344556677', expiresOn: '2020-01-01' })).status, 400, 'an expired licence is refused');
  await ok(call(owner, 'POST', `/partners/${dist.id}/documents`, { docType: 'fssai', categoryId: grocery.id, number: '11223344556677', expiresOn: future(200), fileUrl: 'https://files.example/fssai.pdf' }), 201);
  await ok(call(owner, 'POST', `/partners/${dist.id}/documents`, { docType: 'brand_authorisation', brandId: brand.id, number: 'RG-AUTH-7', expiresOn: future(365) }), 201);
  await ok(call(owner, 'POST', `/partners/${dist.id}/coverage`, { nodeId: blr.id }), 201);
  assert.match((await call(owner, 'POST', `/partners/${dist.id}/coverage`, { nodeId: mys.id, pincodes: ['560102'] })).body.detail, /No open area in Mysuru serves 560102/);
  const distCategory = await ok(call(owner, 'POST', `/partners/${dist.id}/categories`, { categoryId: grocery.id }), 201);
  assert.match((await call(owner, 'POST', `/partners/${dist.id}/categories`, { categoryId: repairs.id })).body.detail, /cannot offer services/);

  let file = await ok(call(owner, 'GET', `/partners/${dist.id}`));
  assert.ok(file.readiness.some((p: string) => /Business details are not verified/.test(p)));
  assert.ok(file.readiness.some((p: string) => /distributor agreement is not accepted/.test(p)));
  assert.equal((await call(owner, 'POST', `/partners/${dist.id}/activate`, { note: 'all checked' })).status, 400, 'not ready');

  // The person who entered a part cannot verify it.
  assert.equal((await call(owner, 'POST', `/partners/parts/business/${dist.id}/decide`, { decision: 'verified', reason: 'Deed seen' })).body.code, 'maker_cannot_check');
  await ok(call(checker, 'POST', `/partners/parts/business/${dist.id}/decide`, { decision: 'verified', reason: 'LLP deed and address proof seen' }));
  assert.match((await call(checker, 'POST', `/partners/parts/category/${distCategory.id}/decide`, { decision: 'verified', reason: 'Looks fine' })).body.detail, /needs licences first: fssai is waiting for verification/);
  file = await ok(call(owner, 'GET', `/partners/${dist.id}`));
  for (const t of file.taxIds) await ok(call(checker, 'POST', `/partners/parts/tax_id/${t.id}/decide`, { decision: 'verified', reason: 'Matched on the portal' }));
  await ok(call(checker, 'POST', `/partners/parts/bank_account/${bank.id}/decide`, { decision: 'verified', reason: 'Cancelled cheque matched' }));
  for (const d of file.documents) await ok(call(checker, 'POST', `/partners/parts/document/${d.id}/decide`, { decision: 'verified', reason: 'Original seen' }));
  await ok(call(checker, 'POST', `/partners/parts/category/${distCategory.id}/decide`, { decision: 'verified', reason: 'FSSAI covers grocery' }));
  assert.equal((await call(checker, 'POST', `/partners/parts/bank_account/${bank.id}/decide`, { decision: 'verified', reason: 'again' })).status, 409, 'decided once');

  // Agreement accepted by staff on paper (marked on behalf), then activation by a second person.
  const accepted = await ok(call(owner, 'POST', `/partners/${dist.id}/agreements/${agreements.distributor}/accept`));
  assert.equal(accepted.onBehalf, true);
  const activation = await ok(call(owner, 'POST', `/partners/${dist.id}/activate`, { note: 'Every part verified' }));
  assert.equal((await call(owner, 'POST', `/approvals/${activation.approvalId}/approve`, {})).body.code, 'maker_cannot_check');
  await ok(call(checker, 'POST', `/approvals/${activation.approvalId}/approve`, {}));
  file = await ok(call(owner, 'GET', `/partners/${dist.id}`));
  assert.deepEqual([file.status, file.readiness, file.payoutHold], ['active', [], false]);

  // A changed bank account holds payouts until it is verified.
  const newBank = await ok(call(owner, 'POST', `/partners/${dist.id}/bank-accounts`, { holderName: 'Annapoorna Distributors LLP', ifsc: 'ICIC0000001', accountNumber: '000401234567' }), 201);
  assert.equal(newBank.payoutHold, true);
  assert.match((await ok(call(owner, 'GET', `/partners/${dist.id}`))).payoutHoldReason, /…4567/);
  await ok(call(checker, 'POST', `/partners/parts/bank_account/${newBank.id}/decide`, { decision: 'verified', reason: 'Penny drop matched' }));
  assert.equal((await ok(call(owner, 'GET', `/partners/${dist.id}`))).payoutHold, false);

  // ── a supplier that owns the brand, covering only HSR Layout ──
  const supplier = await ok(call(owner, 'POST', '/partners', { legalName: 'Royal Grains Private Limited', constitution: 'company', types: ['supplier'], homeNodeId: blr.id }), 201);
  await ok(call(owner, 'PATCH', `/catalogue/brands/${brand.id}`, { version: 1, ownerPartnerId: supplier.id }));
  assert.match((await call(owner, 'PATCH', `/catalogue/brands/${brand.id}`, { version: 2, ownerPartnerId: dist.id })).body.detail, /must be a supplier/);
  const supPan = 'AABCR4321K';
  const supParts = [
    await ok(call(owner, 'POST', `/partners/${supplier.id}/tax-ids`, { kind: 'pan', value: supPan }), 201),
    await ok(call(owner, 'POST', `/partners/${supplier.id}/tax-ids`, { kind: 'gstin', value: withGstinCheckDigit(`29${supPan}1Z`) }), 201),
  ];
  const supBank = await ok(call(owner, 'POST', `/partners/${supplier.id}/bank-accounts`, { holderName: 'Royal Grains Private Limited', ifsc: 'SBIN0000813', accountNumber: '30012345678' }), 201);
  const supDocs = [
    await ok(call(owner, 'POST', `/partners/${supplier.id}/documents`, { docType: 'trademark', brandId: brand.id, number: 'TM-998877' }), 201),
    await ok(call(owner, 'POST', `/partners/${supplier.id}/documents`, { docType: 'fssai', number: '99887766554433', expiresOn: future(300) }), 201),
  ];
  await ok(call(owner, 'POST', `/partners/${supplier.id}/coverage`, { nodeId: blr.id, pincodes: ['560102'] }), 201);
  const supCategory = await ok(call(owner, 'POST', `/partners/${supplier.id}/categories`, { categoryId: grocery.id }), 201);
  await ok(call(checker, 'POST', `/partners/parts/business/${supplier.id}/decide`, { decision: 'verified', reason: 'Incorporation certificate seen' }));
  for (const t of supParts) await ok(call(checker, 'POST', `/partners/parts/tax_id/${t.id}/decide`, { decision: 'verified', reason: 'Matched' }));
  await ok(call(checker, 'POST', `/partners/parts/bank_account/${supBank.id}/decide`, { decision: 'verified', reason: 'Matched' }));
  for (const d of supDocs) await ok(call(checker, 'POST', `/partners/parts/document/${d.id}/decide`, { decision: 'verified', reason: 'Seen' }));
  await ok(call(checker, 'POST', `/partners/parts/category/${supCategory.id}/decide`, { decision: 'verified', reason: 'Licensed' }));
  await ok(call(owner, 'POST', `/partners/${supplier.id}/agreements/${agreements.supplier}/accept`));
  await approve(await ok(call(owner, 'POST', `/partners/${supplier.id}/activate`, { note: 'Verified' })));

  // ── prices: GETITALL's own list, and each partner's list behind an offer ──
  const listFor = async (code: string, sellerId: string | null, pricePaise: number) => {
    const list = await ok(call(owner, 'POST', '/pricing/lists', { code, name: code, targetType: 'everyone', includesGst: true, ...(sellerId ? { sellerId } : {}) }), 201);
    await ok(call(owner, 'PUT', `/pricing/lists/${list.id}/lines`, { variantId: riceVariant.id, pricePaise }));
    await ok(call(owner, 'PATCH', `/pricing/lists/${list.id}`, { version: list.version, status: 'active' }));
    return list;
  };
  await listFor('getitall-retail', null, 52000);
  const distList = await listFor('annapoorna', dist.id, 50000);
  const supList = await listFor('royal-direct', supplier.id, 51000);
  assert.match((await call(owner, 'POST', `/partners/${dist.id}/offers`, { itemId: rice.id, priceListId: supList.id })).body.detail, /not this partner's/);
  const distOffer = await ok(call(owner, 'POST', `/partners/${dist.id}/offers`, { itemId: rice.id, priceListId: distList.id, minOrderQty: 2, leadTimeHours: 24 }), 201);
  await ok(call(owner, 'POST', `/partners/${supplier.id}/offers`, { itemId: rice.id, priceListId: supList.id }), 201);
  assert.match((await call(owner, 'POST', `/partners/${dist.id}/offers`, { itemId: ac.id })).body.detail, /cannot offer services/);

  // Lowest price first (default): the distributor everywhere it sells; its minimum order applies.
  let hsrPrice = await resolve({ variantId: riceVariant.id, nodeId: hsr.id, quantity: 2 });
  assert.deepEqual([hsrPrice.available, hsrPrice.source.sellerName, hsrPrice.price.statedPaise], [true, 'Annapoorna', 50000]);
  assert.deepEqual(hsrPrice.candidates.map((c: Json) => c.seller), ['Annapoorna', 'Royal Grains Private Limited', 'GETITALL']);
  assert.match(hsrPrice.candidates[1].why, /Annapoorna comes first: the lowest price comes first/);
  const one = await resolve({ variantId: riceVariant.id, nodeId: hsr.id, quantity: 1 });
  assert.ok(one.reasons.includes("Annapoorna's minimum order is 2."));
  // Nearest first (setting per place): the supplier covering HSR's own pincode wins there; it does not cover Koramangala.
  await setting('catalogue.offer_ranking', blr.id, 'nearest');
  hsrPrice = await resolve({ variantId: riceVariant.id, nodeId: hsr.id, quantity: 2 });
  assert.equal(hsrPrice.source.sellerName, 'Royal Grains Private Limited');
  let korPrice = await resolve({ variantId: riceVariant.id, nodeId: kor.id, quantity: 2 });
  assert.equal(korPrice.source.sellerName, 'Annapoorna');
  assert.ok(korPrice.offers.blocked.some((b: Json) => b.partnerName === 'Royal Grains Private Limited' && b.reasons.includes('the partner does not cover this place')));
  await setting('catalogue.offer_ranking', blr.id, 'lowest_price');

  // A licence that runs out stops the offer at once; GETITALL's own list is what is left in Koramangala.
  await pool.query(`update partners.documents set expires_on = current_date - 1 where partner_id = $1 and doc_type = 'fssai'`, [dist.id]);
  korPrice = await resolve({ variantId: riceVariant.id, nodeId: kor.id, quantity: 2 });
  assert.equal(korPrice.source.sellerName, 'GETITALL');
  assert.ok(korPrice.offers.blocked.find((b: Json) => b.partnerName === 'Annapoorna').reasons.some((r: string) => /^fssai expired on/.test(r)));
  const expiring = await ok(call(owner, 'GET', '/partners/documents/expiring'));
  assert.ok(expiring.data.some((d: Json) => d.partnerName === 'Annapoorna Distributors LLP' && d.docType === 'fssai' && d.expired));
  // The fourth switch: with "sell only what a partner offers" on in Koramangala, nothing can sell the rice there.
  await setting('availability.needs_partner_offer', kor.id, true);
  korPrice = await resolve({ variantId: riceVariant.id, nodeId: kor.id, quantity: 2 });
  assert.equal(korPrice.available, false);
  assert.ok(korPrice.reasons.some((r: string) => /No active, verified partner offers it here/.test(r)));
  assert.ok(korPrice.reasons.some((r: string) => /Offer from Annapoorna cannot sell here: fssai expired/.test(r)));
  const explained = await ok(call(owner, 'GET', `/catalogue/availability/explain?itemId=${rice.id}&nodeId=${hsr.id}`));
  assert.deepEqual([explained.available, explained.offers.eligible.map((o: Json) => o.partnerName)], [true, ['Royal Grains Private Limited']]);
  // Without the brand's authorisation, a distributor cannot sell an authorised-only brand.
  await pool.query(`update partners.documents set expires_on = current_date + 100 where partner_id = $1 and doc_type = 'fssai'`, [dist.id]);
  await pool.query(`update partners.documents set removed_at = now() where partner_id = $1 and doc_type = 'brand_authorisation'`, [dist.id]);
  korPrice = await resolve({ variantId: riceVariant.id, nodeId: kor.id, quantity: 2 });
  assert.ok(korPrice.offers.blocked[0].reasons.some((r: string) => /^Royal Grains sells only through authorised sellers, and no authorisation from it is on file$/.test(r)));
  await ok(call(owner, 'PATCH', `/partners/offers/${distOffer.id}`, { version: 1, status: 'paused' }));

  // ── a service company and an individual professional ──
  const agency = await ok(call(owner, 'POST', '/partners', { legalName: 'CoolAir Services', constitution: 'proprietor', types: ['service_company'], homeNodeId: blr.id }), 201);
  const pro = await ok(call(owner, 'POST', '/partners', { legalName: 'Ravi Kumar', constitution: 'individual', types: ['professional'], homeNodeId: blr.id }), 201);
  const proPerson = await newPerson('Ravi Kumar', '9300000201', 'ravi.kumar');
  await ok(call(owner, 'POST', `/partners/${pro.id}/staff`, { personId: proPerson.id, role: 'owner' }), 201);
  for (const [partner, panValue, docs] of [[agency, 'BBBPC1111A', []], [pro, 'CCCPK2222B', ['identity', 'police_check']]] as Array<[Json, string, string[]]>) {
    const t = await ok(call(owner, 'POST', `/partners/${partner.id}/tax-ids`, { kind: 'pan', value: panValue }), 201);
    const b = await ok(call(owner, 'POST', `/partners/${partner.id}/bank-accounts`, { holderName: partner.legalName, ifsc: 'KKBK0000958', accountNumber: `11${panValue.length}0098765` }), 201);
    await ok(call(owner, 'POST', `/partners/${partner.id}/coverage`, { nodeId: blr.id }), 201);
    const c = await ok(call(owner, 'POST', `/partners/${partner.id}/categories`, { categoryId: repairs.id }), 201);
    await ok(call(checker, 'POST', `/partners/parts/business/${partner.id}/decide`, { decision: 'verified', reason: 'Seen' }));
    await ok(call(checker, 'POST', `/partners/parts/tax_id/${t.id}/decide`, { decision: 'verified', reason: 'Seen' }));
    await ok(call(checker, 'POST', `/partners/parts/bank_account/${b.id}/decide`, { decision: 'verified', reason: 'Seen' }));
    await ok(call(checker, 'POST', `/partners/parts/category/${c.id}/decide`, { decision: 'verified', reason: 'Trained' }));
    for (const docType of docs) {
      // The professional uploads their own documents from the partner workspace; GETITALL staff verify them.
      const d = await ok(call(proPerson.token, 'POST', `/partners/${partner.id}/documents`, { docType, number: `${docType}-1`, expiresOn: future(400) }), 201);
      await ok(call(owner, 'POST', `/partners/parts/document/${d.id}/decide`, { decision: 'verified', reason: 'Original seen' }));
    }
  }
  // The professional accepts their own agreement from the workspace (not on behalf: their IP and browser are kept).
  assert.equal((await ok(call(proPerson.token, 'POST', `/partners/${pro.id}/agreements/${agreements.professional}/accept`))).onBehalf, false);
  const acceptance = (await pool.query(`select ip, user_agent from partners.acceptances where partner_id = $1`, [pro.id])).rows[0];
  assert.equal(acceptance.user_agent, 'partners-spec');
  assert.ok(acceptance.ip);
  await ok(call(owner, 'POST', `/partners/${agency.id}/agreements/${agreements.service_company}/accept`));
  for (const partner of [agency, pro]) await approve(await ok(call(owner, 'POST', `/partners/${partner.id}/activate`, { note: 'Verified' })));
  await ok(call(proPerson.token, 'POST', `/partners/${pro.id}/offers`, { itemId: ac.id }), 201);
  const acPrice = await resolve({ variantId: acVariant.id, nodeId: hsr.id });
  assert.equal(acPrice.priceOnRequest, true);
  assert.ok(acPrice.steps.some((s: string) => /Ravi Kumar offers it here without a price/.test(s)));

  // ── the partner workspace sees only its own file and cannot verify ──
  const mine = await ok(call(proPerson.token, 'GET', '/partners/mine'));
  assert.deepEqual(mine.data.map((p: Json) => [p.legalName, p.roles]), [['Ravi Kumar', ['owner']]]);
  const own = await ok(call(proPerson.token, 'GET', `/partners/${pro.id}`));
  assert.deepEqual([own.viewerIs, own.status, own.bankAccounts[0].accountLast4], ['partner', 'active', '8765']);
  assert.equal(JSON.stringify(own).includes('sealed'), false, 'the sealed number never leaves the server');
  assert.equal((await call(proPerson.token, 'GET', `/partners/${dist.id}`)).status, 403);
  const proDoc = await ok(call(proPerson.token, 'POST', `/partners/${pro.id}/documents`, { docType: 'training_certificate', number: 'TC-1' }), 201);
  assert.equal((await call(proPerson.token, 'POST', `/partners/parts/document/${proDoc.id}/decide`, { decision: 'verified', reason: 'mine' })).status, 403);
  assert.equal((await call(proPerson.token, 'GET', '/partners')).body.data?.length ?? 0, 0, 'no staff permission: the list is empty');

  // ── scope: an onboarding officer in Mysuru does not see Bengaluru partners ──
  await newPerson('Mysuru Officer', '9300000301', 'mys.officer');
  admin(['grant', '9300000301', 'partner_onboarding_officer', mys.id]);
  const mysOfficer = (await ok(password('mys.officer', 'second passphrase 9300000301'))).token;
  assert.equal((await call(mysOfficer, 'GET', `/partners/${dist.id}`)).status, 403);
  assert.equal((await ok(call(mysOfficer, 'GET', '/partners'))).data.length, 0);
  assert.equal((await call(mysOfficer, 'POST', '/partners', { legalName: 'Elsewhere Traders', constitution: 'proprietor', types: ['distributor'], homeNodeId: blr.id })).status, 403);
  assert.deepEqual((await ok(call(mysOfficer, 'GET', `/partners/offers?itemId=${rice.id}&nodeId=${hsr.id}`))), { data: [], here: { eligible: [], blocked: [] } }, 'offers outside the scope stay hidden');
  assert.equal((await ok(call(owner, 'GET', `/partners/offers?itemId=${rice.id}&nodeId=${hsr.id}`))).here.eligible.length, 1);
  // Overlapping offers on one price list: one is chosen the same way every time (the smaller minimum here).
  await ok(call(owner, 'POST', `/partners/${supplier.id}/offers`, { itemId: rice.id, nodeId: hsr.id, priceListId: supList.id, minOrderQty: 5 }), 201);
  for (let i = 0; i < 3; i++) assert.equal((await resolve({ variantId: riceVariant.id, nodeId: hsr.id, quantity: 2 })).available, true);
  // Changed business details stop the partner's offers until they are verified again.
  const supNow = await ok(call(owner, 'GET', `/partners/${supplier.id}`));
  await ok(call(owner, 'PATCH', `/partners/${supplier.id}`, { version: supNow.version, legalName: 'Royal Grains Foods Private Limited' }));
  const afterChange = await resolve({ variantId: riceVariant.id, nodeId: hsr.id, quantity: 2 });
  assert.equal(afterChange.source.sellerName, 'GETITALL');
  assert.ok(afterChange.offers.blocked.some((b: Json) => b.reasons.includes("the partner's changed business details are waiting for verification")));
  await ok(call(checker, 'POST', `/partners/parts/business/${supplier.id}/decide`, { decision: 'verified', reason: 'New name on the certificate' }));
  assert.equal((await resolve({ variantId: riceVariant.id, nodeId: hsr.id, quantity: 2 })).source.sellerName, 'Royal Grains Foods Private Limited');
  // Partner types can be closed per place.
  await ok(call(owner, 'POST', '/settings/changes', { key: 'partners.centres_allowed', scopeNodeId: mys.id, value: false }), 201);
  assert.match((await call(mysOfficer, 'POST', '/partners', { legalName: 'Mysuru Hub', constitution: 'company', types: ['centre'], homeNodeId: mys.id })).body.detail, /not open for applications/);

  // Every partner, every verification and the activation are in the audit log.
  const list = await ok(call(owner, 'GET', '/partners'));
  assert.equal(list.data.length, 4);
  const audit = (await pool.query(`select action from audit.entries where action like 'partners.%'`)).rows.map((r) => r.action);
  for (const action of ['partners.partner.created', 'partners.business.verified', 'partners.bank_account.added', 'partners.partner.activated', 'partners.agreement.accepted']) assert.ok(audit.includes(action), action);
  void checkerPerson;
});
