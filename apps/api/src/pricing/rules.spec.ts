/**
 * Unit tests of the pure pricing rules: ranking, volume breaks, quantities, GST in and out, rule rounding, GSTIN.
 * Must never: touch a database.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { applyAdjustment, breakProblems, divRound, gstinValid, quantityProblem, rank, unitPrice, withAndWithoutGst, withGstinCheckDigit } from './rules';

test('money stays in whole paise', () => {
  assert.equal(divRound(5, 2), 3);
  assert.equal(divRound(4, 3), 1);
  assert.deepEqual(withAndWithoutGst(11800, true, 1800), { gross: 11800, net: 10000 });
  assert.deepEqual(withAndWithoutGst(10000, false, 1800), { gross: 11800, net: 10000 });
  assert.deepEqual(withAndWithoutGst(90000, true, 1800), { gross: 90000, net: 76271 });
  assert.deepEqual(withAndWithoutGst(99, false, 500), { gross: 104, net: 99 });
  assert.deepEqual(withAndWithoutGst(5000, true, 0), { gross: 5000, net: 5000 });
});

test('volume breaks pick the last break reached and must go down as quantities go up', () => {
  const breaks = [{ minQty: 10, pricePaise: 9500 }, { minQty: 50, pricePaise: 9000 }];
  assert.deepEqual(unitPrice(10000, breaks, 1), { pricePaise: 10000, breakMinQty: null });
  assert.deepEqual(unitPrice(10000, breaks, 10), { pricePaise: 9500, breakMinQty: 10 });
  assert.deepEqual(unitPrice(10000, breaks, 49), { pricePaise: 9500, breakMinQty: 10 });
  assert.deepEqual(unitPrice(10000, breaks, 500), { pricePaise: 9000, breakMinQty: 50 });
  assert.deepEqual(breakProblems(10000, breaks), []);
  assert.equal(breakProblems(10000, [{ minQty: 10, pricePaise: 10500 }]).length, 1);
  assert.equal(breakProblems(10000, [{ minQty: 50, pricePaise: 9000 }, { minQty: 10, pricePaise: 8000 }]).length, 1);
  assert.equal(breakProblems(10000, [{ minQty: 1, pricePaise: 9000 }]).length, 2, 'starts at 2 and must go up from 1');
});

test('quantities respect minimum, maximum and step', () => {
  const rule = { minQty: 6, maxQty: 60, stepQty: 6 };
  assert.equal(quantityProblem(12, rule), null);
  assert.match(quantityProblem(5, rule)!, /smallest/);
  assert.match(quantityProblem(66, rule)!, /largest/);
  assert.match(quantityProblem(10, rule)!, /steps of 6/);
});

test('rules move prices by basis points and round to the rupee or a ₹…9 ending', () => {
  assert.equal(applyAdjustment(90000, -800, 'none'), 82800);
  assert.equal(applyAdjustment(90050, -800, 'rupee'), 82800);
  assert.equal(applyAdjustment(90000, -800, 'nine'), 82900);
  assert.equal(applyAdjustment(72000, -800, 'nine'), 65900, '₹662.40 → ₹659 (nearer than ₹669)');
  assert.equal(applyAdjustment(9300, 0, 'nine'), 8900, '₹93 → ₹89');
  assert.equal(applyAdjustment(9400, 0, 'nine'), 9900, '₹94 is halfway: ties go up');
  assert.equal(applyAdjustment(9700, 0, 'nine'), 9900, '₹97 → ₹99');
  assert.equal(applyAdjustment(10000, 500, 'none'), 10500);
  assert.equal(applyAdjustment(100, -9000, 'nine'), 900, 'never below ₹9 when rounding to …9');
});

test('the most specific list wins: account, group, buyer type, everyone; then narrower place; then newer', () => {
  const at = (s: string) => new Date(s);
  const lists = [
    { listId: 'e', listName: 'everyone', targetType: 'everyone' as const, placeDepth: 4, createdAt: at('2026-01-02') },
    { listId: 'b', listName: 'business', targetType: 'buyer_type' as const, placeDepth: 0, createdAt: at('2026-01-01') },
    { listId: 'g1', listName: 'group city', targetType: 'group' as const, placeDepth: 3, createdAt: at('2026-01-01') },
    { listId: 'g2', listName: 'group area', targetType: 'group' as const, placeDepth: 4, createdAt: at('2026-01-01') },
    { listId: 'g3', listName: 'group area newer', targetType: 'group' as const, placeDepth: 4, createdAt: at('2026-02-01') },
    { listId: 'o', listName: 'account', targetType: 'organisation' as const, placeDepth: 0, createdAt: at('2025-01-01') },
  ];
  assert.deepEqual(rank(lists).map((l) => l.listId), ['o', 'g3', 'g2', 'g1', 'b', 'e']);
  assert.deepEqual(rank([...lists].reverse()).map((l) => l.listId), ['o', 'g3', 'g2', 'g1', 'b', 'e'], 'input order does not matter');
});

test('GSTIN format and check digit', () => {
  assert.equal(gstinValid('27AAPFU0939F1ZV'), true, 'a published example');
  assert.equal(gstinValid('27AAPFU0939F1ZW'), false);
  assert.equal(gstinValid('27aapfu0939f1zv'), false);
  const made = withGstinCheckDigit('29ABCDE1234F1Z');
  assert.equal(made.length, 15);
  assert.equal(gstinValid(made), true);
});
