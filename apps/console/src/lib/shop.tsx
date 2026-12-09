/**
 * Shared shop pieces: the cart shapes the API returns and the cart panel used by the shop and checkout screens.
 *
 * Why it exists: the shop and checkout screens show the same cart, split by seller, with the same problems.
 * Purpose: `Cart` and `CartLine` types; `CartPanel` (lines per seller, quantities, totals, problems).
 * Must never: compute prices or totals itself (it shows what the API answered).
 * Dependencies: react, ./api, ./pricing, ./ui. Consumers: app/shop, app/checkout.
 */
'use client';
import type { ReactNode } from 'react';
import { api } from './api';
import { money } from './pricing';
import { Empty, ErrorNote, useAction } from './ui';

export interface CartLine { id: string; variantId: string; packId: string | null; quantity: number; units: number; itemName: string; variantName: string; packName: string | null; sellerName: string | null; unitGrossPaise: number | null; totalGrossPaise: number | null; problems: string[] }
export interface Cart {
  id: string | null; organisationId: string | null; organisationName: string | null; nodeId: string | null; nodeName: string | null; pincode: string | null;
  lines: CartLine[]; sellers: Array<{ sellerId: string | null; sellerName: string; lines: CartLine[]; totalGrossPaise: number; gstPaise: number }>; totalGrossPaise: number; gstPaise: number; problems: string[]; ready: boolean;
}

export function CartPanel({ cart, error, account, onCart, footer }: { cart: Cart | null; error: unknown; account: string | null; onCart: (c: Cart) => void; footer?: ReactNode }) {
  const action = useAction();
  const setQty = (line: CartLine, quantity: number) => action.run(() => api.put<Cart>('/cart/lines', { organisationId: account, variantId: line.variantId, packId: line.packId, quantity }), onCart);
  return (
    <div className="card">
      <h2>Cart{cart?.organisationName ? ` for ${cart.organisationName}` : ''}</h2>
      <ErrorNote error={error ?? action.error} />
      {!cart ? <p className="muted">Loading…</p> : cart.lines.length === 0 ? <Empty>Your cart is empty. Find a product and add it.</Empty> : (
        <>
          {cart.sellers.map((s) => (
            <div key={s.sellerId ?? 'getitall'}>
              <h3>Sold by {s.sellerName}</h3>
              <table><tbody>{s.lines.map((l) => (
                <tr key={l.id}>
                  <td>{l.itemName}<div className="muted">{l.variantName}{l.packName ? ` · ${l.packName}` : ''}</div></td>
                  <td style={{ width: 90 }}><input type="number" aria-label={`Quantity of ${l.itemName}`} min={0} value={l.quantity} onChange={(e) => void setQty(l, Number(e.target.value))} style={{ width: 72 }} /></td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{money(l.totalGrossPaise)}<div><button className="link" disabled={action.busy} onClick={() => void setQty(l, 0)}>Remove</button></div></td>
                </tr>
              ))}</tbody></table>
              <p className="muted">Order from {s.sellerName}: {money(s.totalGrossPaise)} (GST {money(s.gstPaise)})</p>
            </div>
          ))}
          {cart.lines.filter((l) => l.totalGrossPaise === null).map((l) => (
            <p key={l.id}>{l.itemName} · {l.variantName} <button className="link" onClick={() => void setQty(l, 0)}>Remove</button></p>
          ))}
          <p><b>Total {money(cart.totalGrossPaise)}</b> <span className="muted">including GST {money(cart.gstPaise)}{cart.sellers.length > 1 ? ` · ${cart.sellers.length} orders, one per seller` : ''}</span></p>
        </>
      )}
      {cart?.problems.length && cart.lines.length ? <ul className="error">{cart.problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}
      {footer}
    </div>
  );
}
