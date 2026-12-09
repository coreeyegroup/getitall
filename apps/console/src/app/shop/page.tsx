/**
 * Shop: search, product pages and the cart, as a customer or a buyer for a business or institution account sees
 * them at their place.
 *
 * Why it exists: the first customer-facing screens of Phase 3; staff also use it to see exactly what a customer in a
 *   given area sees (price, seller, stock) before the customer website and apps (Phase 6) take over.
 * Purpose: choose the pincode, search, open a product, add variants and packs to the cart, change quantities, and
 *   see the cart split by seller with every problem that would stop checkout.
 * Must never: compute a price or stock figure itself (the API does), or hold money as a floating-point number.
 * Dependencies: ../../lib/*. Consumers: customers, account buyers, staff checking a place.
 */
'use client';
import Link from 'next/link';
import { useState } from 'react';
import { api, query } from '../../lib/api';
import { money } from '../../lib/pricing';
import { Shell } from '../../lib/shell';
import { CartPanel, type Cart } from '../../lib/shop';
import { Empty, ErrorNote, useAction, useLoad, useQueryParam } from '../../lib/ui';

interface Result { id: string; name: string; categoryName: string; brandName: string | null; description: string; variantId: string; pricePaise: number; strikePaise: number | null; mrpPaise: number | null; sellerName: string; inStock: boolean }
interface Offer { variantId: string; packId: string | null; packName: string | null; packUnits?: number; minQty?: number; available: boolean; priceOnRequest: boolean; reasons: string[]; unitGrossPaise?: number; strikePaise?: number | null; sellerName?: string; inStock?: boolean; stockUnits?: number | null }
interface Product {
  id: string; name: string; categoryName: string; brandName: string | null; returnDays: number | null; description: string; available: boolean; reasons: string[];
  variants: Array<{ id: string; name: string; mrpPaise: number | null }>; offers: Offer[]; place: { id: string; name: string };
}
export default function ShopPage() {
  return <Shell title="Shop"><Shop /></Shell>;
}

function Shop() {
  const [account, setAccount] = useQueryParam('account');
  const [itemId, setItem] = useQueryParam('item');
  const [pincode, setPincode] = useState('');
  const [q, setQ] = useState('');
  const carts = useLoad(() => api.get<{ accounts: Array<{ id: string; name: string; status: string }> }>('/cart/mine'), []);
  const cart = useLoad(() => api.get<Cart>(`/cart${query({ organisationId: account })}`), [account]);
  const place = cart.data?.pincode ?? (pincode || null);
  const placeQuery = cart.data?.nodeId ? { nodeId: cart.data.nodeId } : { pincode: place };
  const results = useLoad(() => (placeQuery.nodeId || placeQuery.pincode ? api.get<{ data: Result[] }>(`/shop/search${query({ q: q.trim() || null, ...placeQuery })}`).then((r) => r.data) : Promise.resolve(null)), [q, placeQuery.nodeId, placeQuery.pincode]);
  const action = useAction();
  const setPlace = () => action.run(() => api.put<Cart>('/cart/place', { organisationId: account, pincode }), (c) => cart.setData(c));
  return (
    <div className="split">
      <div className="card">
        <div className="toolbar">
          {carts.data?.accounts.length ? (
            <select aria-label="Buying for" value={account ?? ''} onChange={(e) => setAccount(e.target.value || null)}>
              <option value="">Buying for myself</option>{carts.data.accounts.map((a) => <option key={a.id} value={a.id}>For {a.name}</option>)}
            </select>
          ) : null}
          <form className="toolbar" style={{ margin: 0 }} onSubmit={(e) => { e.preventDefault(); if (/^[1-9][0-9]{5}$/.test(pincode)) void setPlace(); }}>
            <input aria-label="Pincode" placeholder={cart.data?.pincode ? `Pincode (now ${cart.data.pincode})` : 'Delivery pincode'} inputMode="numeric" maxLength={6} value={pincode} onChange={(e) => setPincode(e.target.value.replace(/\D/g, ''))} style={{ width: 170, minWidth: 0 }} />
            <button className="secondary" disabled={!/^[1-9][0-9]{5}$/.test(pincode) || action.busy}>Deliver here</button>
          </form>
          <input type="search" aria-label="Search products" placeholder="Search products" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1 }} />
        </div>
        <ErrorNote error={action.error ?? results.error} />
        {cart.data?.nodeName ? <p className="muted">Delivering to {cart.data.nodeName}{cart.data.pincode ? ` (${cart.data.pincode})` : ''}.</p> : <p className="muted">Enter your pincode to see what is sold there.</p>}
        {itemId ? <ProductView id={itemId} place={placeQuery} account={account} onBack={() => setItem(null)} onCart={(c) => cart.setData(c)} /> : results.data ? (results.data.length === 0 ? <Empty>Nothing found here.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Product</th><th>From</th><th>Sold by</th><th /></tr></thead>
            <tbody>{results.data.map((r) => (
              <tr key={r.id} className="clickable" onClick={() => setItem(r.id)}>
                <td><b>{r.name}</b><div className="muted">{r.brandName ? `${r.brandName} · ` : ''}{r.categoryName}</div></td>
                <td>{money(r.pricePaise)}{r.strikePaise ? <s className="muted"> {money(r.strikePaise)}</s> : null}</td>
                <td>{r.sellerName}</td><td>{r.inStock ? 'In stock' : <span className="muted">Out of stock</span>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )) : null}
      </div>
      <CartPanel cart={cart.data} error={cart.error} account={account} onCart={(c) => cart.setData(c)}
        footer={cart.data?.ready ? <Link className="button" href={`/checkout/${query({ account })}`}>Check out</Link> : null} />
    </div>
  );
}

function ProductView({ id, place, account, onBack, onCart }: { id: string; place: { nodeId?: string; pincode?: string | null }; account: string | null; onBack: () => void; onCart: (c: Cart) => void }) {
  const product = useLoad(() => api.get<Product>(`/shop/items/${id}${query(place)}`), [id, place.nodeId, place.pincode]);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const action = useAction();
  const p = product.data;
  const add = (o: Offer) => action.run(() => api.put<Cart>('/cart/lines', { organisationId: account, variantId: o.variantId, packId: o.packId, quantity: quantities[`${o.variantId}:${o.packId}`] ?? o.minQty ?? 1, add: true }), onCart);
  return (
    <div>
      <button className="link" onClick={onBack}>← Back to results</button>
      <ErrorNote error={product.error ?? action.error} />
      {p ? (
        <>
          <h2>{p.name}</h2>
          <p className="muted">{p.brandName ? `${p.brandName} · ` : ''}{p.categoryName}{p.returnDays ? ` · returns within ${p.returnDays} days` : ' · not returnable'}</p>
          {p.description ? <p>{p.description}</p> : null}
          {!p.available ? <div className="error">Not sold in {p.place.name}: {p.reasons.join(' ')}</div> : null}
          <div className="table-wrap"><table>
            <thead><tr><th>Variant</th><th>Price</th><th>Sold by</th><th>Stock</th><th>Quantity</th><th /></tr></thead>
            <tbody>{p.offers.map((o) => {
              const v = p.variants.find((x) => x.id === o.variantId);
              const key = `${o.variantId}:${o.packId}`;
              return (
                <tr key={key}>
                  <td><b>{v?.name}</b>{o.packName ? <div className="muted">{o.packName} ({o.packUnits})</div> : null}</td>
                  <td>{o.priceOnRequest ? 'Price on request' : <>{money(o.unitGrossPaise)}{o.strikePaise ? <s className="muted"> {money(o.strikePaise)}</s> : null}</>}{v?.mrpPaise ? <div className="muted">MRP {money(v.mrpPaise)}</div> : null}</td>
                  <td>{o.sellerName ?? '—'}</td>
                  <td>{o.inStock ? (o.stockUnits !== null && o.stockUnits !== undefined ? `${o.stockUnits} left` : 'Available') : 'Out of stock'}</td>
                  <td><input type="number" aria-label="Quantity" min={o.minQty ?? 1} value={quantities[key] ?? o.minQty ?? 1} onChange={(e) => setQuantities({ ...quantities, [key]: Number(e.target.value) })} style={{ width: 70 }} /></td>
                  <td>{o.available && !o.priceOnRequest ? <button disabled={action.busy} onClick={() => void add(o)}>Add to cart</button> : <span className="muted">{o.reasons.join(' ')}</span>}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        </>
      ) : product.error ? null : <p className="muted">Loading…</p>}
    </div>
  );
}
