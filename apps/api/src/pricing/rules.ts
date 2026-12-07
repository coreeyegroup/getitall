/**
 * Pure pricing rules: which price list wins, which volume break applies, GST in and out, rule-generated prices, and
 * GSTIN checks. No database, so every rule is tested exhaustively and the API, console and later checkout agree.
 *
 * Why it exists: one fixed rule must pick exactly one price for a buyer, place, quantity and date, so the same
 *   question always gets the same answer and the console can explain it (Phase 2 specification, "Which price wins").
 * Purpose: rank candidate lists (quote, organisation, group, buyer type, everyone; then the narrowest place; then the
 *   newest), pick a volume break, check quantities, convert between prices with and without GST in whole paise,
 *   apply a percentage rule with rounding, validate a GSTIN check digit.
 * Must never: use floating-point money (all values are whole paise and basis points), or depend on input order.
 * Dependencies: none. Consumers: pricing.service, accounts.service, tests.
 */

export const TARGET_RANK = { organisation: 1, group: 2, buyer_type: 3, everyone: 4 } as const;
export type TargetType = keyof typeof TARGET_RANK;
export type BuyerType = 'retail' | 'business' | 'institution';
export interface Break { minQty: number; pricePaise: number }

/** ₹ text from whole paise without floating-point arithmetic: 499950 → "₹4,999.50". */
export function inr(paise: number): string {
  return `₹${Math.trunc(paise / 100).toLocaleString('en-IN')}.${String(paise % 100).padStart(2, '0')}`;
}

/** a / b rounded half up, for non-negative whole numbers. */
export function divRound(a: number, b: number): number {
  return Math.floor((2 * a + b) / (2 * b));
}

/** Price with GST and without, from a price on either basis. */
export function withAndWithoutGst(pricePaise: number, includesGst: boolean, gstRateBp: number): { gross: number; net: number } {
  if (includesGst) return { gross: pricePaise, net: divRound(pricePaise * 10000, 10000 + gstRateBp) };
  return { gross: pricePaise + divRound(pricePaise * gstRateBp, 10000), net: pricePaise };
}

/** Breaks must ascend by quantity above the line's minimum and never raise the price. */
export function breakProblems(basePaise: number, breaks: Break[]): string[] {
  const problems: string[] = [];
  let lastQty = 1;
  let lastPrice = basePaise;
  for (const [i, b] of breaks.entries()) {
    if (!Number.isSafeInteger(b.minQty) || b.minQty < 2) problems.push(`break ${i + 1}: quantity must be a whole number of at least 2`);
    if (!Number.isSafeInteger(b.pricePaise) || b.pricePaise <= 0) problems.push(`break ${i + 1}: price must be above zero`);
    if (b.minQty <= lastQty) problems.push(`break ${i + 1}: quantities must go up`);
    if (b.pricePaise > lastPrice) problems.push(`break ${i + 1}: a larger quantity cannot cost more per unit`);
    lastQty = b.minQty;
    lastPrice = b.pricePaise;
  }
  return problems;
}

/** The unit price for a quantity: the last break the quantity reaches, else the base price. */
export function unitPrice(basePaise: number, breaks: Break[], quantity: number): { pricePaise: number; breakMinQty: number | null } {
  let chosen: Break | null = null;
  for (const b of breaks) if (quantity >= b.minQty) chosen = b;
  return chosen ? { pricePaise: chosen.pricePaise, breakMinQty: chosen.minQty } : { pricePaise: basePaise, breakMinQty: null };
}

export function quantityProblem(quantity: number, rule: { minQty: number; maxQty: number | null; stepQty: number }): string | null {
  if (quantity < rule.minQty) return `The smallest order is ${rule.minQty}.`;
  if (rule.maxQty !== null && quantity > rule.maxQty) return `The largest order is ${rule.maxQty}.`;
  if ((quantity - rule.minQty) % rule.stepQty !== 0) return `Order in steps of ${rule.stepQty} from ${rule.minQty}.`;
  return null;
}

/** A price moved by basis points (-800 = 8% less), then rounded to the rupee or to a ₹…9 ending. */
export function applyAdjustment(pricePaise: number, adjustmentBp: number, rounding: 'none' | 'rupee' | 'nine'): number {
  const moved = divRound(pricePaise * (10000 + adjustmentBp), 10000);
  if (rounding === 'none') return Math.max(1, moved);
  const rupees = divRound(moved, 100);
  if (rounding === 'rupee') return Math.max(100, rupees * 100);
  // nearest whole rupee ending in 9 (₹97 → ₹99, ₹94 → ₹89): ties go up
  const down = rupees - ((rupees + 1) % 10);
  const up = down + 10;
  const best = rupees - down < up - rupees ? down : up;
  return Math.max(900, best * 100);
}

export interface Candidate {
  listId: string; listName: string; targetType: TargetType; placeDepth: number; createdAt: Date;
}

/** First match wins: organisation, group, buyer type, everyone; then the narrowest place; then the newest list. */
export function rank<T extends Candidate>(candidates: T[]): T[] {
  return [...candidates].sort((a, b) =>
    TARGET_RANK[a.targetType] - TARGET_RANK[b.targetType] || b.placeDepth - a.placeDepth || b.createdAt.getTime() - a.createdAt.getTime() || a.listId.localeCompare(b.listId));
}

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** GSTIN format and check digit (the published mod-36 scheme). */
export function gstinValid(gstin: string): boolean {
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = GSTIN_CHARS.indexOf(gstin[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36] === gstin[14];
}

/** A valid GSTIN for tests and examples: the given first 14 characters plus their check digit. */
export function withGstinCheckDigit(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = GSTIN_CHARS.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return first14 + GSTIN_CHARS[(36 - (sum % 36)) % 36];
}
