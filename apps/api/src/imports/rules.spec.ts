/**
 * Bulk import rules, CSV reading and writing, and academy marking, without a database.
 * Must never: depend on a database.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { AttributeDef } from '../catalogue/content';
import { mark, questionProblems } from '../academy/academy.service';
import { parseCsv, toCsv } from './csv';
import { mergeDraft, percentToBp, readRows, rupeesToPaise, templateColumns } from './rules';

const attrs: AttributeDef[] = [
  { code: 'grain', name: 'Grain', type: 'choice', options: ['Long', 'Short'], required: true, variant: false },
  { code: 'organic', name: 'Organic', type: 'boolean', options: [], required: false, variant: false },
  { code: 'size_kg', name: 'Size', type: 'number', options: [], required: true, variant: true },
];

test('CSV: quotes, doubled quotes, CRLF, a byte order mark and blank lines', () => {
  const parsed = parseCsv('﻿Item_Code,Name\r\n"rice-1","Rice, ""long"" grain"\r\n\r\nrice-2,Plain\n');
  assert.equal(parsed.problem, null);
  assert.deepEqual(parsed.header, ['item_code', 'name']);
  assert.deepEqual(parsed.rows, [['rice-1', 'Rice, "long" grain'], ['rice-2', 'Plain']]);
  assert.match(parseCsv('a,b\n"open,1\n').problem ?? '', /never closed/);
  assert.match(parseCsv(' \n').problem ?? '', /empty/);
});

test('CSV writing quotes where needed and neutralises formulas', () => {
  const text = toCsv(['a', 'b'], [['x,y', '=SUM(A1)'], ['-5', 'say "hi"']]);
  assert.equal(text, 'a,b\r\n"x,y",\'=SUM(A1)\r\n-5,"say ""hi"""\r\n');
  assert.deepEqual(parseCsv(text).rows[0], ['x,y', "'=SUM(A1)"]);
});

test('money and rates are read digit by digit', () => {
  assert.equal(rupeesToPaise('199'), 19900);
  assert.equal(rupeesToPaise('199.5'), 19950);
  assert.equal(rupeesToPaise('₹1,299.05'), 129905);
  assert.equal(rupeesToPaise('12.345'), null);
  assert.equal(rupeesToPaise('-1'), null);
  assert.equal(percentToBp('18'), 1800);
  assert.equal(percentToBp('0.25'), 25);
  assert.equal(percentToBp('5%'), 500);
  assert.equal(percentToBp('29'), null);
});

test('the template lists base columns and attributes', () => {
  const columns = templateColumns(attrs);
  assert.equal(columns[0], 'item_code');
  assert.deepEqual(columns.slice(-3), ['attr_grain', 'attr_organic', 'attr_size_kg']);
});

test('rows are checked cell by cell and grouped by item code', () => {
  const header = ['item_code', 'name', 'variant_code', 'mrp_rupees', 'gst_rate_pct', 'attr_grain', 'attr_organic', 'attr_size_kg'];
  const rows = [
    ['rice-1', 'Rice', '1kg', '120', '5', 'long', 'yes', '1'],
    ['rice-1', '', '5kg', '560.50', '', '', '', '5'],
    ['rice-1', 'Other name', '10kg', '1000', '', '', '', '10'],
    ['rice-2', 'Rice two', '1kg', 'abc', '40', 'medium', 'maybe', 'x'],
    ['Bad Code', 'x', '1kg', '1', '', '', '', '1'],
    ['rice-1', '', '5kg', '1', '', '', '', '5'],
  ];
  const { groups, errors, headerProblems } = readRows(header, rows, attrs);
  assert.deepEqual(headerProblems, []);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].rows, [1, 2]);
  assert.deepEqual(groups[0].attributes, { grain: 'Long', organic: true });
  assert.deepEqual(groups[0].variants.map((v) => [v.code, v.mrpPaise, v.attributes.size_kg]), [['1kg', 12000, 1], ['5kg', 56050, 5]]);
  assert.match(errors.get(3)!.join(' '), /differ from the item's first row \(row 1\): name/);
  const four = errors.get(4)!.join(' ');
  for (const pattern of [/mrp_rupees/, /gst_rate_pct/, /attr_grain: Grain must be one of Long, Short/, /attr_organic: Organic must be yes or no/, /attr_size_kg: Size must be a number/]) assert.match(four, pattern);
  assert.match(errors.get(5)!.join(' '), /item_code must be/);
  assert.match(errors.get(6)!.join(' '), /appears twice/);
});

test('an unknown or missing column stops the file', () => {
  assert.match(readRows(['item_code', 'variant_code', 'colour'], [], attrs).headerProblems.join(' '), /Unknown column: colour/);
  assert.match(readRows(['item_code', 'name'], [], attrs).headerProblems.join(' '), /variant_code is required/);
});

test('merging keeps what the file leaves blank, keeps variant ids and packs, and adds new variants', () => {
  const header = ['item_code', 'variant_code', 'variant_name', 'mrp_rupees', 'attr_size_kg'];
  const base = mergeDraft(null, readRows(header, [['rice-1', '1kg', 'One kilo', '120', '1']], attrs).groups[0], null).draft;
  base.name = 'Rice';
  const before = JSON.parse(JSON.stringify(base));
  const { draft, variantRows } = mergeDraft(base, readRows(header, [['rice-1', '1kg', '', '125', ''], ['rice-1', '2kg', 'Two kilo', '230', '2']], attrs).groups[0], undefined);
  assert.equal(draft.name, 'Rice');
  assert.equal(draft.variants.length, 2);
  assert.deepEqual([draft.variants[0].id, draft.variants[0].packs[0].id, draft.variants[0].name, draft.variants[0].mrpPaise], [before.variants[0].id, before.variants[0].packs[0].id, 'One kilo', 12500]);
  assert.equal(draft.variants[1].packs.length, 1, 'a new product variant gets a single pack');
  assert.deepEqual([...variantRows.entries()], [[0, 1], [1, 2]]);
});

test('academy marking rounds down and test questions are checked', () => {
  const qs = [{ text: 'a', options: ['x', 'y'], answer: 1 }, { text: 'b', options: ['x', 'y'], answer: 0 }, { text: 'c', options: ['x', 'y', 'z'], answer: 2 }];
  assert.equal(mark(qs, [1, 0, 2]), 100);
  assert.equal(mark(qs, [1, 0, 0]), 66);
  assert.equal(mark(qs, []), 0);
  assert.deepEqual(questionProblems(qs), []);
  assert.match(questionProblems([{ text: '', options: ['x'], answer: 0 }]).join(' '), /no text.*2 to 8 options/);
  assert.match(questionProblems([{ text: 'q', options: ['x', 'y'], answer: 2 }]).join(' '), /right answer/);
});
