/**
 * Unit tests of the partner rules: coverage by place and pincode, documents in date, readiness to activate, and
 * which seller a buyer sees first.
 * Must never: depend on the database or the clock (dates are passed in).
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { chooseSeller, coverageDepth, documentProblem, readinessProblems, typeFits } from './rules';

test('partner types fit products or services', () => {
  assert.equal(typeFits(['distributor'], 'product'), true);
  assert.equal(typeFits(['distributor'], 'service'), false);
  assert.equal(typeFits(['professional'], 'service'), true);
  assert.equal(typeFits(['centre'], 'product'), true);
});

test('coverage: the place or a place above it; pincodes narrow an area', () => {
  const path = ['in', 'ka', 'blr', 'hsr'];
  assert.equal(coverageDepth([{ nodeId: 'blr', pincodes: [] }], path, ['560102']), 3);
  assert.equal(coverageDepth([{ nodeId: 'blr', pincodes: ['560102'] }], path, ['560102']), 4, 'a pincode match is closer than the whole city');
  assert.equal(coverageDepth([{ nodeId: 'blr', pincodes: ['560034'] }], path, ['560102']), null);
  assert.equal(coverageDepth([{ nodeId: 'mys', pincodes: [] }], path, ['560102']), null);
  assert.equal(coverageDepth([{ nodeId: 'blr', pincodes: ['560034'] }], ['in', 'ka', 'blr'], []), 4, 'a city-level question counts partial coverage');
});

test('documents count only when verified and in date', () => {
  const today = '2026-12-07';
  const doc = (status: string, expiresOn: string | null, categoryId: string | null = null) => ({ docType: 'fssai', categoryId, brandId: null, status, expiresOn });
  assert.equal(documentProblem([doc('verified', '2027-01-01')], 'fssai', today), null);
  assert.equal(documentProblem([doc('verified', '2026-12-07')], 'fssai', today), null, 'valid through its last day');
  assert.equal(documentProblem([doc('verified', '2026-12-06')], 'fssai', today), 'fssai expired on 2026-12-06');
  assert.equal(documentProblem([doc('pending', null)], 'fssai', today), 'fssai is waiting for verification');
  assert.equal(documentProblem([], 'drug_licence', today), 'no drug licence on file');
  assert.equal(documentProblem([doc('verified', null, 'other')], 'fssai', today, { categoryPath: ['grocery'] }), 'no fssai on file', 'a licence for another category does not count');
});

test('readiness lists every missing part', () => {
  const base = { businessStatus: 'verified', types: ['distributor'], taxIds: [{ kind: 'pan', status: 'verified' }, { kind: 'gstin', status: 'verified' }], bank: { status: 'verified' },
    documents: [], requiredDocs: { distributor: [] }, gstinTypes: ['supplier', 'distributor'], agreements: [{ partnerType: 'distributor', published: true, accepted: true }], coverageCount: 1 };
  assert.deepEqual(readinessProblems(base, '2026-12-07'), []);
  const problems = readinessProblems({ ...base, businessStatus: 'pending', taxIds: [{ kind: 'pan', status: 'verified' }], bank: { status: 'pending' }, requiredDocs: { distributor: ['trade_licence'] },
    agreements: [{ partnerType: 'distributor', published: false, accepted: false }], coverageCount: 0 }, '2026-12-07');
  assert.deepEqual(problems, [
    'Business details are not verified yet.', 'A verified GSTIN is needed for a distributor.', 'The bank account is waiting for verification.',
    'Document: no trade licence on file.', 'No agreement is published for distributor partners yet: publish one under Partner agreements.', 'Add at least one place the partner covers.',
  ]);
});

test('which seller comes first', () => {
  const since = new Date('2026-01-01');
  const sellers = [
    { sellerId: null, sellerName: 'GETITALL', grossPaise: 52000, depth: 0, since },
    { sellerId: 'a', sellerName: 'A', grossPaise: 50000, depth: 3, since },
    { sellerId: 'b', sellerName: 'B', grossPaise: 51000, depth: 4, since },
  ];
  assert.deepEqual(chooseSeller(sellers, 'lowest_price').order.map((s) => s.sellerName), ['A', 'B', 'GETITALL']);
  assert.deepEqual(chooseSeller(sellers, 'nearest').order.map((s) => s.sellerName), ['B', 'A', 'GETITALL']);
  assert.deepEqual(chooseSeller(sellers, 'own_stock_first').order.map((s) => s.sellerName), ['GETITALL', 'A', 'B']);
  assert.match(chooseSeller(sellers, 'best_rating').note, /Phase 5/);
  assert.deepEqual(chooseSeller([{ ...sellers[1], since: new Date('2026-02-01') }, { ...sellers[1], sellerId: 'c', sellerName: 'C' }], 'lowest_price').order.map((s) => s.sellerName), ['C', 'A'], 'a full tie goes to the older offer');
});
