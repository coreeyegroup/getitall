/**
 * Checkout: the cart split by seller, the delivery address and phone, the way to pay, and the payment itself.
 *
 * Why it exists: the customer pays once for orders from several sellers; the server freezes prices, holds stock and
 *   opens the gateway payment (Phase 3, "checkout").
 * Purpose: show the cart and its problems; place the checkout with an idempotency key (a double click places one);
 *   then show the orders and the payment: pay in the sandbox (test servers), check a gateway payment, or see the
 *   cash-on-delivery confirmation.
 * Must never: send a price or total (the server computes them), decide permissions, or claim a payment the server has
 *   not confirmed.
 * Dependencies: ../../lib/*. Consumers: customers, account buyers.
 */
'use client';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { api, query } from '../../lib/api';
import { money } from '../../lib/pricing';
import { Shell, useConsole } from '../../lib/shell';
import { CartPanel, type Cart } from '../../lib/shop';
import { Badge, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

interface Checkout {
  id: string; number: string; status: string; paymentMethod: string; totalGrossPaise: number; expiresAt: string | null; nodeName: string; address: string;
  orders: Array<{ id: string; number: string; sellerName: string; status: string; statusReason: string | null; totalGrossPaise: number }>;
  payment: { gateway: string; status: string; amountPaise: number; failureReason: string | null } | null;
  paymentClient?: Record<string, string | number> | null;
}

export default function CheckoutPage() {
  return <Shell title="Checkout"><CheckoutScreen /></Shell>;
}

function newKey() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `co-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function CheckoutScreen() {
  const { me } = useConsole();
  const [account] = useQueryParam('account');
  const [checkoutId, setCheckoutId] = useQueryParam('id');
  const cart = useLoad(() => api.get<Cart & { version: number }>(`/cart${query({ organisationId: account })}`), [account]);
  const [form, setForm] = useState({ address: '', contactName: me?.person.name ?? '', contactPhone: '', paymentMethod: 'online' });
  const [key] = useState(newKey);
  const action = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!cart.data) return;
    void action.run(() => api.post<Checkout>('/checkout', { ...form, organisationId: account, idempotencyKey: key, cartVersion: cart.data!.version }), (c) => setCheckoutId(c.id));
  };
  if (checkoutId) return <CheckoutView id={checkoutId} />;
  if (cart.data && cart.data.lines.length === 0) {
    return <div className="card"><Empty>Your cart is empty. <Link href={`/shop/${query({ account })}`}>Go to the shop</Link> or <Link href="/orders/">see your orders</Link>.</Empty></div>;
  }
  return (
    <div className="split">
      <CartPanel cart={cart.data} error={cart.error} account={account} onCart={(c) => cart.setData(c as Cart & { version: number })} />
      <div className="card">
        <h2>Deliver and pay</h2>
        <form onSubmit={submit}>
          <Field label="Delivery address"><textarea rows={3} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} required minLength={5} maxLength={500} /></Field>
          <div className="row">
            <Field label="Name"><input value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} maxLength={120} /></Field>
            <Field label="Mobile number"><input value={form.contactPhone} onChange={(e) => setForm({ ...form, contactPhone: e.target.value })} required inputMode="tel" /></Field>
          </div>
          <Field label="Pay">
            <select value={form.paymentMethod} onChange={(e) => setForm({ ...form, paymentMethod: e.target.value })}>
              <option value="online">Online (UPI, card, net banking)</option><option value="cod">Cash on delivery</option>
            </select>
          </Field>
          <ErrorNote error={action.error} />
          <button disabled={action.busy || !cart.data?.ready}>Place order{cart.data ? ` · ${money(cart.data.totalGrossPaise)}` : ''}</button>
          {cart.data && !cart.data.ready ? <p className="muted">Fix the problems in the cart first. <Link href={`/shop/${query({ account })}`}>Back to the shop</Link></p> : null}
        </form>
      </div>
    </div>
  );
}

function CheckoutView({ id }: { id: string }) {
  const checkout = useLoad(() => api.get<Checkout>(`/checkout/${id}`), [id]);
  const action = useAction();
  const c = checkout.data;
  const pay = (outcome: 'success' | 'failure') => action.run(() => api.post<Checkout>(`/checkout/${id}/sandbox-pay`, { outcome }), (r) => checkout.setData(r));
  const confirm = () => action.run(() => api.post<Checkout>(`/checkout/${id}/confirm`), (r) => checkout.setData(r));
  if (!c) return <div className="card"><ErrorNote error={checkout.error} />{checkout.error ? null : <p className="muted">Loading…</p>}</div>;
  return (
    <div className="card">
      <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>{c.number}</h2><Badge value={c.status} /></div>
      <p className="muted">{money(c.totalGrossPaise)} · {c.paymentMethod === 'cod' ? 'cash on delivery' : 'online'} · {c.nodeName}{c.expiresAt && c.status === 'awaiting_payment' ? ` · pay before ${when(c.expiresAt)}` : ''}</p>
      <ErrorNote error={action.error} />
      <table><tbody>{c.orders.map((o) => (
        <tr key={o.id}><td><Link href={`/orders/?id=${o.id}`}>{o.number}</Link></td><td>Sold by {o.sellerName}</td><td>{money(o.totalGrossPaise)}</td><td><Badge value={o.status} />{o.statusReason ? <div className="muted">{o.statusReason}</div> : null}</td></tr>
      ))}</tbody></table>
      {c.payment ? <p>Payment: <Badge value={c.payment.status} /> {c.payment.gateway !== 'cod' ? `through ${c.payment.gateway}` : ''}{c.payment.failureReason ? ` · last attempt: ${c.payment.failureReason}` : ''}</p> : null}
      {c.status === 'awaiting_payment' && c.payment?.gateway === 'sandbox' ? (
        <div className="actions">
          <button disabled={action.busy} onClick={() => void pay('success')}>Pay in the sandbox</button>
          <button className="ghost" disabled={action.busy} onClick={() => void pay('failure')}>Fail a sandbox payment</button>
          <span className="muted">Test server: no money moves.</span>
        </div>
      ) : null}
      {c.status === 'awaiting_payment' && c.payment && c.payment.gateway !== 'sandbox' ? (
        <div className="actions"><button disabled={action.busy} onClick={() => void confirm()}>I have paid: check the payment</button><span className="muted">Pay in the {c.payment.gateway} window on the customer website or app.</span></div>
      ) : null}
      {c.status === 'paid' || c.status === 'placed' ? <p><b>Thank you. Your order{c.orders.length > 1 ? 's are' : ' is'} placed.</b> <Link href="/orders/">See my orders</Link></p> : null}
    </div>
  );
}
