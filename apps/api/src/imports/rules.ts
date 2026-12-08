/**
 * Bulk import rules for products: the columns of a file, how each cell is read, how rows group into items, and how a
 *   group becomes a complete draft on top of what is live.
 *
 * Why it exists: "bulk upload: a spreadsheet template per category; a dry run shows every error by row before anything
 *   changes; import adds or updates in one batch; a batch can be reverted" (Phase 2 specification, "Catalogue"). Pure
 *   functions keep the rule testable without a database and identical between the dry run and the import.
 * Purpose: `templateColumns` lists a category's columns (attributes as attr_<code>); `readRows` checks every cell and
 *   groups rows by item_code (one row per variant); `mergeDraft` lays a group over the live listing: a blank cell keeps
 *   the current value, a known variant code updates that variant (its ids and packs kept), a new code adds one,
 *   variants not in the file stay as they are.
 * Must never: read money or a rate as a floating-point number (rupees and percents are read digit by digit), accept a
 *   column it does not know (a typo would be dropped silently), or remove a variant because it is missing from a file.
 * Dependencies: ../catalogue/content (types, normaliseDraft). Consumers: imports.service, tests.
 */
import { normaliseDraft, UNITS, type AttributeDef, type Draft } from '../catalogue/content';

export const BASE_COLUMNS = [
  'item_code', 'name', 'description', 'brand_code', 'hsn', 'gst_rate_pct', 'variant_code', 'variant_name', 'mrp_rupees', 'barcode', 'net_quantity', 'net_unit',
  'weight_grams', 'manufacturer', 'manufacturer_address', 'packer', 'importer', 'country_of_origin', 'customer_care', 'best_before_months',
] as const;
const ITEM_CODE = /^[a-z0-9][a-z0-9-]{1,79}$/;
const VARIANT_CODE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const BRAND_CODE = /^[a-z0-9][a-z0-9-]{1,59}$/;

const COLUMN_OF: Record<string, string> = {
  brandCode: 'brand_code', hsnSac: 'hsn', gstRateBp: 'gst_rate_pct', manufacturerAddress: 'manufacturer_address', countryOfOrigin: 'country_of_origin',
  customerCare: 'customer_care', bestBeforeMonths: 'best_before_months',
};

export interface VariantPatch { rowNo: number; code: string; name?: string; mrpPaise?: number; barcode?: string; netQuantity?: string; netUnit?: string; weightGrams?: number; attributes: Record<string, unknown> }
export interface ItemGroup {
  code: string; rows: number[];
  item: { name?: string; description?: string; brandCode?: string; hsnSac?: string; gstRateBp?: number };
  legal: Record<string, string | number>; attributes: Record<string, unknown>; variants: VariantPatch[];
}

export function templateColumns(attributes: readonly AttributeDef[]): string[] {
  return [...BASE_COLUMNS, ...attributes.map((a) => `attr_${a.code}`)];
}

/** Rupees as typed ("199", "199.5", "1,299.00") to paise, without floating point. */
export function rupeesToPaise(text: string): number | null {
  const t = text.replaceAll(',', '').replace(/^₹\s*/, '');
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

/** A GST percent ("18", "0.25", "5%") to basis points. */
export function percentToBp(text: string): number | null {
  const m = /^(\d{1,2})(?:\.(\d{1,2}))?%?$/.exec(text);
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return bp <= 2800 ? bp : null;
}

function attributeValue(def: AttributeDef, text: string): { value?: unknown; problem?: string } {
  switch (def.type) {
    case 'number': return /^-?\d{1,12}(\.\d{1,6})?$/.test(text) ? { value: Number(text) } : { problem: `${def.name} must be a number` };
    case 'boolean': {
      const t = text.toLowerCase();
      if (['yes', 'true', 'y', '1'].includes(t)) return { value: true };
      if (['no', 'false', 'n', '0'].includes(t)) return { value: false };
      return { problem: `${def.name} must be yes or no` };
    }
    case 'date': return /^\d{4}-\d{2}-\d{2}$/.test(text) ? { value: text } : { problem: `${def.name} must be a date (YYYY-MM-DD)` };
    case 'choice': {
      const option = def.options.find((o) => o.toLowerCase() === text.toLowerCase());
      return option ? { value: option } : { problem: `${def.name} must be one of ${def.options.join(', ')}` };
    }
    default: return text.length <= 500 ? { value: text } : { problem: `${def.name} must be at most 500 characters` };
  }
}

/** Checks the header and every cell; groups rows by item code. Row numbers start at 1 for the first data row. */
export function readRows(header: readonly string[], rows: ReadonlyArray<ReadonlyArray<string>>, attributes: readonly AttributeDef[]) {
  const known = new Set(templateColumns(attributes));
  const headerProblems: string[] = [];
  const unknown = header.filter((h) => !known.has(h));
  if (unknown.length) headerProblems.push(`Unknown column${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}. Download the category's template for the right columns.`);
  const twice = header.filter((h, i) => header.indexOf(h) !== i);
  if (twice.length) headerProblems.push(`Column${twice.length > 1 ? 's' : ''} used twice: ${[...new Set(twice)].join(', ')}.`);
  for (const need of ['item_code', 'variant_code']) if (!header.includes(need)) headerProblems.push(`The column ${need} is required.`);
  const errors = new Map<number, string[]>();
  const groups = new Map<string, ItemGroup>();
  if (headerProblems.length) return { groups: [] as ItemGroup[], errors, headerProblems };
  const defs = new Map(attributes.map((a) => [`attr_${a.code}`, a]));
  rows.forEach((cells, index) => {
    const rowNo = index + 1;
    const problems: string[] = [];
    if (cells.length > header.length && cells.slice(header.length).some((c) => c !== '')) problems.push('The row has more cells than the header.');
    const cell = (column: string) => cells[header.indexOf(column)]?.trim() ?? '';
    const code = cell('item_code').toLowerCase();
    const variantCode = cell('variant_code').toLowerCase();
    if (!ITEM_CODE.test(code)) problems.push('item_code must be 2 to 80 lowercase letters, digits or dashes.');
    if (!VARIANT_CODE.test(variantCode)) problems.push('variant_code must be lowercase letters, digits or dashes.');
    const item: ItemGroup['item'] = {};
    const legal: ItemGroup['legal'] = {};
    const text = (column: string, max: number, set: (v: string) => void) => {
      const v = cell(column);
      if (!v) return;
      if (v.length > max) problems.push(`${column} must be at most ${max} characters.`);
      else set(v);
    };
    text('name', 200, (v) => { item.name = v; });
    text('description', 5000, (v) => { item.description = v; });
    const brand = cell('brand_code').toLowerCase();
    if (brand) { if (BRAND_CODE.test(brand)) item.brandCode = brand; else problems.push('brand_code is not a brand code.'); }
    const hsn = cell('hsn');
    if (hsn) { if (/^[0-9]{4,8}$/.test(hsn)) item.hsnSac = hsn; else problems.push('hsn must be 4 to 8 digits.'); }
    const gst = cell('gst_rate_pct');
    if (gst) { const bp = percentToBp(gst); if (bp === null) problems.push('gst_rate_pct must be a percent from 0 to 28 (for example 18 or 0.25).'); else item.gstRateBp = bp; }
    text('manufacturer', 200, (v) => { legal.manufacturer = v; });
    text('manufacturer_address', 500, (v) => { legal.manufacturerAddress = v; });
    text('packer', 300, (v) => { legal.packer = v; });
    text('importer', 300, (v) => { legal.importer = v; });
    text('country_of_origin', 60, (v) => { legal.countryOfOrigin = v; });
    text('customer_care', 300, (v) => { legal.customerCare = v; });
    const months = cell('best_before_months');
    if (months) { if (/^\d{1,3}$/.test(months) && Number(months) >= 1 && Number(months) <= 600) legal.bestBeforeMonths = Number(months); else problems.push('best_before_months must be a whole number from 1 to 600.'); }
    const variant: VariantPatch = { rowNo, code: variantCode, attributes: {} };
    text('variant_name', 120, (v) => { variant.name = v; });
    const mrp = cell('mrp_rupees');
    if (mrp) { const paise = rupeesToPaise(mrp); if (paise === null) problems.push('mrp_rupees must be an amount in rupees (for example 199 or 199.50).'); else variant.mrpPaise = paise; }
    const barcode = cell('barcode');
    if (barcode) { if (/^[0-9]{8,14}$/.test(barcode)) variant.barcode = barcode; else problems.push('barcode must be 8 to 14 digits.'); }
    const net = cell('net_quantity');
    if (net) { if (/^\d{1,9}(\.\d{1,3})?$/.test(net)) variant.netQuantity = net; else problems.push('net_quantity must be a number (for example 500 or 1.5).'); }
    const unit = cell('net_unit').toLowerCase();
    if (unit) { if ((UNITS as readonly string[]).includes(unit)) variant.netUnit = unit; else problems.push(`net_unit must be one of ${UNITS.join(', ')}.`); }
    const weight = cell('weight_grams');
    if (weight) { if (/^\d{1,8}$/.test(weight) && Number(weight) >= 1) variant.weightGrams = Number(weight); else problems.push('weight_grams must be a whole number of grams.'); }
    const itemAttributes: Record<string, unknown> = {};
    for (const [column, def] of defs) {
      const v = cell(column);
      if (!v) continue;
      const read = attributeValue(def, v);
      if (read.problem) problems.push(`${column}: ${read.problem}.`);
      else if (def.variant) variant.attributes[def.code] = read.value;
      else itemAttributes[def.code] = read.value;
    }
    if (problems.length) { errors.set(rowNo, problems); return; }
    const group = groups.get(code);
    if (!group) {
      groups.set(code, { code, rows: [rowNo], item, legal, attributes: itemAttributes, variants: [variant] });
      return;
    }
    // Item fields may repeat on every row of the item, but must agree with its first row.
    const clash: string[] = [];
    const flat = (i: object, l: object, a: Record<string, unknown>) => ({ ...i, ...l, ...Object.fromEntries(Object.entries(a).map(([k, v]) => [`attr_${k}`, v])) }) as Record<string, unknown>;
    const first = flat(group.item, group.legal, group.attributes);
    for (const [k, v] of Object.entries(flat(item, legal, itemAttributes))) if (first[k] !== undefined && first[k] !== v) clash.push(COLUMN_OF[k] ?? k);
    if (clash.length) problems.push(`Item fields differ from the item's first row (row ${group.rows[0]}): ${clash.join(', ')}.`);
    if (group.variants.some((v) => v.code === variantCode)) problems.push(`variant_code ${variantCode} appears twice for item ${code}.`);
    if (problems.length) { errors.set(rowNo, problems); return; }
    group.rows.push(rowNo);
    Object.assign(group.item, item); Object.assign(group.legal, legal); Object.assign(group.attributes, itemAttributes);
    group.variants.push(variant);
  });
  return { groups: [...groups.values()], errors, headerProblems };
}

/**
 * Lays a group over the live listing (or nothing, for a new item). Returns the draft and, for each variant index in it,
 * the file row that changed it (problems on a variant are reported on its row).
 */
export function mergeDraft(base: Draft | null, group: ItemGroup, brandId: string | null | undefined): { draft: Draft; variantRows: Map<number, number> } {
  const start: Draft = base ?? normaliseDraft('product', { name: '', variants: [] }).draft;
  const raw: Record<string, unknown> = {
    ...start,
    name: group.item.name ?? start.name, description: group.item.description ?? start.description, brandId: brandId === undefined ? start.brandId : brandId,
    hsnSac: group.item.hsnSac ?? start.hsnSac, gstRateBp: group.item.gstRateBp ?? start.gstRateBp,
    attributes: { ...start.attributes, ...group.attributes }, legal: { ...start.legal, ...group.legal },
  };
  const variants = start.variants.map((v) => ({ ...v }));
  const variantRows = new Map<number, number>();
  for (const patch of group.variants) {
    const { rowNo, code, attributes, ...fields } = patch;
    let index = variants.findIndex((v) => v.code === code);
    if (index < 0) {
      variants.push({ code, name: '', attributes: {}, packs: [] } as never);
      index = variants.length - 1;
    }
    const current = variants[index] as unknown as Record<string, unknown>;
    variants[index] = { ...current, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)), attributes: { ...(current.attributes as object), ...attributes } } as never;
    variantRows.set(index, rowNo);
  }
  raw.variants = variants;
  return { draft: normaliseDraft('product', raw).draft, variantRows };
}
