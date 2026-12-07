/**
 * Quotes: prices offered to one account (or person) for a request, with Good, Better and Best options.
 *
 * Why it exists: institutions and services that need inspection buy on quotes; large discounts need a second person;
 *   an accepted quote becomes the price for that buyer (Phase 2 specification, "Quotes").
 * Purpose: list quotes by status; start one for an account and place; edit its lines (catalogue items get today's
 *   list price for comparison, free-text lines are allowed); send (or wait for approval when the discount is above
 *   the setting); record the buyer's answer; take a quote back to draft.
 * Must never: turn money into a floating-point number; decide permissions (the API does).
 * Dependencies: ../../lib/*. Consumers: institutional sales, pricing managers, readers.
 */
'use client';
import { Fragment, useState, type FormEvent } from 'react';
import { api, holds, query } from '../../lib/api';
import { percent, toBasisPoints } from '../../lib/catalogue';
import { AccountPicker, money, MoneyInput, VariantPicker, type QuoteDetail, type QuoteLine, type Quote, type VariantChoice } from '../../lib/pricing';
import { PlacePicker, Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

const STATUSES = ['draft', 'pending_approval', 'sent', 'accepted', 'rejected', 'expired'];
const OPTIONS = ['single', 'good', 'better', 'best'] as const;

export default function QuotesPage() {
  return <Shell title="Quotes"><Quotes /></Shell>;
}

function Quotes() {
  const { me } = useConsole();
  const canQuote = holds(me, 'pricing:quotes');
  const [status, setStatus] = useState('');
  const [selectedId, select] = useQueryParam('id');
  const [creating, setCreating] = useState(false);
  const quotes = useLoad(() => api.get<{ data: Quote[] }>(`/pricing/quotes${query({ status: status || null })}`).then((r) => r.data), [status]);
  return (
    <>
      <div className="split">
        <div className="card">
          <div className="toolbar">
            <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any status</option>{STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select>
            <span style={{ flex: 1 }} />
            {canQuote ? <button onClick={() => setCreating(true)}>New quote</button> : null}
          </div>
          <ErrorNote error={quotes.error} />
          {quotes.data ? (quotes.data.length === 0 ? <Empty>No quotes.</Empty> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Quote</th><th>For</th><th>Total</th><th>Status</th></tr></thead>
              <tbody>{quotes.data.map((q) => (
                <tr key={q.id} className={q.id === selectedId ? 'clickable selected' : 'clickable'} onClick={() => select(q.id)}>
                  <td><b>{q.number}</b> {q.title}<div className="muted">{when(q.createdAt)}</div></td><td>{q.organisationName ?? q.personName}<div className="muted">{q.nodeName}</div></td>
                  <td>{money(q.totalPaise)}</td><td><Badge value={q.status.replace('_', ' ')} /></td>
                </tr>
              ))}</tbody>
            </table></div>
          )) : <p className="muted">Loading…</p>}
        </div>
        <div>{selectedId ? <QuoteEditor key={selectedId} id={selectedId} canQuote={canQuote} onChanged={quotes.reload} /> : <div className="card"><Empty>Choose a quote.</Empty></div>}</div>
      </div>
      <Dialog title="New quote" open={creating} onClose={() => setCreating(false)}>
        {creating ? <NewQuote onDone={(q) => { setCreating(false); quotes.reload(); select(q.id); }} /> : null}
      </Dialog>
    </>
  );
}

function NewQuote({ onDone }: { onDone: (q: QuoteDetail) => void }) {
  const [form, setForm] = useState({ title: '', organisationId: null as string | null, nodeId: null as string | null, validUntil: '', terms: '' });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post<QuoteDetail>('/pricing/quotes', { title: form.title, organisationId: form.organisationId, nodeId: form.nodeId, ...(form.validUntil ? { validUntil: form.validUntil } : {}), ...(form.terms ? { terms: form.terms } : {}) }), onDone);
  };
  return (
    <form onSubmit={submit}>
      <Field label="Title"><input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required maxLength={200} placeholder="Housekeeping supplies for 2027" /></Field>
      <AccountPicker value={form.organisationId} onChange={(organisationId) => setForm({ ...form, organisationId })} />
      <Field label="Where it is needed"><PlacePicker value={form.nodeId} onChange={(nodeId) => setForm({ ...form, nodeId })} allowPlatform={false} /></Field>
      <Field label="Valid until" hint="Empty: the default validity setting"><input type="date" value={form.validUntil} onChange={(e) => setForm({ ...form, validUntil: e.target.value })} /></Field>
      <Field label="Terms"><textarea rows={3} value={form.terms} onChange={(e) => setForm({ ...form, terms: e.target.value })} maxLength={5000} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy || !form.organisationId || !form.nodeId}>Create quote</button>
    </form>
  );
}

type EditLine = QuoteLine & { choice: VariantChoice | null };

function QuoteEditor({ id, canQuote, onChanged }: { id: string; canQuote: boolean; onChanged: () => void }) {
  const quote = useLoad(() => api.get<QuoteDetail>(`/pricing/quotes/${id}`), [id]);
  const q = quote.data;
  if (quote.error) return <div className="card"><ErrorNote error={quote.error} /></div>;
  if (!q) return <div className="card"><p className="muted">Loading…</p></div>;
  return <QuoteBody key={`${q.id}:${q.version}`} q={q} canQuote={canQuote} onChanged={() => { quote.reload(); onChanged(); }} />;
}

function QuoteBody({ q, canQuote, onChanged }: { q: QuoteDetail; canQuote: boolean; onChanged: () => void }) {
  const [lines, setLines] = useState<EditLine[]>(q.lines.map((l) => ({ ...l, choice: null })));
  const [dirty, setDirty] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [option, setOption] = useState<string>('');
  const action = useAction();
  const editable = canQuote && q.status === 'draft';
  const change = (next: EditLine[]) => { setLines(next); setDirty(true); };
  const save = () => action.run(() => api.put<QuoteDetail>(`/pricing/quotes/${q.id}`, {
    version: q.version, lines: lines.map((l) => ({ option: l.option, variantId: l.choice?.variantId ?? l.variantId, packId: l.choice ? l.choice.packId : l.packId, description: l.description, quantity: l.quantity, pricePaise: l.pricePaise, gstRateBp: l.gstRateBp })),
  }), () => { setDirty(false); onChanged(); });
  const send = () => action.run(() => api.post<{ approvalRequired: boolean }>(`/pricing/quotes/${q.id}/send`), (r) => { setNotice(r.approvalRequired ? 'The discount is above the approval limit, so a second person must approve before it is sent.' : 'Sent.'); onChanged(); });
  const respond = (decision: 'accept' | 'reject' | 'withdraw') => action.run(() => api.post(`/pricing/quotes/${q.id}/respond`, { decision, ...(decision === 'accept' && option ? { option } : {}) }), onChanged);
  const options = [...new Set(q.lines.map((l) => l.option))];
  const totals = options.map((o) => [o, q.lines.filter((l) => l.option === o).reduce((sum, l) => sum + (l.pricePaise ?? 0) * l.quantity, 0)] as const);
  return (
    <>
      <div className="card">
        <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>{q.number} · {q.title}</h2><Badge value={q.status.replace('_', ' ')} /></div>
        <dl className="facts">
          <dt>For</dt><dd>{q.organisationName ?? q.personName}</dd>
          <dt>Where</dt><dd>{q.nodeName}</dd>
          <dt>Valid until</dt><dd>{q.validUntil ?? '—'}</dd>
          <dt>Largest discount</dt><dd>{q.maxDiscountBp ? `${percent(q.maxDiscountBp)}% below list price` : 'none'}</dd>
          {q.acceptedOption ? <><dt>Accepted</dt><dd>{q.acceptedOption}</dd></> : null}
          {totals.map(([o, t]) => <Fragment key={o}><dt>Total{o === 'single' ? '' : ` (${o})`}</dt><dd>{money(t)}</dd></Fragment>)}
        </dl>
        {q.terms ? <p className="muted">{q.terms}</p> : null}
        {notice ? <p className="notice">{notice}</p> : null}
        <ErrorNote error={action.error} />
        {canQuote ? (
          <div className="actions">
            {editable ? <button disabled={action.busy || !dirty} onClick={() => void save()}>Save lines</button> : null}
            {editable ? <button disabled={action.busy || dirty || !q.lines.length} onClick={() => void send()}>Send</button> : null}
            {q.status === 'sent' ? (
              <>
                {options.length > 1 ? <select aria-label="Option" value={option} onChange={(e) => setOption(e.target.value)}><option value="">Option…</option>{options.map((o) => <option key={o}>{o}</option>)}</select> : null}
                <button disabled={action.busy || (options.length > 1 && !option)} onClick={() => void respond('accept')}>Buyer accepted</button>
                <button className="secondary" disabled={action.busy} onClick={() => void respond('reject')}>Buyer declined</button>
              </>
            ) : null}
            {q.status === 'sent' || q.status === 'pending_approval' ? <button className="secondary" disabled={action.busy} onClick={() => void respond('withdraw')}>Back to draft</button> : null}
          </div>
        ) : null}
      </div>
      <div className="card">
        <h2>Lines</h2>
        {lines.length === 0 ? <Empty>No lines yet.</Empty> : null}
        {lines.map((l, i) => {
          const set = (patch: Partial<EditLine>) => change(lines.map((x, j) => (j === i ? { ...x, ...patch } : x)));
          return (
            <div className="card inset" key={l.id ?? `new-${i}`}>
              <fieldset disabled={!editable} style={{ border: 0, padding: 0, margin: 0 }}>
                {!l.variantId && !l.id && editable ? <VariantPicker value={l.choice} onChange={(choice) => set({ choice, description: choice ? `${choice.itemName}, ${choice.variantName}${choice.packName ? `, ${choice.packName}` : ''}` : l.description })} /> : null}
                <div className="row">
                  <Field label="Option"><select value={l.option} onChange={(e) => set({ option: e.target.value as EditLine['option'] })}>{OPTIONS.map((o) => <option key={o}>{o}</option>)}</select></Field>
                  <Field label="Description"><input value={l.description} onChange={(e) => set({ description: e.target.value })} maxLength={300} /></Field>
                  <Field label="Quantity"><input inputMode="numeric" value={l.quantity} onChange={(e) => set({ quantity: Number(e.target.value.replace(/\D/g, '')) || 1 })} /></Field>
                  <Field label="Price each (₹)" hint={l.listPricePaise ? `List ${money(l.listPricePaise)}` : l.variantId || l.choice ? 'Empty: the list price' : undefined}><MoneyInput value={l.pricePaise} onChange={(pricePaise) => set({ pricePaise })} /></Field>
                  {!l.variantId && !l.choice ? <Field label="GST %"><input inputMode="decimal" defaultValue={percent(l.gstRateBp)} onChange={(e) => { const bp = toBasisPoints(e.target.value); if (!Number.isNaN(bp)) set({ gstRateBp: bp }); }} /></Field> : null}
                  {editable ? <button type="button" className="link" onClick={() => change(lines.filter((_, j) => j !== i))}>Remove</button> : null}
                </div>
              </fieldset>
            </div>
          );
        })}
        {editable ? <button type="button" className="secondary" onClick={() => change([...lines, { option: 'single', variantId: null, packId: null, description: '', quantity: 1, pricePaise: null, gstRateBp: 1800, choice: null }])}>Add line</button> : null}
        {dirty ? <p className="muted">Unsaved changes.</p> : null}
      </div>
    </>
  );
}
