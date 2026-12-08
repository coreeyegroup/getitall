/**
 * Phase 2 pricing and buyer accounts acceptance test (build 0.23.0): price lists by buyer and place, never above MRP,
 * rules that generate business prices, volume breaks and case packs, large changes through a second person, price
 * history, business and institution accounts activated by a second person, GSTIN checks, buyer groups, contract
 * prices, quotes with discount approval, and the "which price and why" answer.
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
import { withGstinCheckDigit } from './rules';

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

test('Phase 2 pricing: lists by buyer and place, rules, breaks, approvals, accounts, quotes, explanations', { skip, timeout: 180_000 }, async () => {
  admin(['bootstrap-owner', 'Owner One', '9200000001']);
  admin(['set-login', '9200000001', 'owner.one'], 'owner passphrase 01');
  const owner = (await ok(password('owner.one', 'owner passphrase 01'))).token;
  const second = await ok(call(owner, 'POST', '/identity/people', { name: 'Second Admin', phone: '9200000002' }), 201);
  admin(['grant', '9200000002', 'platform_admin']);
  await ok(call(owner, 'PUT', `/identity/people/${second.id}/login`, { loginId: 'second.admin', password: 'first passphrase 02' }));
  const checker = (await ok(password('second.admin', 'first passphrase 02'))).token;
  await ok(call(checker, 'POST', '/auth/password/change', { currentPassword: 'first passphrase 02', newPassword: 'second passphrase 02' }));

  // Places: two areas in Bengaluru, and Mysuru.
  const india = (await ok(call(owner, 'GET', '/geography/nodes?level=country'))).data[0];
  const ka = await ok(call(owner, 'POST', '/geography/nodes', { level: 'state', parentId: india.id, code: 'KA', name: 'Karnataka', gstStateCode: '29' }), 201);
  const blr = await ok(call(owner, 'POST', '/geography/nodes', { level: 'city', parentId: ka.id, code: 'BLR', name: 'Bengaluru' }), 201);
  const mys = await ok(call(owner, 'POST', '/geography/nodes', { level: 'city', parentId: ka.id, code: 'MYS', name: 'Mysuru' }), 201);
  const areaA = await ok(call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: blr.id, code: 'HSR', name: 'HSR Layout', pincodes: ['560102'] }), 201);
  const areaB = await ok(call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: blr.id, code: 'KOR', name: 'Koramangala', pincodes: ['560034'] }), 201);
  const mysArea = await ok(call(owner, 'POST', '/geography/nodes', { level: 'area', parentId: mys.id, code: 'VVM', name: 'VV Mohalla', pincodes: ['570002'] }), 201);

  // Catalogue: one live product with two variants and a carton pack, on sale everywhere.
  const cleaning = await ok(call(owner, 'POST', '/catalogue/categories', { code: 'cleaning', name: 'Cleaning supplies', kind: 'product', hsnSac: '3402', gstRateBp: 1800 }), 201);
  const item = await ok(call(owner, 'POST', '/catalogue/items', { kind: 'product', categoryId: cleaning.id, code: 'floor-cleaner-5l', name: 'Floor cleaner 5 l' }), 201);
  const pack = { code: 'single', name: 'Single', units: 1 };
  const saved = await ok(call(owner, 'PUT', `/catalogue/items/${item.id}/draft`, { draft: { name: 'Floor cleaner 5 l', variants: [
    { code: 'citrus', name: 'Citrus', mrpPaise: 100000, packs: [pack, { code: 'case-12', name: 'Case of 12', units: 12, buyerTypes: ['business', 'institution'] }] },
    { code: 'lavender', name: 'Lavender', mrpPaise: 100000, packs: [pack] },
  ] } }));
  await ok(call(owner, 'POST', `/catalogue/items/${item.id}/submit`));
  const citrus = saved.draft.variants[0];
  const lavender = saved.draft.variants[1];
  const caseOf12 = citrus.packs.find((p: Json) => p.code === 'case-12');
  await ok(call(owner, 'PUT', '/catalogue/availability', { subjectType: 'category', subjectId: cleaning.id, nodeId: null, kind: 'on' }));
  const resolve = (q: Record<string, string | number>) => ok(call(owner, 'GET', `/pricing/resolve?${new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)] as [string, string]))}`));

  // ── retail: one list for everyone, a narrower one for area B; never above MRP ──
  const retail = await ok(call(owner, 'POST', '/pricing/lists', { code: 'retail', name: 'Retail', targetType: 'everyone', includesGst: true }), 201);
  const above = await call(owner, 'PUT', `/pricing/lists/${retail.id}/lines`, { variantId: citrus.id, pricePaise: 120000 });
  assert.equal(above.status, 400);
  assert.match(above.body.detail, /above the MRP/);
  await ok(call(owner, 'PUT', `/pricing/lists/${retail.id}/lines`, { variantId: citrus.id, pricePaise: 90000, strikePaise: 100000 }));
  await ok(call(owner, 'PATCH', `/pricing/lists/${retail.id}`, { version: (await ok(call(owner, 'GET', `/pricing/lists/${retail.id}`))).version, status: 'active' }));
  const retailB = await ok(call(owner, 'POST', '/pricing/lists', { code: 'retail-kor', name: 'Retail Koramangala', targetType: 'everyone', nodeId: areaB.id, includesGst: true }), 201);
  await ok(call(owner, 'PUT', `/pricing/lists/${retailB.id}/lines`, { variantId: citrus.id, pricePaise: 85000 }));
  await ok(call(owner, 'PATCH', `/pricing/lists/${retailB.id}`, { version: retailB.version, status: 'active' }));

  let a = await resolve({ variantId: citrus.id, nodeId: areaA.id });
  assert.deepEqual([a.available, a.price.statedPaise, a.source.name], [true, 90000, 'Retail']);
  assert.deepEqual([a.price.unitGrossPaise, a.price.unitNetPaise, a.strikePaise], [90000, 76271, 100000], '18% GST taken out in whole paise');
  let b = await resolve({ variantId: citrus.id, nodeId: areaB.id });
  assert.deepEqual([b.price.statedPaise, b.source.name, b.candidates[1].why], [85000, 'Retail Koramangala', '"Retail Koramangala" is set for a narrower place']);

  // ── business: generated by a rule (retail − 8%, ₹…9 endings), a case pack with a volume break; switched on per city ──
  const business = await ok(call(owner, 'POST', '/pricing/lists', { code: 'business', name: 'Business', targetType: 'buyer_type', targetBuyerType: 'business', includesGst: true }), 201);
  const rule = await ok(call(owner, 'POST', '/pricing/rules', { name: 'Business = retail − 8%', sourceListId: retail.id, targetListId: business.id, adjustmentBp: -800, rounding: 'nine' }), 201);
  const applied = await ok(call(owner, 'POST', `/pricing/rules/${rule.id}/apply`));
  assert.deepEqual([applied.generated, applied.kept, applied.skipped], [1, 0, []]);
  await ok(call(owner, 'PUT', `/pricing/lists/${business.id}/lines`, { variantId: citrus.id, packId: caseOf12.id, pricePaise: 960000, breaks: [{ minQty: 5, pricePaise: 930000 }] }));
  assert.equal((await call(owner, 'PUT', `/pricing/lists/${business.id}/lines`, { variantId: citrus.id, packId: caseOf12.id, pricePaise: 960000, breaks: [{ minQty: 5, pricePaise: 990000 }] })).status, 400, 'more cannot cost more per unit');
  const businessList = await ok(call(owner, 'GET', `/pricing/lists/${business.id}`));
  assert.deepEqual(businessList.lines.map((l: Json) => [l.packName ?? 'any', l.pricePaise, l.source]), [['any', 82900, 'rule'], ['Case of 12', 960000, 'manual']]);
  await ok(call(owner, 'PATCH', `/pricing/lists/${business.id}`, { version: businessList.version, status: 'active' }));

  // ── a business account: GSTIN checked, activated by a second person ──
  const shop = await ok(call(owner, 'POST', '/accounts/organisations', { buyerType: 'business', type: 'shop', legalName: 'Sri Lakshmi Stores', pan: 'ABCDE1234F', homeNodeId: blr.id }), 201);
  assert.equal(shop.status, 'pending');
  assert.equal((await call(owner, 'POST', `/accounts/organisations/${shop.id}/activate`, { note: 'GSTIN seen' })).status, 400, 'needs a site first');
  const bad = await call(owner, 'POST', `/accounts/organisations/${shop.id}/sites`, { name: 'Shop', address: '12 Main Road, HSR', pincode: '560102', gstin: '29ABCDE1234F1Z0' });
  assert.match(bad.body.detail, /check digit/);
  const otherState = await call(owner, 'POST', `/accounts/organisations/${shop.id}/sites`, { name: 'Shop', address: '12 Main Road, HSR', pincode: '560102', gstin: withGstinCheckDigit('27ABCDE1234F1Z') });
  assert.match(otherState.body.detail, /state code 27/);
  const site = await ok(call(owner, 'POST', `/accounts/organisations/${shop.id}/sites`, { name: 'Shop', address: '12 Main Road, HSR', pincode: '560102', gstin: withGstinCheckDigit('29ABCDE1234F1Z') }), 201);
  assert.equal(site.areaNodeId, areaA.id, 'the site is placed in its area by pincode');
  let shopPrice = await resolve({ variantId: citrus.id, nodeId: areaA.id, organisationId: shop.id });
  assert.equal(shopPrice.available, false);
  assert.match(shopPrice.reasons.join(' '), /account is pending/);
  const activation = await ok(call(owner, 'POST', `/accounts/organisations/${shop.id}/activate`, { note: 'GSTIN certificate checked on the GST portal' }));
  assert.equal(activation.approvalRequired, true);
  assert.equal((await call(owner, 'POST', `/approvals/${activation.approvalId}/approve`, {})).body.code, 'maker_cannot_check');
  await ok(call(checker, 'POST', `/approvals/${activation.approvalId}/approve`, {}));
  assert.equal((await ok(call(owner, 'GET', `/accounts/organisations/${shop.id}`))).status, 'active');

  shopPrice = await resolve({ variantId: citrus.id, nodeId: areaA.id, organisationId: shop.id });
  assert.match(shopPrice.reasons.join(' '), /Business buyers are not switched on/);
  admin(['setting', 'buyers.business_enabled', 'true', blr.id]);
  admin(['setting', 'buyers.institution_enabled', 'true', blr.id]);
  shopPrice = await resolve({ variantId: citrus.id, nodeId: areaA.id, organisationId: shop.id });
  assert.deepEqual([shopPrice.available, shopPrice.price.statedPaise, shopPrice.source.name], [true, 82900, 'Business']);
  const cases = await resolve({ variantId: citrus.id, packId: caseOf12.id, nodeId: areaA.id, organisationId: shop.id, quantity: 6 });
  assert.deepEqual([cases.price.statedPaise, cases.breakMinQty, cases.price.totalGrossPaise], [930000, 5, 5580000]);
  assert.match((await resolve({ variantId: citrus.id, nodeId: mysArea.id, organisationId: shop.id })).reasons.join(' '), /not switched on at this place/, 'business buying is per city');
  assert.equal((await resolve({ variantId: citrus.id, packId: caseOf12.id, nodeId: areaA.id })).priceOnRequest, true, 'retail buyers have no case price');

  // ── a big change to a live price waits for a second person; history keeps every price ──
  const retailLine = (await ok(call(owner, 'GET', `/pricing/lists/${retail.id}`))).lines[0];
  const big = await ok(call(owner, 'PUT', `/pricing/lists/${retail.id}/lines`, { variantId: citrus.id, pricePaise: 70000, strikePaise: 100000 }));
  assert.equal(big.approvalRequired, true);
  assert.equal((await resolve({ variantId: citrus.id, nodeId: areaA.id })).price.statedPaise, 90000, 'unchanged until approved');
  assert.equal((await call(owner, 'PUT', `/pricing/lists/${retail.id}/lines`, { variantId: citrus.id, pricePaise: 88000 })).body.code, 'pending_approval');
  await ok(call(checker, 'POST', `/approvals/${big.approvalId}/approve`, {}));
  assert.equal((await resolve({ variantId: citrus.id, nodeId: areaA.id })).price.statedPaise, 70000);
  const small = await ok(call(owner, 'PUT', `/pricing/lists/${retail.id}/lines`, { variantId: citrus.id, pricePaise: 72000, strikePaise: 100000 }));
  assert.equal(small.approvalRequired, false, 'within 20% applies at once');
  const history = await ok(call(owner, 'GET', `/pricing/lines/${retailLine.id}/history`));
  assert.deepEqual(history.data.map((h: Json) => [h.pricePaise, h.change]), [[72000, 'changed'], [70000, 'changed'], [90000, 'created']]);
  assert.ok(history.data[1].approvalId, 'the approved change records its approval');
  // A hand-set business price survives the rule; generated lines follow the new retail price.
  await ok(call(owner, 'PUT', `/pricing/lists/${business.id}/lines`, { variantId: lavender.id, pricePaise: 80000 }));
  await ok(call(owner, 'PUT', `/pricing/lists/${retail.id}/lines`, { variantId: lavender.id, pricePaise: 95000 }));
  const reapplied = await ok(call(owner, 'POST', `/pricing/rules/${rule.id}/apply`));
  assert.deepEqual([reapplied.approvalRequired, reapplied.kept], [true, 1], '₹829 → ₹659 is beyond the 20% limit on a live list');
  await ok(call(checker, 'POST', `/approvals/${reapplied.approvalId}/approve`, {}));
  assert.equal((await resolve({ variantId: citrus.id, nodeId: areaA.id, organisationId: shop.id })).price.statedPaise, 65900, '72000 − 8% = 66240, nearest ₹…9 is ₹659');

  // ── an institution: agreement on file, a buyer group, its own contract list wins ──
  const hospital = await ok(call(owner, 'POST', '/accounts/organisations', {
    buyerType: 'institution', type: 'hospital', legalName: 'City General Hospital', homeNodeId: blr.id,
    paymentTerms: { method: 'credit', creditDays: 30, creditLimitPaise: 50000000 }, buyingRules: { approvalAbovePaise: 2500000 },
  }), 201);
  assert.equal((await call(owner, 'PATCH', `/accounts/organisations/${hospital.id}`, { version: hospital.version, paymentTerms: { method: 'credit', creditDays: 120 } })).status, 400, 'Net 7 to Net 90');
  await ok(call(owner, 'POST', `/accounts/organisations/${hospital.id}/sites`, { name: 'Main campus', address: '1 Hospital Road, Koramangala', pincode: '560034' }), 201);
  await ok(call(owner, 'POST', `/accounts/organisations/${hospital.id}/sites`, { name: 'Clinic', address: '5 Ring Road, HSR', pincode: '560102' }), 201);
  await ok(call(owner, 'POST', `/accounts/organisations/${hospital.id}/agreements`, { kind: 'rate_contract', reference: 'CGH/2026/17', validFrom: '2026-12-01', validTo: '2027-11-30' }), 201);
  const buyer = await ok(call(owner, 'POST', '/identity/people', { name: 'Purchase Officer', phone: '9200000004' }), 201);
  await ok(call(owner, 'POST', `/accounts/organisations/${hospital.id}/members`, { personId: buyer.id, role: 'buyer' }), 201);
  assert.equal((await call(owner, 'POST', `/accounts/organisations/${hospital.id}/members`, { personId: buyer.id, role: 'buyer' })).status, 409);
  const hospitalActivation = await ok(call(owner, 'POST', `/accounts/organisations/${hospital.id}/activate`, { note: 'Registration and rate contract checked' }));
  await ok(call(checker, 'POST', `/approvals/${hospitalActivation.approvalId}/approve`, {}));
  const group = await ok(call(owner, 'POST', '/accounts/groups', { code: 'hospitals-blr', name: 'Hospitals Bengaluru' }), 201);
  await ok(call(owner, 'POST', `/accounts/groups/${group.id}/members`, { subjectType: 'organisation', subjectId: hospital.id }));
  const groupList = await ok(call(owner, 'POST', '/pricing/lists', { code: 'hospitals', name: 'Hospitals', targetType: 'group', targetGroupId: group.id, nodeId: blr.id, includesGst: true }), 201);
  await ok(call(owner, 'PUT', `/pricing/lists/${groupList.id}/lines`, { variantId: citrus.id, pricePaise: 81000 }));
  await ok(call(owner, 'PATCH', `/pricing/lists/${groupList.id}`, { version: (await ok(call(owner, 'GET', `/pricing/lists/${groupList.id}`))).version, status: 'active' }));
  let hospitalPrice = await resolve({ variantId: citrus.id, nodeId: areaB.id, organisationId: hospital.id });
  assert.deepEqual([hospitalPrice.price.statedPaise, hospitalPrice.source.name], [81000, 'Hospitals']);
  const contract = await ok(call(owner, 'POST', '/pricing/lists', { code: 'cgh-contract', name: 'CGH rate contract', targetType: 'organisation', targetOrganisationId: hospital.id, includesGst: true }), 201);
  await ok(call(owner, 'PUT', `/pricing/lists/${contract.id}/lines`, { variantId: citrus.id, pricePaise: 80000 }));
  await ok(call(owner, 'PATCH', `/pricing/lists/${contract.id}`, { version: (await ok(call(owner, 'GET', `/pricing/lists/${contract.id}`))).version, status: 'active' }));
  hospitalPrice = await resolve({ variantId: citrus.id, nodeId: areaB.id, organisationId: hospital.id });
  assert.deepEqual([hospitalPrice.price.statedPaise, hospitalPrice.source.name], [80000, 'CGH rate contract'], 'the account’s own list beats the group, even from the platform');
  assert.deepEqual(hospitalPrice.candidates.map((c: Json) => c.listName), ['CGH rate contract', 'Hospitals', 'Retail Koramangala', 'Retail']);
  assert.match(hospitalPrice.steps.join(' '), /Buyer groups: Hospitals Bengaluru/);

  // ── quotes: price on request becomes a quote; a large discount needs a second person; an accepted quote wins ──
  const lavenderPrice = await resolve({ variantId: lavender.id, nodeId: areaB.id, organisationId: hospital.id });
  assert.deepEqual([lavenderPrice.priceOnRequest, lavenderPrice.source], [false, { type: 'list', id: retail.id, name: 'Retail', lineId: lavenderPrice.source.lineId, sellerId: null, sellerName: 'GETITALL', offerId: null }]);
  const quote = await ok(call(owner, 'POST', '/pricing/quotes', { title: 'Cleaning supplies for 2027', organisationId: hospital.id, nodeId: areaB.id }), 201);
  assert.match(quote.number, /^Q-\d+$/);
  const lines = await ok(call(owner, 'PUT', `/pricing/quotes/${quote.id}`, { version: quote.version, lines: [
    { variantId: citrus.id, description: 'Floor cleaner, citrus', quantity: 200, pricePaise: 68000 },
    { description: 'Delivery to both sites', quantity: 1, pricePaise: 50000, gstRateBp: 1800 },
  ] }));
  assert.deepEqual([lines.lines[0].listPricePaise, lines.maxDiscountBp], [80000, 1500], '15% below the contract price');
  assert.equal((await call(owner, 'PUT', `/pricing/quotes/${quote.id}`, { version: lines.version, lines: [{ variantId: citrus.id, description: 'x', quantity: 1, pricePaise: 150000 }] })).status, 400, 'quotes stay within MRP');
  const send = await ok(call(owner, 'POST', `/pricing/quotes/${quote.id}/send`));
  assert.equal(send.approvalRequired, true);
  assert.equal((await ok(call(owner, 'GET', `/pricing/quotes/${quote.id}`))).status, 'pending_approval');
  await ok(call(checker, 'POST', `/approvals/${send.approvalId}/approve`, {}));
  const accepted = await ok(call(owner, 'POST', `/pricing/quotes/${quote.id}/respond`, { decision: 'accept' }));
  assert.deepEqual([accepted.status, accepted.acceptedOption], ['accepted', 'single']);
  hospitalPrice = await resolve({ variantId: citrus.id, nodeId: areaB.id, organisationId: hospital.id, quantity: 200 });
  assert.deepEqual([hospitalPrice.source.type, hospitalPrice.price.statedPaise, hospitalPrice.price.totalGrossPaise], ['quote', 68000, 13600000]);

  // Good, better, best: the buyer picks one option.
  const gbb = await ok(call(owner, 'POST', '/pricing/quotes', { title: 'Deep cleaning options', organisationId: hospital.id, nodeId: areaB.id }), 201);
  const gbbLines = await ok(call(owner, 'PUT', `/pricing/quotes/${gbb.id}`, { version: gbb.version, lines: [
    { option: 'good', description: 'Basic', quantity: 1, pricePaise: 500000, gstRateBp: 1800 },
    { option: 'better', description: 'Standard', quantity: 1, pricePaise: 750000, gstRateBp: 1800 },
    { option: 'best', description: 'Premium', quantity: 1, pricePaise: 990000, gstRateBp: 1800 },
  ] }));
  assert.equal(gbbLines.maxDiscountBp, 0);
  assert.equal((await ok(call(owner, 'POST', `/pricing/quotes/${gbb.id}/send`))).status, 'sent', 'no discount, no approval');
  assert.equal((await call(owner, 'POST', `/pricing/quotes/${gbb.id}/respond`, { decision: 'accept' })).status, 400, 'choose an option');
  assert.equal((await ok(call(owner, 'POST', `/pricing/quotes/${gbb.id}/respond`, { decision: 'accept', option: 'better' }))).acceptedOption, 'better');

  // ── scope: a city operator reads prices but cannot change them; everything is audited ──
  const lead = await ok(call(owner, 'POST', '/identity/people', { name: 'City Lead', phone: '9200000003' }), 201);
  admin(['grant', '9200000003', 'city_manager', mys.id]);
  await ok(call(owner, 'PUT', `/identity/people/${lead.id}/login`, { loginId: 'city.lead', password: 'first passphrase 03' }));
  const leadToken = (await ok(password('city.lead', 'first passphrase 03'))).token;
  await ok(call(leadToken, 'POST', '/auth/password/change', { currentPassword: 'first passphrase 03', newPassword: 'city passphrase 003' }));
  assert.equal((await ok(call(leadToken, 'GET', '/pricing/lists'))).data.length, 5);
  assert.equal((await call(leadToken, 'PUT', `/pricing/lists/${retail.id}/lines`, { variantId: citrus.id, pricePaise: 71000 })).status, 403);
  assert.equal((await ok(call(leadToken, 'GET', '/accounts/organisations'))).data.length, 0, 'Bengaluru accounts are outside a Mysuru scope');
  const leadQuotes = await ok(call(leadToken, 'GET', '/pricing/quotes'));
  assert.equal(leadQuotes.data.length, 0, 'Bengaluru quotes are outside a Mysuru scope');
  assert.equal((await call(leadToken, 'GET', `/pricing/quotes/${quote.id}`)).status, 403);

  // ── guards found in review ──
  // A deep new volume break is a price change too.
  const sneaky = await ok(call(owner, 'PUT', `/pricing/lists/${retail.id}/lines`, { variantId: lavender.id, pricePaise: 95000, breaks: [{ minQty: 2, pricePaise: 100 }] }));
  assert.equal(sneaky.approvalRequired, true, 'a 99% cheaper break waits for a second person');
  // A rejected request no longer blocks a new one.
  await ok(call(checker, 'POST', `/approvals/${sneaky.approvalId}/reject`, { reason: 'typo' }));
  assert.equal((await ok(call(owner, 'PUT', `/pricing/lists/${retail.id}/lines`, { variantId: lavender.id, pricePaise: 94000 }))).approvalRequired, false);
  // The GST basis of a list with prices cannot flip under them.
  const retailNow = await ok(call(owner, 'GET', `/pricing/lists/${retail.id}`));
  assert.equal((await call(owner, 'PATCH', `/pricing/lists/${retail.id}`, { version: retailNow.version, includesGst: false })).status, 400);
  // Activation can be asked again after a rejection.
  const salon = await ok(call(owner, 'POST', '/accounts/organisations', { buyerType: 'business', type: 'salon', legalName: 'Glow Salon', homeNodeId: blr.id }), 201);
  await ok(call(owner, 'POST', `/accounts/organisations/${salon.id}/sites`, { name: 'Salon', address: '3 Lake Road, HSR', pincode: '560102', gstin: withGstinCheckDigit('29GLOWS1234F1Z') }), 201);
  const firstTry = await ok(call(owner, 'POST', `/accounts/organisations/${salon.id}/activate`, { note: 'seen' }));
  await ok(call(checker, 'POST', `/approvals/${firstTry.approvalId}/reject`, { reason: 'certificate unreadable' }));
  assert.equal((await ok(call(owner, 'GET', `/accounts/organisations/${salon.id}`))).approvalId, null);
  assert.equal((await ok(call(owner, 'POST', `/accounts/organisations/${salon.id}/activate`, { note: 'clear copy seen' }))).approvalRequired, true);
  // A variant removed from the listing cannot be priced or bought.
  const current = await ok(call(owner, 'GET', `/catalogue/items/${item.id}`));
  await ok(call(owner, 'PUT', `/catalogue/items/${item.id}/draft`, { draft: { ...current.live, variants: [current.live.variants.find((v: Json) => v.id === citrus.id)] } }));
  await ok(call(owner, 'POST', `/catalogue/items/${item.id}/submit`));
  const gone = await resolve({ variantId: lavender.id, nodeId: areaA.id });
  assert.equal(gone.available, false);
  assert.match(gone.reasons.join(' '), /removed from the listing/);
  assert.equal((await call(owner, 'PUT', `/pricing/lists/${retail.id}/lines`, { variantId: lavender.id, pricePaise: 90000 })).status, 400);

  const actions = (await ok(call(owner, 'GET', '/audit?limit=500'))).data.map((e: Json) => e.action);
  for (const action of ['pricing.list.created', 'pricing.line.changed', 'pricing.rule.created', 'pricing.quote.accepted', 'accounts.organisation.activated', 'accounts.site.added', 'accounts.group.member_added']) {
    assert.ok(actions.includes(action), `audit should hold ${action}`);
  }
});
