/**
 * Partner rules as pure functions: which partner types may offer which kind of item, whether a partner covers a
 * place, what a partner still needs before activation, whether an offer may sell here, and which offer a buyer sees
 * first when several sellers offer the same item.
 *
 * Why it exists: "a partner can sell or serve only after each part of their file is verified" and "which offer the
 *   customer sees first is a setting" (Phase 2 specification, "Partners" and "Availability by area and partner
 *   offers") must be one rule that the console, the price answer and the tests all share.
 * Purpose: decide from loaded facts, explain every refusal in words an operator can act on.
 * Must never: read the database, use floating-point money, or treat a missing or expired document as present.
 * Dependencies: none. Consumers: partners.service, pricing.service, tests.
 */
export const PARTNER_TYPES = ['supplier', 'distributor', 'service_company', 'professional', 'centre'] as const;
export type PartnerType = (typeof PARTNER_TYPES)[number];
export const TYPE_LABEL: Record<PartnerType, string> = {
  supplier: 'supplier', distributor: 'distributor', service_company: 'service company', professional: 'professional', centre: 'centre',
};
/** The setting that opens applications for each type. */
export const TYPE_SETTING: Record<PartnerType, string> = {
  supplier: 'partners.suppliers_allowed', distributor: 'partners.distributors_allowed', service_company: 'partners.agencies_allowed',
  professional: 'partners.individual_providers_allowed', centre: 'partners.centres_allowed',
};
const SELLS_PRODUCTS: readonly PartnerType[] = ['supplier', 'distributor', 'centre'];
const DOES_SERVICES: readonly PartnerType[] = ['service_company', 'professional', 'centre'];

export function typeFits(types: readonly string[], kind: 'product' | 'service'): boolean {
  const allowed = kind === 'product' ? SELLS_PRODUCTS : DOES_SERVICES;
  return types.some((t) => allowed.includes(t as PartnerType));
}

export const splitCodes = (value: string) => value.split(',').map((s) => s.trim()).filter(Boolean);
export const docLabel = (code: string) => code.replace(/_/g, ' ');

export interface DocumentFact { docType: string; categoryId: string | null; brandId: string | null; status: string; expiresOn: string | null }

/** A verified document of this type that is in date on `today` (YYYY-MM-DD), optionally for a category path or brand. */
export function documentProblem(docs: readonly DocumentFact[], docType: string, today: string, scope: { categoryPath?: readonly string[]; brandId?: string } = {}): string | null {
  const relevant = docs.filter((d) => d.docType === docType
    && (scope.brandId ? d.brandId === scope.brandId : true)
    && (scope.categoryPath ? d.categoryId === null || scope.categoryPath.includes(d.categoryId) : true));
  if (relevant.some((d) => d.status === 'verified' && (!d.expiresOn || d.expiresOn >= today))) return null;
  const expired = relevant.filter((d) => d.status === 'verified' && d.expiresOn && d.expiresOn < today).sort((a, b) => (b.expiresOn! > a.expiresOn! ? 1 : -1))[0];
  if (expired) return `${docLabel(docType)} expired on ${expired.expiresOn}`;
  if (relevant.some((d) => d.status === 'pending')) return `${docLabel(docType)} is waiting for verification`;
  if (relevant.some((d) => d.status === 'rejected')) return `${docLabel(docType)} was rejected`;
  return `no ${docLabel(docType)} on file`;
}

export interface CoverageFact { nodeId: string; pincodes: readonly string[] }

/**
 * How closely a partner covers a place: the depth of the deepest coverage that includes it, or null when none does.
 * A coverage covers the place when its node is the place or above it; a coverage limited to pincodes covers an area
 * only when the area serves one of those pincodes.
 */
export function coverageDepth(coverage: readonly CoverageFact[], path: readonly string[], placePincodes: readonly string[]): number | null {
  let best: number | null = null;
  for (const c of coverage) {
    const index = path.indexOf(c.nodeId);
    if (index < 0) continue;
    if (c.pincodes.length && placePincodes.length && !c.pincodes.some((p) => placePincodes.includes(p))) continue;
    const depth = index + 1 + (c.pincodes.length ? 1 : 0);
    if (best === null || depth > best) best = depth;
  }
  return best;
}

export interface Readiness {
  businessStatus: string; types: readonly string[];
  taxIds: ReadonlyArray<{ kind: string; status: string }>;
  bank: { status: string } | null;
  documents: readonly DocumentFact[];
  requiredDocs: Readonly<Record<string, readonly string[]>>;
  gstinTypes: readonly string[];
  agreements: ReadonlyArray<{ partnerType: string; published: boolean; accepted: boolean }>;
  coverageCount: number;
}

/** What still stops a partner from being activated; empty when ready. */
export function readinessProblems(r: Readiness, today: string): string[] {
  const problems: string[] = [];
  if (r.businessStatus !== 'verified') problems.push(r.businessStatus === 'rejected' ? 'Business details were rejected: correct them and verify again.' : 'Business details are not verified yet.');
  if (!r.taxIds.some((t) => t.kind === 'pan' && t.status === 'verified')) problems.push('A verified PAN is needed.');
  const needsGstin = r.types.filter((t) => r.gstinTypes.includes(t));
  if (needsGstin.length && !r.taxIds.some((t) => t.kind === 'gstin' && t.status === 'verified')) problems.push(`A verified GSTIN is needed for a ${needsGstin.map((t) => TYPE_LABEL[t as PartnerType] ?? t).join(' and ')}.`);
  if (!r.bank) problems.push('A bank account is needed for payouts.');
  else if (r.bank.status !== 'verified') problems.push(`The bank account is ${r.bank.status === 'pending' ? 'waiting for verification' : 'rejected'}.`);
  const docs = new Set(r.types.flatMap((t) => r.requiredDocs[t] ?? []));
  for (const doc of docs) {
    const problem = documentProblem(r.documents, doc, today);
    if (problem) problems.push(`Document: ${problem}.`);
  }
  for (const a of r.agreements) {
    if (!a.published) problems.push(`No agreement is published for ${TYPE_LABEL[a.partnerType as PartnerType] ?? a.partnerType} partners yet: publish one under Partner agreements.`);
    else if (!a.accepted) problems.push(`The ${TYPE_LABEL[a.partnerType as PartnerType] ?? a.partnerType} agreement is not accepted yet.`);
  }
  if (!r.coverageCount) problems.push('Add at least one place the partner covers.');
  return problems;
}

export const OFFER_RANKINGS = ['lowest_price', 'nearest', 'best_rating', 'own_stock_first'] as const;
export type OfferRanking = (typeof OFFER_RANKINGS)[number];

export interface SellerCandidate {
  sellerId: string | null;      // null: GETITALL
  sellerName: string;
  grossPaise: number;           // unit price with GST at the asked quantity, so sellers compare fairly
  depth: number;                // how closely the seller covers the place; GETITALL lists: the list's place depth
  since: Date;                  // when the offer (or list) was made; the older one wins a full tie
}

/** Orders sellers: the first is the offer the buyer sees first. Returns the order and the reason for the winner. */
export function chooseSeller<T extends SellerCandidate>(candidates: readonly T[], ranking: OfferRanking): { order: T[]; note: string } {
  const byPrice = (a: T, b: T) => a.grossPaise - b.grossPaise;
  const byNear = (a: T, b: T) => b.depth - a.depth;
  const bySince = (a: T, b: T) => a.since.getTime() - b.since.getTime() || String(a.sellerId).localeCompare(String(b.sellerId));
  const own = (a: T, b: T) => Number(b.sellerId === null) - Number(a.sellerId === null);
  let comparators: Array<(a: T, b: T) => number>;
  let note: string;
  switch (ranking) {
    case 'nearest': comparators = [byNear, byPrice, bySince]; note = 'the nearest seller comes first'; break;
    case 'own_stock_first': comparators = [own, byPrice, byNear, bySince]; note = "GETITALL's own stock comes first, then the lowest price"; break;
    case 'best_rating': comparators = [byPrice, byNear, bySince]; note = 'ratings arrive in Phase 5, so the lowest price comes first for now'; break;
    default: comparators = [byPrice, byNear, bySince]; note = 'the lowest price comes first';
  }
  const order = [...candidates].sort((a, b) => { for (const c of comparators) { const d = c(a, b); if (d) return d; } return 0; });
  return { order, note };
}

/** The bank account number, kept only sealed; the last four digits are shown. */
export function accountNumberProblem(value: string): string | null {
  return /^[0-9]{9,18}$/.test(value) ? null : 'An account number has 9 to 18 digits.';
}
