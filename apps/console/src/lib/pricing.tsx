/**
 * Shapes and pickers shared by the pricing, quotes, price-check, accounts and buyer-group screens.
 *
 * Why it exists: several screens choose a catalogue variant and pack, an account or a person, and type money in
 *   rupees that must travel as whole paise.
 * Purpose: API types for price lists, lines, rules, quotes, accounts and groups; `MoneyInput` (rupees text ↔ paise);
 *   `VariantPicker` (find a listing, then its variant and pack); `AccountPicker`; `PersonPicker`.
 * Must never: turn money into a floating-point number; decide permissions (the API does).
 * Dependencies: react, ./api, ./catalogue, ./ui. Consumers: pricing, price-check, quotes, accounts, groups screens.
 */
'use client';
import { useEffect, useState } from 'react';
import { api, query } from './api';
import { rupees, toPaise, type Item, type ItemSummary } from './catalogue';
import { Field, useLoad } from './ui';

export const BUYER_TYPES = ['retail', 'business', 'institution'] as const;
export const TARGETS: Record<string, string> = { everyone: 'Everyone', buyer_type: 'A buyer type', group: 'A buyer group', organisation: 'One account (contract)' };
export const ORGANISATION_TYPES = ['shop', 'salon', 'clinic', 'office', 'restaurant', 'school', 'college', 'hospital', 'hotel', 'apartment_association', 'corporate', 'government', 'ngo', 'other'] as const;
export const MEMBER_ROLES = ['admin', 'buyer', 'approver', 'finance', 'site_manager'] as const;

export interface Break { minQty: number; pricePaise: number }
export interface PriceList {
  id: string; code: string; name: string; targetType: string; targetBuyerType: string | null; targetGroupId: string | null; targetGroupName: string | null;
  targetOrganisationId: string | null; targetOrganisationName: string | null; nodeId: string | null; nodeName: string | null; nodeLevel: string | null;
  includesGst: boolean; validFrom: string | null; validTo: string | null; status: string; note: string | null; version: number; lineCount?: number;
  sellerId: string | null; sellerNumber?: string | null; sellerName?: string | null;
}
export interface PriceLine {
  id: string; listId: string; variantId: string; variantCode: string; variantName: string; itemId: string; itemName: string; itemKind: string; packId: string | null;
  packName: string | null; packUnits: number | null; mrpPaise: number | null; pricePaise: number; strikePaise: number | null; breaks: Break[]; minQty: number;
  maxQty: number | null; stepQty: number; source: 'manual' | 'rule'; ruleId: string | null; approvalId: string | null; version: number; updatedAt: string;
}
export interface PriceRule { id: string; name: string; sourceListId: string; sourceListName: string; targetListId: string; targetListName: string; adjustmentBp: number; rounding: string; status: string; lastAppliedAt: string | null; version: number }
export interface PriceListDetail extends PriceList { lines: PriceLine[]; rules: PriceRule[] }
export interface Organisation {
  id: string; buyerType: 'business' | 'institution'; type: string; legalName: string; tradeName: string | null; pan: string | null; homeNodeId: string; homeNodeName: string;
  status: string; approvalId: string | null; verificationNote: string | null; verifiedAt: string | null; version: number; siteCount?: number;
  paymentTerms: { method: string; creditDays?: number; creditLimitPaise?: number }; buyingRules: { approvalAbovePaise?: number; allowedCategoryIds?: string[]; monthlyBudgetPaisePerSite?: number };
}
export interface Site { id: string; name: string; address: string; pincode: string | null; areaNodeId: string | null; gstin: string | null; uses: string; status: string; version: number }
export interface OrganisationDetail extends Organisation {
  sites: Site[]; members: Array<{ id: string; personId: string; personName: string; role: string; siteIds: string[] }>;
  agreements: Array<{ id: string; kind: string; reference: string; validFrom: string | null; validTo: string | null; documentUrl: string | null; note: string | null; status: string }>;
  groups: Array<{ id: string; code: string; name: string }>;
}
export interface BuyerGroup { id: string; code: string; name: string; description: string; status: string; version: number; memberCount?: number }
export interface Quote {
  id: string; number: string; organisationId: string | null; organisationName: string | null; personId: string | null; personName: string | null; nodeId: string; nodeName: string;
  title: string; status: string; validUntil: string | null; terms: string; acceptedOption: string | null; approvalId: string | null; maxDiscountBp: number; version: number; totalPaise?: number; createdAt: string;
}
export interface QuoteLine { id?: string; option: 'single' | 'good' | 'better' | 'best'; variantId: string | null; packId: string | null; description: string; quantity: number; listPricePaise?: number | null; pricePaise: number | null; gstRateBp: number | null }
export interface QuoteDetail extends Quote { lines: QuoteLine[] }

export const money = (paise: number | null | undefined) => (paise === null || paise === undefined ? '—' : `₹${rupees(paise)}`);

/** A text box for rupees that keeps what is typed and reports whole paise (null when empty) once it parses. */
export function MoneyInput({ value, onChange, id, label }: { value: number | null; onChange: (paise: number | null) => void; id?: string; label?: string }) {
  const [text, setText] = useState(rupees(value));
  useEffect(() => { if (toPaise(text) !== value) setText(rupees(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const parsed = toPaise(text);
  return <input id={id} aria-label={label} inputMode="decimal" value={text} aria-invalid={Number.isNaN(parsed)} onChange={(e) => { setText(e.target.value); const v = toPaise(e.target.value); if (!Number.isNaN(v)) onChange(v); }} />;
}

export interface VariantChoice { itemId: string; itemName: string; variantId: string; variantName: string; packId: string | null; packName: string | null; mrpPaise: number | null }

/** Find a live listing by name or code, then choose its variant (or service option) and, optionally, a pack. */
export function VariantPicker({ value, onChange, allowAnyPack = true }: { value: VariantChoice | null; onChange: (v: VariantChoice | null) => void; allowAnyPack?: boolean }) {
  const [q, setQ] = useState(value?.itemName ?? '');
  const [itemId, setItemId] = useState<string | null>(value?.itemId ?? null);
  const items = useLoad(() => (q.trim().length >= 2 ? api.get<{ data: ItemSummary[] }>(`/catalogue/items${query({ q: q.trim(), limit: 20 })}`).then((r) => r.data.filter((i) => i.version > 0)) : Promise.resolve([])), [q]);
  const item = useLoad(() => (itemId ? api.get<Item>(`/catalogue/items/${itemId}`) : Promise.resolve(null)), [itemId]);
  // Choosing a suggestion (or typing a listing's exact name or code) selects that listing once the search answers.
  const hit = items.data?.find((i) => i.name === q.trim() || i.code === q.trim()) ?? null;
  useEffect(() => {
    if (hit && hit.id !== itemId) { setItemId(hit.id); onChange(null); }
  }, [hit?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const variants = item.data?.live?.variants ?? [];
  const variant = variants.find((v) => v.id === value?.variantId);
  const choose = (variantId: string, packId: string | null) => {
    const v = variants.find((x) => x.id === variantId);
    if (!v || !item.data) { onChange(null); return; }
    const pack = v.packs.find((p) => p.id === packId) ?? null;
    onChange({ itemId: item.data.id, itemName: item.data.name, variantId: v.id!, variantName: v.name || v.code, packId: pack?.id ?? null, packName: pack?.name ?? null, mrpPaise: v.mrpPaise });
  };
  return (
    <div className="row">
      <Field label="Listing">
        <input type="search" aria-label="Listing" list="variant-picker-items" placeholder="Type a name or code" value={q} onChange={(e) => setQ(e.target.value)} />
        <datalist id="variant-picker-items">{items.data?.map((i) => <option key={i.id} value={i.name}>{i.code}</option>)}</datalist>
      </Field>
      <Field label={item.data?.kind === 'service' ? 'Option' : 'Variant'}>
        <select aria-label={item.data?.kind === 'service' ? 'Option' : 'Variant'} value={value?.variantId ?? ''} onChange={(e) => choose(e.target.value, null)} disabled={!variants.length}>
          <option value="">{itemId ? 'Choose…' : 'Find a listing first'}</option>
          {variants.map((v) => <option key={v.id} value={v.id}>{v.name || v.code}{v.mrpPaise !== null ? ` (MRP ${money(v.mrpPaise)})` : ''}</option>)}
        </select>
      </Field>
      {variant && variant.packs.length ? (
        <Field label="Pack">
          <select aria-label="Pack" value={value?.packId ?? ''} onChange={(e) => choose(variant.id!, e.target.value || null)}>
            {allowAnyPack ? <option value="">Per item (any pack)</option> : null}
            {variant.packs.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.units})</option>)}
          </select>
        </Field>
      ) : null}
    </div>
  );
}

export function AccountPicker({ value, onChange, label = 'Account', status }: { value: string | null; onChange: (id: string | null) => void; label?: string; status?: string }) {
  const accounts = useLoad(() => api.get<{ data: Organisation[] }>(`/accounts/organisations${query({ status: status ?? null, limit: 500 })}`).then((r) => r.data), [status]);
  return (
    <Field label={label}>
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">Choose…</option>
        {accounts.data?.map((o) => <option key={o.id} value={o.id}>{o.legalName} ({o.buyerType}, {o.status})</option>)}
      </select>
    </Field>
  );
}

export function PersonPicker({ value, onChange, label = 'Person' }: { value: string | null; onChange: (id: string | null) => void; label?: string }) {
  const [q, setQ] = useState('');
  const people = useLoad(() => api.get<{ data: Array<{ id: string; name: string; phone: string }> }>(`/identity/people${query({ q: q.trim() || undefined, limit: 50 })}`).then((r) => r.data), [q]);
  return (
    <div className="row">
      <Field label="Find a person"><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or number" /></Field>
      <Field label={label}>
        <select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">Choose…</option>
          {people.data?.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.phone})</option>)}
        </select>
      </Field>
    </div>
  );
}

/** Picks a published listing (product or service) by name or code; returns its id. */
export function ItemPicker({ value, onChange, kind, label = 'Listing' }: { value: string | null; onChange: (id: string | null, name?: string) => void; kind?: 'product' | 'service'; label?: string }) {
  const [q, setQ] = useState('');
  const items = useLoad(() => (q.trim().length >= 2 ? api.get<{ data: ItemSummary[] }>(`/catalogue/items${query({ q: q.trim(), kind: kind ?? null, limit: 30 })}`).then((r) => r.data.filter((i) => i.version > 0 && i.status !== 'retired')) : Promise.resolve([])), [q, kind]);
  return (
    <div className="row">
      <Field label="Find a listing"><input type="search" aria-label="Find a listing" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type a name or code" /></Field>
      <Field label={label}>
        <select aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value || null, items.data?.find((i) => i.id === e.target.value)?.name)}>
          <option value="">Choose…</option>
          {items.data?.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.code})</option>)}
        </select>
      </Field>
    </div>
  );
}
