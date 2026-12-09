/**
 * Orders: my orders as a buyer, a seller's orders for its staff, and every order in scope for GETITALL staff, with
 * each order's lines, payment, shipment, invoice, returns, refunds and history.
 *
 * Why it exists: buyers follow their orders and return what they bought, sellers see and fulfil only theirs, and
 *   city teams see every order in their places (Phase 3, "order split by seller", "seller order flow", "returns").
 * Purpose: choose whose orders to list (mine, a seller I work for, or staff in scope), filter by status and number,
 *   open an order; cancel one that may be cancelled; as its seller or staff accept, reject, pack, dispatch (manual
 *   courier with AWB, or the sandbox courier off production) and update tracking; as the buyer ask for a return; as
 *   seller or staff approve, reject and receive returns; open the invoice and credit notes; as finance record a bank
 *   transfer for a cash refund or send a failed refund again.
 * Must never: decide permissions (the API does), show a seller another seller's order, or send an amount.
 * Dependencies: ../../lib/*. Consumers: customers, account buyers, partner staff, operations teams.
 */
'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api, holds, query } from '../../lib/api';
import { money } from '../../lib/pricing';
import { Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

interface OrderRow { id: string; number: string; checkoutNumber: string; buyerName: string; organisationName: string | null; sellerName: string; nodeName: string; paymentMethod: string; status: string; totalGrossPaise: number; createdAt: string }
interface OrderDetail extends OrderRow {
  as: 'buyer' | 'seller' | 'staff'; statusReason: string | null; address: string; pincode: string | null; contactName: string; contactPhone: string;
  lines: Array<{ id: string; itemName: string; variantName: string; packName: string | null; quantity: number; units: number; unitGrossPaise: number; totalGrossPaise: number; gstRateBp: number; hsnSac: string | null; returnDays: number | null }>;
  events: Array<{ status: string; note: string | null; actorLabel: string | null; at: string }>;
  shipment: { id: string; number: string; courierName: string; awb: string; trackingUrl: string | null; status: string; deliveredAt: string | null } | null;
  tracking: Array<{ status: string; note: string | null; source: string; at: string }>;
  returns: Array<{ id: string; number: string; status: string; reason: string; decisionNote: string | null; restocked: boolean | null; totalGrossPaise: number; createdAt: string }>;
  documents: Array<{ id: string; kind: 'invoice' | 'credit_note'; number: string; totalPaise: number; issuedAt: string }>;
  refunds: Array<{ id: string; number: string; cause: string; amountPaise: number; route: string; status: string; reference: string | null; failureReason: string | null }>;
  canManage: boolean; canReturn: boolean;
}
const NEXT_TRACKING: Record<string, string[]> = {
  booked: ['in_transit', 'out_for_delivery', 'delivered', 'failed'], in_transit: ['out_for_delivery', 'delivered', 'failed'],
  out_for_delivery: ['in_transit', 'delivered', 'failed'], failed: ['in_transit', 'out_for_delivery', 'delivered', 'returned_to_seller'],
};
const STATUSES = ['awaiting_payment', 'placed', 'accepted', 'rejected', 'packed', 'dispatched', 'delivered', 'cancelled', 'returned'];

export default function OrdersPage() {
  return <Shell title="Orders"><Orders /></Shell>;
}

function Orders() {
  const { me } = useConsole();
  const staff = holds(me, 'orders:read');
  const partners = useLoad(() => api.get<{ data: Array<{ id: string; legalName: string; tradeName: string | null }> }>('/partners/mine').then((r) => r.data).catch(() => []), []);
  const [selectedId, select] = useQueryParam('id');
  const params = useSearchParams();
  // Staff land on every order in their places (the work queue); buyers and partners on their own.
  const [view, setView] = useState<string>(params.get('view') ?? (staff ? 'staff' : 'mine'));
  const [status, setStatus] = useState(params.get('status') ?? '');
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
  const { me } = useConsole();
  const order = useLoad(() => api.get<OrderDetail>(`/orders/${id}`), [id]);
  const action = useAction();
  const [dialog, setDialog] = useState<'dispatch' | 'return' | null>(null);
  const o = order.data;
  if (!o) return <div className="card"><ErrorNote error={order.error} />{order.error ? null : <p className="muted">Loading…</p>}</div>;
  const done = () => { order.reload(); onChanged(); };
  const post = (path: string, body: unknown = {}) => void action.run(() => api.post(path, body), done);
  const ask = (question: string, path: string, key: string) => {
    const answer = window.prompt(question);
    if (answer) post(path, { [key]: answer });
  };
  const finance = holds(me, 'payments:refund');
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
      <div className="toolbar">
        {o.canManage && o.status === 'placed' ? <button disabled={action.busy} onClick={() => post(`/orders/${id}/accept`)}>Accept</button> : null}
        {o.canManage && o.status === 'accepted' ? <button disabled={action.busy} onClick={() => post(`/orders/${id}/pack`)}>Mark packed</button> : null}
        {o.canManage && o.status === 'packed' ? <button disabled={action.busy} onClick={() => setDialog('dispatch')}>Dispatch</button> : null}
        {o.canManage && ['placed', 'accepted', 'packed'].includes(o.status) ? <button className="ghost" onClick={() => ask('Why reject this order? The buyer is told, and money paid online goes back.', `/orders/${id}/reject`, 'reason')}>Reject</button> : null}
        {o.as !== 'seller' && ['awaiting_payment', 'placed', 'accepted', 'packed'].includes(o.status) ? <button className="ghost" onClick={() => ask('Why cancel this order? Money paid online goes back.', `/orders/${id}/cancel`, 'reason')}>Cancel order</button> : null}
        {o.canReturn ? <button className="ghost" onClick={() => setDialog('return')}>Return items</button> : null}
      </div>

      {o.shipment ? (
        <>
          <h3>Shipment</h3>
          <p>{o.shipment.number} · {o.shipment.courierName} · AWB <b>{o.shipment.awb}</b> · <Badge value={o.shipment.status} />{o.shipment.trackingUrl ? <> · <a href={o.shipment.trackingUrl} target="_blank" rel="noreferrer">Track</a></> : null}</p>
          {o.canManage && NEXT_TRACKING[o.shipment.status] ? (
            <div className="toolbar">
              {NEXT_TRACKING[o.shipment.status].map((status) => (
                <button key={status} className="ghost" disabled={action.busy} onClick={() => post(`/orders/${id}/tracking`, { status, note: window.prompt(`Note for "${status.replace(/_/g, ' ')}" (optional)`) || undefined })}>{status.replace(/_/g, ' ')}</button>
              ))}
            </div>
          ) : null}
          <ul>{o.tracking.map((t, i) => <li key={i}>{when(t.at)} · {t.status.replace(/_/g, ' ')}{t.note ? ` · ${t.note}` : ''} <span className="muted">({t.source})</span></li>)}</ul>
        </>
      ) : null}

      {o.documents.length ? (
        <>
          <h3>Invoice and credit notes</h3>
          <ul>{o.documents.map((d) => <li key={d.id}><Link href={`/invoice/?id=${d.id}`} target="_blank">{d.kind === 'invoice' ? 'Tax invoice' : 'Credit note'} {d.number}</Link> · {money(d.totalPaise)} · {when(d.issuedAt)}</li>)}</ul>
        </>
      ) : null}

      {o.returns.length ? (
        <>
          <h3>Returns</h3>
          <table>
            <thead><tr><th>Return</th><th>Amount</th><th>Status</th><th /></tr></thead>
            <tbody>{o.returns.map((r) => (
              <tr key={r.id}>
                <td><b>{r.number}</b><div className="muted">{r.reason}{r.decisionNote ? ` · ${r.decisionNote}` : ''}</div></td><td>{money(r.totalGrossPaise)}</td>
                <td><Badge value={r.status} />{r.restocked === false ? <div className="muted">not restocked</div> : null}</td>
                <td>{o.canManage && r.status === 'requested' ? <>
                  <button className="ghost" onClick={() => post(`/returns/${r.id}/decide`, { decision: 'approved' })}>Approve</button>
                  <button className="ghost" onClick={() => { const note = window.prompt('Why reject this return?'); if (note) post(`/returns/${r.id}/decide`, { decision: 'rejected', note }); }}>Reject</button>
                </> : null}
                {o.canManage && r.status === 'approved' ? <>
                  <button className="ghost" onClick={() => post(`/returns/${r.id}/receive`, { restock: true })}>Received, back in stock</button>
                  <button className="ghost" onClick={() => post(`/returns/${r.id}/receive`, { restock: false, note: window.prompt('What is wrong with it?') || undefined })}>Received, not sellable</button>
                </> : null}</td>
              </tr>
            ))}</tbody>
          </table>
        </>
      ) : null}

      {o.refunds.length ? (
        <>
          <h3>Refunds</h3>
          <ul>{o.refunds.map((r) => (
            <li key={r.id}>{r.number} · {money(r.amountPaise)} · {r.cause.replace(/_/g, ' ')} · {r.route === 'gateway' ? 'to the original payment' : 'by bank transfer'} · <Badge value={r.status} />
              {r.reference ? <span className="muted"> · ref {r.reference}</span> : null}{r.failureReason ? <span className="muted"> · {r.failureReason}</span> : null}
              {finance && r.status === 'awaiting_transfer' ? <button className="ghost" onClick={() => ask('Bank reference (UTR) of the transfer', `/payments/refunds/${r.id}/transferred`, 'reference')}>Record transfer</button> : null}
              {finance && r.status === 'failed' ? <button className="ghost" onClick={() => post(`/payments/refunds/${r.id}/retry`)}>Send again</button> : null}
            </li>
          ))}</ul>
        </>
      ) : null}

      <h3>History</h3>
      <ul>{o.events.map((e, i) => <li key={i}>{when(e.at)} · <Badge value={e.status} /> {e.note ?? ''} {e.actorLabel ? <span className="muted">({e.actorLabel})</span> : null}</li>)}</ul>
      <DispatchDialog open={dialog === 'dispatch'} orderId={id} onClose={() => setDialog(null)} onDone={() => { setDialog(null); done(); }} />
      <ReturnDialog open={dialog === 'return'} order={o} onClose={() => setDialog(null)} onDone={() => { setDialog(null); done(); }} />
    </div>
  );
}

function DispatchDialog({ open, orderId, onClose, onDone }: { open: boolean; orderId: string; onClose: () => void; onDone: () => void }) {
  const action = useAction();
  const [courier, setCourier] = useState<'manual' | 'sandbox'>('manual');
  const [courierName, setCourierName] = useState('');
  const [awb, setAwb] = useState('');
  const [trackingUrl, setTrackingUrl] = useState('');
  const submit = () => void action.run(() => api.post(`/orders/${orderId}/dispatch`, { courier, courierName: courierName || undefined, awb: awb || undefined, trackingUrl: trackingUrl || undefined }), onDone);
  return (
    <Dialog title="Dispatch" open={open} onClose={onClose}>
      <ErrorNote error={action.error} />
      <Field label="Courier"><select value={courier} onChange={(e) => setCourier(e.target.value as 'manual' | 'sandbox')}><option value="manual">A courier or our own delivery</option><option value="sandbox">Sandbox courier (testing only)</option></select></Field>
      {courier === 'manual' ? <>
        <Field label="Courier name" hint="Or “Own delivery”"><input value={courierName} onChange={(e) => setCourierName(e.target.value)} /></Field>
        <Field label="AWB or delivery note number"><input value={awb} onChange={(e) => setAwb(e.target.value)} /></Field>
        <Field label="Tracking link" hint="Optional, https://…"><input value={trackingUrl} onChange={(e) => setTrackingUrl(e.target.value)} /></Field>
      </> : null}
      <p className="muted">The stock leaves the location it was held at, and the tax invoice is issued now.</p>
      <button disabled={action.busy} onClick={submit}>Dispatch and issue invoice</button>
    </Dialog>
  );
}

function ReturnDialog({ open, order, onClose, onDone }: { open: boolean; order: OrderDetail; onClose: () => void; onDone: () => void }) {
  const action = useAction();
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const lines = order.lines.filter((l) => l.returnDays !== null);
  const submit = () => {
    const picked = lines.map((l) => ({ lineId: l.id, quantity: Number.parseInt(quantities[l.id] ?? '0', 10) })).filter((l) => l.quantity > 0);
    void action.run(() => api.post(`/orders/${order.id}/returns`, { reason, lines: picked }), onDone);
  };
  return (
    <Dialog title="Return items" open={open} onClose={onClose}>
      <ErrorNote error={action.error} />
      {lines.map((l) => (
        <Field key={l.id} label={`${l.itemName} · ${l.variantName}`} hint={`Bought ${l.quantity}; returns within ${l.returnDays} days of delivery`}>
          <input type="number" min={0} max={l.quantity} value={quantities[l.id] ?? ''} onChange={(e) => setQuantities({ ...quantities, [l.id]: e.target.value })} />
        </Field>
      ))}
      <Field label="Why are you returning them?"><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <button disabled={action.busy} onClick={submit}>Ask for the return</button>
    </Dialog>
  );
}
