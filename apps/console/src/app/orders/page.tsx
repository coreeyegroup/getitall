/**
 * Orders: my orders as a buyer, a seller's orders for its staff, and every order in scope for GETITALL staff, with
 * each order's lines, payment and history.
 *
 * Why it exists: buyers follow their orders, sellers see only theirs, and city teams see every order in their places
 *   (Phase 3, "order split by seller").
 * Purpose: choose whose orders to list (mine, a seller I work for, or staff in scope), filter by status and number,
 *   open an order, and cancel one that may be cancelled.
 * Must never: decide permissions (the API does), or show a seller another seller's order.
 * Dependencies: ../../lib/*. Consumers: customers, account buyers, partner staff, operations teams.
 */
'use client';
import { useState } from 'react';
import { api, holds, query } from '../../lib/api';
import { money } from '../../lib/pricing';
import { Shell, useConsole } from '../../lib/shell';
import { Badge, Empty, ErrorNote, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

interface OrderRow { id: string; number: string; checkoutNumber: string; buyerName: string; organisationName: string | null; sellerName: string; nodeName: string; paymentMethod: string; status: string; totalGrossPaise: number; createdAt: string }
interface OrderDetail extends OrderRow {
  as: 'buyer' | 'seller' | 'staff'; statusReason: string | null; address: string; pincode: string | null; contactName: string; contactPhone: string;
  lines: Array<{ id: string; itemName: string; variantName: string; packName: string | null; quantity: number; units: number; unitGrossPaise: number; totalGrossPaise: number; gstRateBp: number; hsnSac: string | null }>;
  events: Array<{ status: string; note: string | null; actorLabel: string | null; at: string }>;
}
const STATUSES = ['awaiting_payment', 'placed', 'accepted', 'rejected', 'packed', 'dispatched', 'delivered', 'cancelled', 'returned'];

export default function OrdersPage() {
  return <Shell title="Orders"><Orders /></Shell>;
}

function Orders() {
  const { me } = useConsole();
  const staff = holds(me, 'orders:read');
  const partners = useLoad(() => api.get<{ data: Array<{ id: string; legalName: string; tradeName: string | null }> }>('/partners/mine').then((r) => r.data).catch(() => []), []);
  const [selectedId, select] = useQueryParam('id');
  const [view, setView] = useState<string>('mine');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const list = useLoad(() => (view === 'mine'
    ? api.get<{ data: OrderRow[] }>('/orders/mine').then((r) => r.data)
    : api.get<{ data: OrderRow[] }>(`/orders${query({ sellerId: view === 'staff' ? null : view, status: status || null, q: q.trim() || null })}`).then((r) => r.data)), [view, status, q]);
  const rows = (list.data ?? []).filter((o) => view !== 'mine' || !status || o.status === status);
  return (
    <div className="split">
      <div className="card">
        <div className="toolbar">
          <select aria-label="Whose orders" value={view} onChange={(e) => setView(e.target.value)}>
            <option value="mine">My orders</option>
            {(partners.data ?? []).map((p) => <option key={p.id} value={p.id}>Sold by {p.tradeName ?? p.legalName}</option>)}
            {staff ? <option value="staff">Every order in my places</option> : null}
          </select>
          <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any status</option>{STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}</select>
          {view !== 'mine' ? <input type="search" aria-label="Find" placeholder="Order, checkout or buyer" value={q} onChange={(e) => setQ(e.target.value)} /> : null}
        </div>
        <ErrorNote error={list.error} />
        {list.data ? (rows.length === 0 ? <Empty>No orders.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Order</th><th>Seller</th><th>Buyer</th><th>Total</th><th>Status</th></tr></thead>
            <tbody>{rows.map((o) => (
              <tr key={o.id} className={o.id === selectedId ? 'clickable selected' : 'clickable'} onClick={() => select(o.id)}>
                <td><b>{o.number}</b><div className="muted">{when(o.createdAt)}</div></td><td>{o.sellerName}</td><td>{o.organisationName ?? o.buyerName}<div className="muted">{o.nodeName}</div></td>
                <td>{money(o.totalGrossPaise)}<div className="muted">{o.paymentMethod === 'cod' ? 'cash on delivery' : 'online'}</div></td><td><Badge value={o.status} /></td>
              </tr>
            ))}</tbody>
          </table></div>
        )) : <p className="muted">Loading…</p>}
      </div>
      <div>{selectedId ? <OrderView key={selectedId} id={selectedId} onChanged={list.reload} /> : <div className="card"><Empty>Choose an order.</Empty></div>}</div>
    </div>
  );
}

function OrderView({ id, onChanged }: { id: string; onChanged: () => void }) {
  const order = useLoad(() => api.get<OrderDetail>(`/orders/${id}`), [id]);
  const action = useAction();
  const o = order.data;
  if (!o) return <div className="card"><ErrorNote error={order.error} />{order.error ? null : <p className="muted">Loading…</p>}</div>;
  const cancel = () => {
    const reason = window.prompt('Why cancel this order?');
    if (reason) void action.run(() => api.post(`/orders/${id}/cancel`, { reason }), () => { order.reload(); onChanged(); });
  };
  return (
    <div className="card">
      <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>{o.number}</h2><Badge value={o.status} /></div>
      <p className="muted">Checkout {o.checkoutNumber} · sold by {o.sellerName} · {o.paymentMethod === 'cod' ? 'cash on delivery' : 'paid online'}{o.statusReason ? ` · ${o.statusReason}` : ''}</p>
      <p>{o.contactName}, {o.contactPhone}<br />{o.address}{o.pincode ? ` ${o.pincode}` : ''}</p>
      <ErrorNote error={action.error} />
      <table>
        <thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Total</th><th>GST</th></tr></thead>
        <tbody>{o.lines.map((l) => (
          <tr key={l.id}><td>{l.itemName}<div className="muted">{l.variantName}{l.packName ? ` · ${l.packName}` : ''}{l.hsnSac ? ` · HSN ${l.hsnSac}` : ''}</div></td><td>{l.quantity}</td><td>{money(l.unitGrossPaise)}</td><td>{money(l.totalGrossPaise)}</td><td>{l.gstRateBp / 100}%</td></tr>
        ))}</tbody>
      </table>
      <p><b>Total {money(o.totalGrossPaise)}</b></p>
      {o.as !== 'seller' && ['awaiting_payment', 'placed', 'accepted', 'packed'].includes(o.status) ? <button className="ghost" onClick={cancel}>Cancel order</button> : null}
      <h3>History</h3>
      <ul>{o.events.map((e, i) => <li key={i}>{when(e.at)} · <Badge value={e.status} /> {e.note ?? ''} {e.actorLabel ? <span className="muted">({e.actorLabel})</span> : null}</li>)}</ul>
    </div>
  );
}
