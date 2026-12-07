/**
 * Catalogue shapes and money helpers shared by the catalogue screens.
 *
 * Why it exists: prices and rates are typed in rupees and percent but must travel as whole paise and basis points,
 *   and several screens show the same categories, items and drafts.
 * Purpose: types of categories, attributes, items and drafts as the API returns them; `toPaise`/`rupees` and
 *   `toBasisPoints`/`percent` that convert text without floating-point arithmetic.
 * Must never: turn money into a floating-point number.
 * Dependencies: none. Consumers: catalogue, items, item, availability and brands screens.
 */
export const BUYER_TYPES = ['retail', 'business', 'institution'] as const;
export const UNITS = ['piece', 'kg', 'g', 'l', 'ml', 'm', 'cm', 'set', 'pair', 'box', 'pack', 'sqft', 'sqm', 'hour', 'visit', 'room'] as const;
export const PRICING_METHODS: Record<string, string> = { fixed: 'Fixed price per option', rate: 'Labour rate × hours, plus parts', inspect_quote: 'Inspect, then quote', per_unit: 'Per unit (sq ft, room, device)' };

export interface Category {
  id: string; parentId: string | null; path: string[]; code: string; name: string; description: string; kind: 'product' | 'service' | 'both';
  hsnSac: string | null; gstRateBp: number | null; packagedGoods: boolean; returnDays: number | null; buyerTypes: string[];
  requiredDocuments: string[]; sortOrder: number; status: string; version: number; itemCount?: number;
}
export interface Attribute {
  id: string; categoryId: string; code: string; name: string; type: 'text' | 'number' | 'choice' | 'boolean' | 'date'; unit: string | null;
  options: string[]; required: boolean; shown: boolean; filter: boolean; variant: boolean; sortOrder: number; status: string; version: number; inherited?: boolean;
}
export interface CategoryDetail extends Category { ancestors: Array<{ id: string; code: string; name: string }>; attributes: Attribute[] }
export interface Reference { id: string; code: string; name: string; description?: string; authorisedSellersOnly?: boolean; ownerPartnerId?: string | null; ownerPartnerName?: string | null; status: string; version: number }

export interface Pack { id?: string; code: string; name: string; units: number; buyerTypes: string[]; minQty: number; maxQty: number | null; stepQty: number }
export interface Variant {
  id?: string; code: string; name: string; attributes: Record<string, unknown>; barcode: string | null; mrpPaise: number | null; netQuantity: string | null;
  netUnit: string | null; weightGrams: number | null; lengthMm: number | null; widthMm: number | null; heightMm: number | null; durationMinutes: number | null; packs: Pack[];
}
export interface Addon { id?: string; code: string; name: string; durationMinutes: number | null; partVariantId: string | null }
export interface Draft {
  name: string; description: string; brandId: string | null; hsnSac: string | null; gstRateBp: number | null; attributes: Record<string, unknown>;
  media: Array<{ url: string; alt: string }>;
  legal: { manufacturer: string | null; manufacturerAddress: string | null; packer: string | null; importer: string | null; countryOfOrigin: string | null; customerCare: string | null; bestBeforeMonths: number | null };
  variants: Variant[];
  service: null | {
    pricingMethod: string | null; unit: string | null; inclusions: string[]; exclusions: string[]; warrantyDays: number | null; cancellationHours: number | null;
    skills: string[]; checklist: string[]; crewSize: number; equipment: string[]; parts: Array<{ variantId: string; quantity: number }>;
  };
  addons: Addon[];
}
export interface ItemSummary {
  id: string; kind: 'product' | 'service'; categoryId: string; categoryName: string; brandId: string | null; brandName: string | null; code: string; name: string;
  status: string; version: number; draftState: 'editing' | 'in_review' | null; approvalId: string | null; publishedAt: string | null; updatedAt: string; variantCount?: number;
}
export interface Item extends ItemSummary { draft: Draft | null; live: Draft | null; retired: { variants: Variant[]; addons: Addon[] } }

/** "4,999.50" → 499950; empty → null; anything else → NaN. Whole-number arithmetic only. */
export function toPaise(text: string): number | null {
  const clean = text.replace(/[,\s₹]/g, '');
  if (!clean) return null;
  const match = /^(\d{1,11})(?:\.(\d{1,2}))?$/.exec(clean);
  if (!match) return Number.NaN;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

export function rupees(paise: number | null | undefined): string {
  if (paise === null || paise === undefined) return '';
  const whole = Math.trunc(paise / 100).toLocaleString('en-IN');
  const fraction = String(paise % 100).padStart(2, '0');
  return fraction === '00' ? whole : `${whole}.${fraction}`;
}

/** "18" → 1800, "0.25" → 25; empty → null. */
export function toBasisPoints(text: string): number | null {
  const clean = text.replace(/[%\s]/g, '');
  if (!clean) return null;
  const match = /^(\d{1,2})(?:\.(\d{1,2}))?$/.exec(clean);
  if (!match) return Number.NaN;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

export function percent(bp: number | null | undefined): string {
  if (bp === null || bp === undefined) return '';
  const fraction = String(bp % 100).padStart(2, '0').replace(/0+$/, '');
  return `${Math.trunc(bp / 100)}${fraction ? `.${fraction}` : ''}`;
}

export const emptyDraft = (kind: 'product' | 'service', name = ''): Draft => ({
  name, description: '', brandId: null, hsnSac: null, gstRateBp: null, attributes: {}, media: [],
  legal: { manufacturer: null, manufacturerAddress: null, packer: null, importer: null, countryOfOrigin: null, customerCare: null, bestBeforeMonths: null },
  variants: [], addons: [],
  service: kind === 'service' ? { pricingMethod: 'fixed', unit: null, inclusions: [], exclusions: [], warrantyDays: null, cancellationHours: null, skills: [], checklist: [], crewSize: 1, equipment: [], parts: [] } : null,
});

/** Categories with their tree label (Home appliances › Kitchen › Mixer grinders), in tree order. */
export function labelled(categories: Category[]): Array<Category & { label: string; depth: number }> {
  const byId = new Map(categories.map((c) => [c.id, c]));
  return categories
    .map((c) => ({ ...c, label: c.path.map((id) => byId.get(id)?.name ?? '…').join(' › '), depth: c.path.length - 1 }))
    .sort((a, b) => a.label.localeCompare(b.label));
}
