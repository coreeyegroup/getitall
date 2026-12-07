/**
 * Catalogue content and availability rules without a database. Must never: depend on a database.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { decide, type Switch } from './availability';
import { normaliseDraft, publishProblems, type AttributeDef, type CategoryFacts } from './content';

const packaged: CategoryFacts = { kind: 'product', hsnSac: '8509', gstRateBp: 1800, packagedGoods: true, buyerTypes: ['retail', 'business', 'institution'] };
const attrs: AttributeDef[] = [
  { code: 'warranty_years', name: 'Warranty', type: 'number', options: [], required: true, variant: false },
  { code: 'colour', name: 'Colour', type: 'choice', options: ['black', 'white'], required: true, variant: true },
];
const known = { skills: new Set(['ac-technician']), variantIds: new Set<string>() };

test('a draft keeps ids, drops unknown fields, and gives products a single pack', () => {
  const { draft, problems } = normaliseDraft('product', { name: ' Mixer ', extra: 'dropped', variants: [{ code: 'black', name: 'Black' }] });
  assert.deepEqual(problems, []);
  assert.equal(draft.name, 'Mixer');
  assert.equal((draft as unknown as Record<string, unknown>).extra, undefined);
  assert.match(draft.variants[0].id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(draft.variants[0].packs.map((p) => [p.code, p.units]), [['single', 1]]);
  const again = normaliseDraft('product', draft).draft;
  assert.equal(again.variants[0].id, draft.variants[0].id, 'ids survive a round trip');
});

test('money must be whole paise and values must fit their type', () => {
  const { problems } = normaliseDraft('product', { variants: [{ code: 'a', name: 'A', mrpPaise: 10.5, netQuantity: 'lots' }], media: [{ url: 'http://insecure' }] });
  assert.deepEqual(problems.map((p) => p.field).sort(), ['variants[0].mrpPaise', 'variants[0].netQuantity', 'media[0].url'].sort());
});

test('packaged goods need MRP, net quantity, maker, address, origin and customer care', () => {
  const { draft } = normaliseDraft('product', { name: 'Mixer', attributes: { warranty_years: 2 }, variants: [{ code: 'b', name: 'Black', attributes: { colour: 'red' } }] });
  const fields = publishProblems('product', draft, packaged, attrs, known).map((p) => p.field);
  for (const f of ['variants[0].mrpPaise', 'variants[0].netQuantity', 'variants[0].attributes.colour', 'legal.manufacturer', 'legal.manufacturerAddress', 'legal.countryOfOrigin', 'legal.customerCare']) {
    assert.ok(fields.includes(f), `${f} in ${fields}`);
  }
  const complete = normaliseDraft('product', {
    ...draft, legal: { manufacturer: 'M', manufacturerAddress: 'A', countryOfOrigin: 'India', customerCare: 'C' },
    variants: [{ ...draft.variants[0], attributes: { colour: 'black' }, mrpPaise: 100, netQuantity: '1', netUnit: 'piece' }],
  }).draft;
  assert.deepEqual(publishProblems('product', complete, packaged, attrs, known), []);
  assert.ok(publishProblems('product', complete, { ...packaged, hsnSac: null }, attrs, known).some((p) => p.field === 'hsnSac'));
  assert.ok(publishProblems('service', complete, packaged, attrs, known).some((p) => p.field === 'categoryId'));
});

test('services need option durations, a pricing method and known skills and parts', () => {
  const service: CategoryFacts = { kind: 'service', hsnSac: '998719', gstRateBp: 1800, packagedGoods: false, buyerTypes: ['retail'] };
  const { draft } = normaliseDraft('service', { name: 'AC service', variants: [{ code: '1t', name: '1 ton' }], service: { skills: ['plumber'], parts: [{ variantId: '0190f000-0000-7000-8000-00000000abcd' }] } });
  const fields = publishProblems('service', draft, service, [], known).map((p) => p.field);
  assert.deepEqual(fields.sort(), ['service.parts[0].variantId', 'service.pricingMethod', 'service.skills', 'variants[0].durationMinutes'].sort());
  assert.equal(draft.variants[0].packs.length, 0, 'services have no packs');
});

const at = (iso: string) => new Date(iso);
const sw = (subjectId: string, nodeId: string | null, kind: Switch['kind'], extra: Partial<Switch> = {}): Switch =>
  ({ subjectId, nodeId, kind, buyerTypes: null, validFrom: null, validTo: null, createdAt: at('2026-01-01'), ...extra });

test('availability: off until switched on; the most specific place decides; off anywhere wins', () => {
  const chain = [{ id: 'home', type: 'category' as const, name: 'Home' }, { id: 'mixer', type: 'item' as const, name: 'Mixer' }];
  const hsr = ['IN', 'KA', 'BLR', 'HSR'];
  assert.equal(decide(chain, hsr, []).available, false);
  assert.equal(decide(chain, hsr, [sw('home', 'BLR', 'on')]).available, true);
  assert.equal(decide(chain, hsr, [sw('home', 'BLR', 'on'), sw('home', 'HSR', 'off')]).available, false, 'the area beats the city');
  assert.equal(decide(chain, hsr, [sw('home', null, 'on'), sw('mixer', 'KA', 'off')]).available, false, 'off on the item wins');
  assert.equal(decide(chain, hsr, [sw('home', 'BLR', 'on'), sw('home', 'BLR', 'inherit', { createdAt: at('2026-02-01') })]).available, false, 'the latest switch at a place counts');
  const narrow = decide(chain, hsr, [sw('home', 'BLR', 'on', { buyerTypes: ['retail', 'business'] }), sw('mixer', 'HSR', 'on', { buyerTypes: ['business'] })]);
  assert.deepEqual(narrow.buyerTypes, ['business']);
  const later = decide(chain, hsr, [sw('home', 'BLR', 'on', { validFrom: at('2030-01-01') })], at('2027-01-01'));
  assert.equal(later.available, false, 'not before its start');
  const ended = decide(chain, hsr, [sw('home', 'BLR', 'on', { validTo: at('2027-01-01') })], at('2027-06-01'));
  assert.equal(ended.available, false, 'not after its end');
});
