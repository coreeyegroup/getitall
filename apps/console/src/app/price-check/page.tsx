/**
 * Why this price: for any listing, place, buyer and quantity, the price that applies and every step behind it.
 *
 * Why it exists: support and sales staff must answer price questions without a developer; the answer comes from
 *   the same rule checkout will use (Phase 2 specification, gap "A price nobody can explain").
 * Purpose: choose a listing (variant and pack), a place, a buyer (retail, business, institution, or one account),
 *   a quantity and optionally a time; show the price with and without GST, the total, the steps, and every list
 *   that was considered and why it lost; say why it cannot be bought when it cannot.
 * Must never: compute prices itself (the API does).
 * Dependencies: ../../lib/*. Consumers: pricing, sales, support and city teams.
 */
'use client';
import Link from 'next/link';
import { useState } from 'react';
import { api, query } from '../../lib/api';
import { AccountPicker, BUYER_TYPES, money, VariantPicker, type VariantChoice } from '../../lib/pricing';
import { PlacePicker, Shell } from '../../lib/shell';
import { Badge, ErrorNote, Field, useLoad } from '../../lib/ui';

interface Answer {
  available: boolean; priceOnRequest: boolean; reasons: string[]; steps: string[]; quantity: number; breakMinQty?: number | null; strikePaise?: number | null;
  source?: { type: string; id: string; name: string; sellerId?: string | null; sellerName?: string };
  candidates: Array<{ listId: string; listName: string; targetType: string; place: string; pricePaise: number; includesGst: boolean; chosen: boolean; why: string; seller?: string }>;
  offers?: { eligible: Array<{ partnerId: string; partnerName: string }>; blocked: Array<{ partnerId: string; partnerName: string; reasons: string[] }> };
  item: { itemName: string; variantName: string; mrpPaise: number | null; gstRateBp: number; packUnits: number | null };
  price?: { statedPaise: number; includesGst: boolean; unitGrossPaise: number; unitNetPaise: number; totalGrossPaise: number; totalNetPaise: number };
}

export default function PriceCheckPage() {
  return <Shell title="Why this price?"><PriceCheck /></Shell>;
}

function PriceCheck() {
  const [choice, setChoice] = useState<VariantChoice | null>(null);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [buyer, setBuyer] = useState('retail');
  const [organisationId, setOrganisationId] = useState<string | null>(null);
  const [quantity, setQuantity] = useState('1');
  const [at, setAt] = useState('');
  const ready = choice && nodeId && (buyer !== 'account' || organisationId) && Number(quantity) > 0;
  const answer = useLoad(() => (ready ? api.get<Answer>(`/pricing/resolve${query({
    variantId: choice.variantId, packId: choice.packId, nodeId, quantity: Number(quantity), at: at ? new Date(at).toISOString() : null,
    buyerType: buyer === 'account' ? null : buyer, organisationId: buyer === 'account' ? organisationId : null,
  })}`) : Promise.resolve(null)), [choice?.variantId, choice?.packId, nodeId, buyer, organisationId, quantity, at]);
  const a = answer.data;
  return (
    <>
      <div className="card">
        <VariantPicker value={choice} onChange={setChoice} />
        <div className="row">
          <Field label="Place"><PlacePicker value={nodeId} onChange={setNodeId} allowPlatform={false} /></Field>
          <Field label="Buyer">
            <select value={buyer} onChange={(e) => setBuyer(e.target.value)}>
              {BUYER_TYPES.map((t) => <option key={t} value={t}>A {t} buyer</option>)}
              <option value="account">One account…</option>
            </select>
          </Field>
          {buyer === 'account' ? <AccountPicker value={organisationId} onChange={setOrganisationId} /> : null}
          <Field label="Quantity"><input inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value.replace(/\D/g, ''))} /></Field>
          <Field label="At" hint="Empty: now"><input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></Field>
        </div>
      </div>
      <ErrorNote error={answer.error} />
      {a ? (
        <div className="card">
          <div className="toolbar">
            <h2 style={{ margin: 0, flex: 1 }}>{a.item.itemName} · {a.item.variantName}</h2>
            <Badge value={a.available ? 'can be bought' : a.priceOnRequest ? 'price on request' : 'cannot be bought'} />
          </div>
          {a.price ? (
            <dl className="facts">
              <dt>Price</dt><dd><b>{money(a.price.unitGrossPaise)}</b> with GST, {money(a.price.unitNetPaise)} without, per {a.item.packUnits && a.item.packUnits > 1 ? `pack of ${a.item.packUnits}` : 'unit'}{a.strikePaise ? <> · was <s>{money(a.strikePaise)}</s></> : null}</dd>
              <dt>For {a.quantity}</dt><dd>{money(a.price.totalGrossPaise)} with GST ({money(a.price.totalNetPaise)} without)</dd>
              <dt>From</dt><dd>{a.source?.type === 'quote' ? <Link href={`/quotes/?id=${a.source.id}`}>Quote {a.source.name}</Link> : <Link href={`/pricing/?id=${a.source?.id}`}>{a.source?.name}</Link>}</dd>
              {a.source?.sellerName ? <><dt>Sold by</dt><dd>{a.source.sellerId ? <Link href={`/partners/?id=${a.source.sellerId}`}>{a.source.sellerName}</Link> : a.source.sellerName}</dd></> : null}
              <dt>MRP</dt><dd>{money(a.item.mrpPaise)}</dd>
            </dl>
          ) : null}
          {a.reasons.length ? <div className="error"><b>{a.priceOnRequest ? 'Also:' : 'Why it cannot be bought here:'}</b><ul>{a.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul></div> : null}
          <h3>How the price was chosen</h3>
          <ol>{a.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
          {a.candidates.length ? (
            <>
              <h3>Price lists considered</h3>
              <div className="table-wrap"><table>
                <thead><tr><th>Seller</th><th>List</th><th>For</th><th>Where</th><th>Price</th><th>Result</th></tr></thead>
                <tbody>{a.candidates.map((c) => (
                  <tr key={c.listId}><td>{c.seller ?? 'GETITALL'}</td><td><Link href={`/pricing/?id=${c.listId}`}>{c.listName}</Link></td><td>{c.targetType.replace('_', ' ')}</td><td>{c.place}</td><td>{money(c.pricePaise)} {c.includesGst ? 'incl.' : 'excl.'} GST</td><td>{c.chosen ? <b>chosen</b> : c.why}</td></tr>
                ))}</tbody>
              </table></div>
            </>
          ) : null}
          {a.offers && (a.offers.eligible.length || a.offers.blocked.length) ? (
            <>
              <h3>Partner offers here</h3>
              <ul>
                {a.offers.eligible.map((o) => <li key={o.partnerId}><Link href={`/partners/?id=${o.partnerId}`}>{o.partnerName}</Link>: may sell here</li>)}
                {a.offers.blocked.map((o) => <li key={o.partnerId}><Link href={`/partners/?id=${o.partnerId}`}>{o.partnerName}</Link>: cannot sell here, because {o.reasons.join('; ')}</li>)}
              </ul>
            </>
          ) : null}
          {a.priceOnRequest ? <p><Link href="/quotes/">Make a quote</Link> for this buyer.</p> : null}
        </div>
      ) : null}
    </>
  );
}
