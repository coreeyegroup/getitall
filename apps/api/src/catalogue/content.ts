/**
 * Catalogue content rules: the shape of a product or service draft, and what it needs before it can be published.
 *
 * Why it exists: one place decides what a complete listing is (required attributes, legal metrology fields for
 *   packaged goods, tax codes, variants, packs, service details), so the console, bulk upload (0.25.0) and partner
 *   submissions (0.24.0) are held to the same rule, and the rule can be tested without a database.
 * Purpose: `normaliseDraft` reads an untrusted draft into a typed one (unknown fields dropped, ids given to new
 *   variants, packs and add-ons so prices and offers can point at them); `publishProblems` lists everything that stops
 *   it from going live.
 * Must never: hold money as a floating-point number (paise are integers), accept an attribute value outside its
 *   type or options, or let a packaged product go live without MRP, net quantity, maker and country of origin.
 * Dependencies: @getitall/db (uuidv7). Consumers: catalogue.service, tests.
 */
import { uuidv7 } from '@getitall/db';

export const BUYER_TYPES = ['retail', 'business', 'institution'] as const;
export type BuyerType = (typeof BUYER_TYPES)[number];
export const UNITS = ['piece', 'kg', 'g', 'l', 'ml', 'm', 'cm', 'set', 'pair', 'box', 'pack', 'sqft', 'sqm', 'hour', 'visit', 'room'] as const;
export const PRICING_METHODS = ['fixed', 'rate', 'inspect_quote', 'per_unit'] as const;
export const ATTRIBUTE_TYPES = ['text', 'number', 'choice', 'boolean', 'date'] as const;

export interface Problem { field: string; message: string }

export interface Pack { id: string; code: string; name: string; units: number; buyerTypes: BuyerType[]; minQty: number; maxQty: number | null; stepQty: number }
export interface Variant {
  id: string; code: string; name: string; attributes: Record<string, unknown>; barcode: string | null; mrpPaise: number | null;
  netQuantity: string | null; netUnit: string | null; weightGrams: number | null; lengthMm: number | null; widthMm: number | null;
  heightMm: number | null; durationMinutes: number | null; packs: Pack[];
}
export interface Addon { id: string; code: string; name: string; durationMinutes: number | null; partVariantId: string | null }
export interface ServiceDetails {
  pricingMethod: (typeof PRICING_METHODS)[number] | null; unit: string | null; inclusions: string[]; exclusions: string[];
  warrantyDays: number | null; cancellationHours: number | null; skills: string[]; checklist: string[]; crewSize: number;
  equipment: string[]; parts: Array<{ variantId: string; quantity: number }>;
}
export interface Legal {
  manufacturer: string | null; manufacturerAddress: string | null; packer: string | null; importer: string | null;
  countryOfOrigin: string | null; customerCare: string | null; bestBeforeMonths: number | null;
}
export interface Draft {
  name: string; description: string; brandId: string | null; hsnSac: string | null; gstRateBp: number | null;
  attributes: Record<string, unknown>; media: Array<{ url: string; alt: string }>; legal: Legal; variants: Variant[];
  service: ServiceDetails | null; addons: Addon[];
}

export interface AttributeDef { code: string; name: string; type: (typeof ATTRIBUTE_TYPES)[number]; options: string[]; required: boolean; variant: boolean }
export interface CategoryFacts { kind: 'product' | 'service' | 'both'; hsnSac: string | null; gstRateBp: number | null; packagedGoods: boolean; buyerTypes: BuyerType[] }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const HSN = /^[0-9]{4,8}$/;
const BARCODE = /^[0-9]{8,14}$/;
const QUANTITY = /^\d{1,9}(\.\d{1,3})?$/;

/** Reads fields from an untrusted object, collecting every problem with its path. */
class Reader {
  constructor(readonly problems: Problem[], private readonly at: string, private readonly source: Record<string, unknown>) {}
  static of(problems: Problem[], at: string, value: unknown): Reader {
    const ok = value && typeof value === 'object' && !Array.isArray(value);
    if (value !== undefined && value !== null && !ok) problems.push({ field: at || 'draft', message: 'must be an object' });
    return new Reader(problems, at, ok ? (value as Record<string, unknown>) : {});
  }
  private path(field: string) { return this.at ? `${this.at}.${field}` : field; }
  private fail(field: string, message: string) { this.problems.push({ field: this.path(field), message }); return null; }
  raw(field: string) { return this.source[field]; }
  text(field: string, max: number, pattern?: RegExp): string | null {
    const v = this.source[field];
    if (v === undefined || v === null || v === '') return null;
    if (typeof v !== 'string') return this.fail(field, 'must be text');
    const t = v.trim();
    if (t.length > max) return this.fail(field, `must be at most ${max} characters`);
    if (pattern && !pattern.test(t)) return this.fail(field, 'has the wrong format');
    return t;
  }
  int(field: string, min: number, max: number): number | null {
    const v = this.source[field];
    if (v === undefined || v === null || v === '') return null;
    const n = typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v;
    if (typeof n !== 'number' || !Number.isSafeInteger(n)) return this.fail(field, 'must be a whole number');
    if (n < min || n > max) return this.fail(field, `must be from ${min} to ${max}`);
    return n;
  }
  texts(field: string, maxItems: number, maxLength: number): string[] {
    const v = this.source[field];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) { this.fail(field, 'must be a list of text values'); return []; }
    const items = (v as string[]).map((x) => x.trim()).filter(Boolean);
    if (items.length > maxItems) { this.fail(field, `may hold at most ${maxItems} values`); return []; }
    if (items.some((x) => x.length > maxLength)) { this.fail(field, `values must be at most ${maxLength} characters`); return []; }
    return items;
  }
  list(field: string, maxItems: number): unknown[] {
    const v = this.source[field];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) { this.fail(field, 'must be a list'); return []; }
    if (v.length > maxItems) { this.fail(field, `may hold at most ${maxItems} entries`); return []; }
    return v;
  }
  id(field: string): string { return this.text(field, 36, UUID) ?? uuidv7(); }
  oneOf<T extends string>(field: string, options: readonly T[]): T | null {
    const v = this.text(field, 40);
    if (v === null) return null;
    return (options as readonly string[]).includes(v) ? (v as T) : this.fail(field, `must be one of ${options.join(', ')}`);
  }
  child(field: string, value: unknown) { return Reader.of(this.problems, this.path(field), value); }
}

function plainValues(problems: Problem[], at: string, value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) { problems.push({ field: at, message: 'must be an object of attribute values' }); return {}; }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(k)) { problems.push({ field: `${at}.${k}`, message: 'is not an attribute code' }); continue; }
    if (v === null || v === '') continue;
    if (!['string', 'number', 'boolean'].includes(typeof v) || (typeof v === 'string' && v.length > 500)) { problems.push({ field: `${at}.${k}`, message: 'must be short text, a number or true/false' }); continue; }
    out[k] = typeof v === 'string' ? v.trim() : v;
  }
  return out;
}

/** Reads a draft. Shape problems are returned; completeness is checked only at publish (publishProblems). */
export function normaliseDraft(kind: 'product' | 'service', raw: unknown): { draft: Draft; problems: Problem[] } {
  const problems: Problem[] = [];
  const r = Reader.of(problems, '', raw);
  const legal = r.child('legal', r.raw('legal'));
  const variants = r.list('variants', 200).map((value, i) => {
    const v = r.child(`variants[${i}]`, value);
    const packs = v.list('packs', 20).map((pv, j) => {
      const p = v.child(`packs[${j}]`, pv);
      const buyerTypes = p.texts('buyerTypes', 3, 20).filter((t): t is BuyerType => (BUYER_TYPES as readonly string[]).includes(t));
      return {
        id: p.id('id'), code: p.text('code', 40, CODE) ?? (j === 0 ? 'single' : `pack-${j + 1}`), name: p.text('name', 80) ?? 'Single',
        units: p.int('units', 1, 100000) ?? 1, buyerTypes: buyerTypes.length ? buyerTypes : [...BUYER_TYPES],
        minQty: p.int('minQty', 1, 1000000) ?? 1, maxQty: p.int('maxQty', 1, 1000000), stepQty: p.int('stepQty', 1, 100000) ?? 1,
      };
    });
    const netQuantity = v.text('netQuantity', 13, QUANTITY);
    return {
      id: v.id('id'), code: v.text('code', 80, CODE) ?? `v${i + 1}`, name: v.text('name', 120) ?? '', attributes: plainValues(problems, `variants[${i}].attributes`, v.raw('attributes')),
      barcode: v.text('barcode', 14, BARCODE), mrpPaise: v.int('mrpPaise', 0, 10_000_000_000), netQuantity, netUnit: v.oneOf('netUnit', UNITS),
      weightGrams: v.int('weightGrams', 1, 10_000_000), lengthMm: v.int('lengthMm', 1, 100_000), widthMm: v.int('widthMm', 1, 100_000), heightMm: v.int('heightMm', 1, 100_000),
      durationMinutes: v.int('durationMinutes', 1, 10080),
      // A product is always sold in at least one pack; a single unit unless said otherwise.
      packs: kind === 'product' && packs.length === 0 ? [{ id: uuidv7(), code: 'single', name: 'Single', units: 1, buyerTypes: [...BUYER_TYPES], minQty: 1, maxQty: null, stepQty: 1 }] : kind === 'product' ? packs : [],
    };
  });
  let service: ServiceDetails | null = null;
  if (kind === 'service') {
    const s = r.child('service', r.raw('service'));
    service = {
      pricingMethod: s.oneOf('pricingMethod', PRICING_METHODS), unit: s.oneOf('unit', UNITS), inclusions: s.texts('inclusions', 50, 300), exclusions: s.texts('exclusions', 50, 300),
      warrantyDays: s.int('warrantyDays', 0, 3650), cancellationHours: s.int('cancellationHours', 0, 720), skills: s.texts('skills', 20, 60),
      checklist: s.texts('checklist', 50, 300), crewSize: s.int('crewSize', 1, 50) ?? 1, equipment: s.texts('equipment', 30, 120),
      parts: s.list('parts', 50).map((pv, j) => {
        const p = s.child(`parts[${j}]`, pv);
        return { variantId: p.text('variantId', 36, UUID) ?? '', quantity: p.int('quantity', 1, 10000) ?? 1 };
      }),
    };
  }
  const addons = kind === 'service' ? r.list('addons', 50).map((value, i) => {
    const a = r.child(`addons[${i}]`, value);
    return { id: a.id('id'), code: a.text('code', 80, CODE) ?? `addon-${i + 1}`, name: a.text('name', 120) ?? '', durationMinutes: a.int('durationMinutes', 0, 10080), partVariantId: a.text('partVariantId', 36, UUID) };
  }) : [];
  const media = r.list('media', 20).map((value, i) => {
    const m = r.child(`media[${i}]`, value);
    return { url: m.text('url', 1000, /^https:\/\/[^\s]+$/) ?? '', alt: m.text('alt', 200) ?? '' };
  }).filter((m) => m.url);
  const draft: Draft = {
    name: r.text('name', 200) ?? '', description: r.text('description', 5000) ?? '', brandId: kind === 'product' ? r.text('brandId', 36, UUID) : null,
    hsnSac: r.text('hsnSac', 8, HSN), gstRateBp: r.int('gstRateBp', 0, 2800), attributes: plainValues(problems, 'attributes', r.raw('attributes')), media,
    legal: {
      manufacturer: legal.text('manufacturer', 200), manufacturerAddress: legal.text('manufacturerAddress', 500), packer: legal.text('packer', 300),
      importer: legal.text('importer', 300), countryOfOrigin: legal.text('countryOfOrigin', 60), customerCare: legal.text('customerCare', 300),
      bestBeforeMonths: legal.int('bestBeforeMonths', 1, 600),
    },
    variants, service, addons,
  };
  return { draft, problems };
}

function valueProblem(def: AttributeDef, value: unknown): string | null {
  switch (def.type) {
    case 'text': return typeof value === 'string' ? null : 'must be text';
    case 'number': return typeof value === 'number' && Number.isFinite(value) ? null : 'must be a number';
    case 'boolean': return typeof value === 'boolean' ? null : 'must be true or false';
    case 'date': return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? null : 'must be a date (YYYY-MM-DD)';
    case 'choice': return typeof value === 'string' && def.options.includes(value) ? null : `must be one of ${def.options.join(', ')}`;
  }
}

function duplicates(values: string[]): string[] {
  return values.filter((v, i) => values.indexOf(v) !== i);
}

/**
 * Everything that stops a draft from going live. `skills` and `variantIds` are the codes and ids that exist, so a
 * service cannot require an unknown skill or use a part that is not in the catalogue.
 */
export function publishProblems(kind: 'product' | 'service', draft: Draft, category: CategoryFacts, attributes: AttributeDef[], known: { skills: Set<string>; variantIds: Set<string> }): Problem[] {
  const problems: Problem[] = [];
  const need = (ok: unknown, field: string, message = 'is required') => { if (!ok) problems.push({ field, message }); };
  if (category.kind !== 'both' && category.kind !== kind) problems.push({ field: 'categoryId', message: `is a ${category.kind} category` });
  need(draft.name, 'name');
  need(draft.hsnSac ?? category.hsnSac, 'hsnSac', `is required (an ${kind === 'product' ? 'HSN' : 'SAC'} code, here or on the category)`);
  need((draft.gstRateBp ?? category.gstRateBp) !== null, 'gstRateBp', 'is required (here or on the category)');
  const itemAttributes = attributes.filter((a) => !a.variant);
  const variantAttributes = attributes.filter((a) => a.variant);
  for (const def of itemAttributes) {
    const value = draft.attributes[def.code];
    if (value === undefined) { if (def.required) problems.push({ field: `attributes.${def.code}`, message: `${def.name} is required` }); continue; }
    const problem = valueProblem(def, value);
    if (problem) problems.push({ field: `attributes.${def.code}`, message: `${def.name} ${problem}` });
  }
  for (const code of Object.keys(draft.attributes)) {
    if (!itemAttributes.some((a) => a.code === code)) problems.push({ field: `attributes.${code}`, message: 'is not an attribute of this category (or belongs on each variant)' });
  }
  need(draft.variants.length, 'variants', kind === 'product' ? 'needs at least one variant' : 'needs at least one option');
  for (const code of duplicates(draft.variants.map((v) => v.code))) problems.push({ field: 'variants', message: `code ${code} is used twice` });
  draft.variants.forEach((v, i) => {
    const at = `variants[${i}]`;
    need(v.name, `${at}.name`);
    for (const def of variantAttributes) {
      const value = v.attributes[def.code];
      if (value === undefined) { if (def.required) problems.push({ field: `${at}.attributes.${def.code}`, message: `${def.name} is required` }); continue; }
      const problem = valueProblem(def, value);
      if (problem) problems.push({ field: `${at}.attributes.${def.code}`, message: `${def.name} ${problem}` });
    }
    for (const code of Object.keys(v.attributes)) {
      if (!variantAttributes.some((a) => a.code === code)) problems.push({ field: `${at}.attributes.${code}`, message: 'is not a variant attribute of this category' });
    }
    if (kind === 'product' && category.packagedGoods) {
      need(v.mrpPaise !== null, `${at}.mrpPaise`, 'MRP is required for packaged goods');
      need(v.netQuantity && v.netUnit, `${at}.netQuantity`, 'net quantity and unit are required for packaged goods');
    }
    if (kind === 'service') need(v.durationMinutes, `${at}.durationMinutes`, 'is required for a service option');
    for (const code of duplicates(v.packs.map((p) => p.code))) problems.push({ field: `${at}.packs`, message: `code ${code} is used twice` });
    v.packs.forEach((p, j) => {
      if (p.maxQty !== null && p.maxQty < p.minQty) problems.push({ field: `${at}.packs[${j}].maxQty`, message: 'must be at least the minimum quantity' });
      if (!p.buyerTypes.some((t) => category.buyerTypes.includes(t))) problems.push({ field: `${at}.packs[${j}].buyerTypes`, message: `none of these buyer types may buy in this category (${category.buyerTypes.join(', ')})` });
    });
  });
  if (kind === 'product' && category.packagedGoods) {
    need(draft.legal.manufacturer, 'legal.manufacturer', 'manufacturer, packer or importer name is required for packaged goods');
    need(draft.legal.manufacturerAddress, 'legal.manufacturerAddress', 'their address is required for packaged goods');
    need(draft.legal.countryOfOrigin, 'legal.countryOfOrigin', 'country of origin is required for packaged goods');
    need(draft.legal.customerCare, 'legal.customerCare', 'customer care contact is required for packaged goods');
  }
  if (kind === 'service' && draft.service) {
    need(draft.service.pricingMethod, 'service.pricingMethod');
    if (draft.service.pricingMethod === 'per_unit') need(draft.service.unit, 'service.unit', 'is required when priced per unit');
    for (const skill of draft.service.skills) if (!known.skills.has(skill)) problems.push({ field: 'service.skills', message: `no active skill ${skill}` });
    draft.service.parts.forEach((p, j) => { if (!known.variantIds.has(p.variantId)) problems.push({ field: `service.parts[${j}].variantId`, message: 'is not an active product variant' }); });
    for (const code of duplicates(draft.addons.map((a) => a.code))) problems.push({ field: 'addons', message: `code ${code} is used twice` });
    draft.addons.forEach((a, j) => {
      need(a.name, `addons[${j}].name`);
      if (a.partVariantId && !known.variantIds.has(a.partVariantId)) problems.push({ field: `addons[${j}].partVariantId`, message: 'is not an active product variant' });
    });
  }
  return problems;
}
