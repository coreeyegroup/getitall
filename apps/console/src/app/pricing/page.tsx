/**
 * Price lists: who a list is for, where it applies, its lines with volume breaks, and rules that generate lines.
 *
 * Why it exists: retail, business and institutional prices are kept by the pricing team without a developer, and
 *   every price must be explainable (Phase 2 specification, "Pricing").
 * Purpose: list and filter price lists; create one (everyone, a buyer type, a buyer group or one account; a place;
 *   GST included or not; dates); add or change lines (variant, pack, price, struck-through price, breaks,
 *   quantities); see a line's history; activate or retire a list; create and apply rules (for example business =
 *   retail − 8%, rounded to ₹…9).
 * Must never: turn money into a floating-point number; decide permissions (the API does).
 * Dependencies: ../../lib/*. Consumers: pricing managers, readers.
 */
'use client';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { api, holds, query } from '../../lib/api';
import { percent, toBasisPoints } from '../../lib/catalogue';
import { BUYER_TYPES, money, MoneyInput, TARGETS, VariantPicker, type Break, type BuyerGroup, type Organisation, type PriceLine, type PriceList, type PriceListDetail, type VariantChoice } from '../../lib/pricing';
import { PlacePicker, Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

export default function PricingPage() {
  return <Shell title="Price lists"><Lists /></Shell>;
}

const targetText = (l: PriceList) =>
  l.targetType === 'everyone' ? 'Everyone' : l.targetType === 'buyer_type' ? `${l.targetBuyerType} buyers` : l.targetType === 'group' ? `Group: ${l.targetGroupName}` : `Account: ${l.targetOrganisationName}`;

function Lists() {
  const { me } = useConsole();
  const canManage = holds(me, 'pricing:manage');
  const [selectedId, select] = useQueryParam('id');
  const [status, setStatus] = useState('');
  const [creating, setCreating] = useState(false);
  const lists = useLoad(() => api.get<{ data: PriceList[] }>(`/pricing/lists${query({ status: status || null })}`).then((r) => r.data), [status]);
  return (
    <>
      <div className="split">
        <div className="card">
          <div className="toolbar">
            <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any status</option><option value="draft">Draft</option><option value="active">Active</option><option value="retired">Retired</option></select>
            <span style={{ flex: 1 }} />
            <Link href="/price-check/">Why this price?</Link>
            {canManage ? <button onClick={() => setCreating(true)}>New price list</button> : null}
          </div>
          <ErrorNote error={lists.error} />
          {lists.data ? (lists.data.length === 0 ? <Empty>No price lists yet. Start with one for everyone, with GST included.</Empty> : (
            <div className="table-wrap"><table>
              <thead><tr><th>List</th><th>For</th><th>Where</th><th>Lines</th><th>Status</th></tr></thead>
              <tbody>{lists.data.map((l) => (
                <tr key={l.id} className={l.id === selectedId ? 'clickable selected' : 'clickable'} onClick={() => select(l.id)}>
                  <td><b>{l.name}</b><div className="muted mono">{l.code}</div>{l.sellerName ? <div className="muted">Seller: {l.sellerName}</div> : null}</td><td>{targetText(l)}</td><td>{l.nodeName ?? 'Whole platform'}</td><td>{l.lineCount ?? 0}</td><td><Badge value={l.status} /></td>
                </tr>
              ))}</tbody>
            </table></div>
          )) : <p className="muted">Loading…</p>}
        </div>
        <div>{selectedId ? <ListDetail key={selectedId} id={selectedId} canManage={canManage} onChanged={lists.reload} /> : <div className="card"><Empty>Choose a price list to see its prices.</Empty></div>}</div>
      </div>
      <Dialog title="New price list" open={creating} onClose={() => setCreating(false)}>
        {creating ? <ListForm onDone={(l) => { setCreating(false); lists.reload(); select(l.id); }} /> : null}
      </Dialog>
    </>
  );
}

function ListForm({ onDone }: { onDone: (l: PriceListDetail) => void }) {
  const [form, setForm] = useState({ name: '', code: '', targetType: 'everyone', targetBuyerType: 'business', targetGroupId: '', targetOrganisationId: '', nodeId: null as string | null, includesGst: true, validFrom: '', validTo: '', note: '', sellerId: '' });
  const partners = useLoad(() => api.get<{ data: Array<{ id: string; number: string; legalName: string; tradeName: string | null; status: string }> }>('/partners?limit=500').then((r) => r.data.filter((p) => p.status !== 'closed')).catch(() => []), []);
  const groups = useLoad(() => api.get<{ data: BuyerGroup[] }>('/accounts/groups').then((r) => r.data.filter((g) => g.status === 'active')), []);
  const accounts = useLoad(() => api.get<{ data: Organisation[] }>('/accounts/organisations?limit=500').then((r) => r.data.filter((o) => o.status !== 'closed')), []);
  const { busy, error, run } = useAction();
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post<PriceListDetail>('/pricing/lists', {
      code: form.code, name: form.name, targetType: form.targetType, nodeId: form.nodeId, includesGst: form.includesGst,
      ...(form.targetType === 'buyer_type' ? { targetBuyerType: form.targetBuyerType } : {}),
      ...(form.targetType === 'group' ? { targetGroupId: form.targetGroupId } : {}),
      ...(form.targetType === 'organisation' ? { targetOrganisationId: form.targetOrganisationId } : {}),
      ...(form.validFrom ? { validFrom: new Date(form.validFrom).toISOString() } : {}), ...(form.validTo ? { validTo: new Date(form.validTo).toISOString() } : {}),
      ...(form.note.trim() ? { note: form.note.trim() } : {}), ...(form.sellerId ? { sellerId: form.sellerId } : {}),
    }), onDone);
  };
  return (
    <form onSubmit={submit}>
      <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value, code: form.code && form.code !== slug(form.name) ? form.code : slug(e.target.value) })} required maxLength={120} /></Field>
      <Field label="Code" hint="Unique; lower-case letters, digits and dashes"><input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toLowerCase() })} required pattern="[a-z0-9][a-z0-9\-]{1,59}" /></Field>
      <Field label="For">
        <select value={form.targetType} onChange={(e) => setForm({ ...form, targetType: e.target.value })}>{Object.entries(TARGETS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      </Field>
      {form.targetType === 'buyer_type' ? <Field label="Buyer type"><select value={form.targetBuyerType} onChange={(e) => setForm({ ...form, targetBuyerType: e.target.value })}>{BUYER_TYPES.map((t) => <option key={t}>{t}</option>)}</select></Field> : null}
      {form.targetType === 'group' ? (
        <Field label="Buyer group"><select value={form.targetGroupId} onChange={(e) => setForm({ ...form, targetGroupId: e.target.value })} required><option value="">Choose…</option>{groups.data?.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
      ) : null}
      {form.targetType === 'organisation' ? (
        <Field label="Account"><select value={form.targetOrganisationId} onChange={(e) => setForm({ ...form, targetOrganisationId: e.target.value })} required><option value="">Choose…</option>{accounts.data?.map((o) => <option key={o.id} value={o.id}>{o.legalName}</option>)}</select></Field>
      ) : null}
      <Field label="Seller" hint="GETITALL, or a partner whose offers use this list">
        <select aria-label="Seller" value={form.sellerId} onChange={(e) => setForm({ ...form, sellerId: e.target.value })}><option value="">GETITALL</option>{partners.data?.map((p) => <option key={p.id} value={p.id}>{p.tradeName ?? p.legalName} ({p.number})</option>)}</select>
      </Field>
      <Field label="Where" hint="A narrower place beats a wider one for the same buyer"><PlacePicker value={form.nodeId} onChange={(nodeId) => setForm({ ...form, nodeId })} /></Field>
      <label className="checks"><span><input type="checkbox" checked={form.includesGst} onChange={(e) => setForm({ ...form, includesGst: e.target.checked })} /> Prices include GST</span></label>
      <div className="row">
        <Field label="Starts" hint="Optional: schedule a change"><input type="datetime-local" value={form.validFrom} onChange={(e) => setForm({ ...form, validFrom: e.target.value })} /></Field>
        <Field label="Ends" hint="Optional"><input type="datetime-local" value={form.validTo} onChange={(e) => setForm({ ...form, validTo: e.target.value })} /></Field>
      </div>
      <Field label="Note"><input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} maxLength={500} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Create price list</button>
    </form>
  );
}

function ListDetail({ id, canManage, onChanged }: { id: string; canManage: boolean; onChanged: () => void }) {
  const list = useLoad(() => api.get<PriceListDetail>(`/pricing/lists/${id}`), [id]);
  const [dialog, setDialog] = useState<null | { kind: 'line'; line?: PriceLine } | { kind: 'history'; line: PriceLine } | { kind: 'rule' }>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const action = useAction();
  const l = list.data;
  if (list.error) return <div className="card"><ErrorNote error={list.error} /></div>;
  if (!l) return <div className="card"><p className="muted">Loading…</p></div>;
  const refresh = () => { list.reload(); onChanged(); };
  const setStatus = (status: 'active' | 'retired') => {
    if (status === 'retired' && !window.confirm(`Retire ${l.name}? Its prices stop applying.`)) return;
    void action.run(() => api.patch(`/pricing/lists/${l.id}`, { version: l.version, status }), refresh);
  };
  const retireLine = (line: PriceLine) => {
    if (!window.confirm(`Remove the price for ${line.itemName} ${line.variantName}?`)) return;
    void action.run(() => api.post(`/pricing/lines/${line.id}/retire`), refresh);
  };
  const applyRule = (ruleId: string) => void action.run(() => api.post<{ approvalRequired: boolean; generated: number; kept: number; skipped: string[] }>(`/pricing/rules/${ruleId}/apply`), (r) => {
    setNotice(r.approvalRequired ? 'Some prices move more than the change limit, so the whole update waits for a second person under Approvals.' : `${r.generated} prices generated; ${r.kept} set by hand were kept.${r.skipped.length ? ` Skipped: ${r.skipped.join(' ')}` : ''}`);
    refresh();
  });
  const editable = canManage && l.status !== 'retired';
  return (
    <>
      <div className="card">
        <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>{l.name}</h2><Badge value={l.status} /></div>
        <dl className="facts">
          <dt>For</dt><dd>{targetText(l)}</dd>
          <dt>Where</dt><dd>{l.nodeName ? `${l.nodeName} (${l.nodeLevel})` : 'Whole platform'}</dd>
          <dt>Prices</dt><dd>{l.includesGst ? 'include GST' : 'exclude GST'}</dd>
          <dt>Valid</dt><dd>{l.validFrom || l.validTo ? `${l.validFrom ? when(l.validFrom) : 'now'} to ${l.validTo ? when(l.validTo) : 'open'}` : 'always'}</dd>
          {l.note ? <><dt>Note</dt><dd>{l.note}</dd></> : null}
        </dl>
        {notice ? <p className="notice">{notice}</p> : null}
        <ErrorNote error={action.error} />
        {editable ? (
          <div className="actions">
            <button onClick={() => setDialog({ kind: 'line' })}>Add price</button>
            {l.status === 'draft' ? <button className="secondary" disabled={action.busy} onClick={() => setStatus('active')}>Make active</button> : null}
            <button className="secondary" onClick={() => setDialog({ kind: 'rule' })}>Add rule</button>
            <button className="danger" disabled={action.busy} onClick={() => setStatus('retired')}>Retire</button>
          </div>
        ) : null}
        {l.status === 'draft' ? <p className="muted">A draft list does not apply yet. Changes to an active list beyond the change limit wait for a second person.</p> : null}
      </div>
      <div className="card">
        <h2>Prices</h2>
        {l.lines.length === 0 ? <Empty>No prices yet.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Item</th><th>Price</th><th>Breaks</th><th>Order</th><th /></tr></thead>
            <tbody>{l.lines.map((line) => (
              <tr key={line.id}>
                <td>{line.itemName}<div className="muted">{line.variantName}{line.packName ? ` · ${line.packName}` : ''}{line.mrpPaise !== null ? ` · MRP ${money(line.mrpPaise)}` : ''}</div></td>
                <td><b>{money(line.pricePaise)}</b>{line.strikePaise ? <div className="muted"><s>{money(line.strikePaise)}</s></div> : null}<div className="muted">{line.source === 'rule' ? 'from rule' : 'set by hand'}{line.approvalId ? ' · change waiting' : ''}</div></td>
                <td>{line.breaks.length ? line.breaks.map((b) => `${b.minQty}+: ${money(b.pricePaise)}`).join(', ') : '—'}</td>
                <td>{line.minQty}{line.maxQty ? `–${line.maxQty}` : '+'}{line.stepQty > 1 ? ` by ${line.stepQty}` : ''}</td>
                <td><span className="actions">
                  {editable ? <button className="link" onClick={() => setDialog({ kind: 'line', line })}>Change</button> : null}
                  <button className="link" onClick={() => setDialog({ kind: 'history', line })}>History</button>
                  {editable ? <button className="link" onClick={() => retireLine(line)}>Remove</button> : null}
                </span></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      <div className="card">
        <h2>Rules</h2>
        {l.rules.length === 0 ? <Empty>No rules. A rule fills a list from another, for example business = retail − 8%.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Rule</th><th>From → to</th><th>Change</th><th /></tr></thead>
            <tbody>{l.rules.map((r) => (
              <tr key={r.id}>
                <td>{r.name} {r.status !== 'active' ? <Badge value={r.status} /> : null}<div className="muted">{r.lastAppliedAt ? `applied ${when(r.lastAppliedAt)}` : 'never applied'}</div></td>
                <td>{r.sourceListName} → {r.targetListName}</td>
                <td>{r.adjustmentBp >= 0 ? '+' : '−'}{percent(Math.abs(r.adjustmentBp))}%{r.rounding !== 'none' ? `, rounded to ${r.rounding === 'nine' ? '₹…9' : 'the rupee'}` : ''}</td>
                <td>{canManage && r.status === 'active' && r.targetListId === l.id ? <button className="link" disabled={action.busy} onClick={() => applyRule(r.id)}>Apply now</button> : null}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      <Dialog title={dialog?.kind === 'line' && dialog.line ? `Change ${dialog.line.itemName} ${dialog.line.variantName}` : 'Add a price'} open={dialog?.kind === 'line'} onClose={() => setDialog(null)}>
        {dialog?.kind === 'line' ? <LineForm list={l} line={dialog.line} onDone={(message) => { setDialog(null); setNotice(message); refresh(); }} /> : null}
      </Dialog>
      <Dialog title={dialog?.kind === 'history' ? `History of ${dialog.line.itemName} ${dialog.line.variantName}` : 'History'} open={dialog?.kind === 'history'} onClose={() => setDialog(null)}>
        {dialog?.kind === 'history' ? <History lineId={dialog.line.id} /> : null}
      </Dialog>
      <Dialog title={`Add a rule that fills ${l.name}`} open={dialog?.kind === 'rule'} onClose={() => setDialog(null)}>
        {dialog?.kind === 'rule' ? <RuleForm target={l} onDone={() => { setDialog(null); refresh(); }} /> : null}
      </Dialog>
    </>
  );
}

function LineForm({ list, line, onDone }: { list: PriceListDetail; line?: PriceLine; onDone: (message: string) => void }) {
  const [choice, setChoice] = useState<VariantChoice | null>(line ? { itemId: line.itemId, itemName: line.itemName, variantId: line.variantId, variantName: line.variantName, packId: line.packId, packName: line.packName, mrpPaise: line.mrpPaise } : null);
  const [price, setPrice] = useState<number | null>(line?.pricePaise ?? null);
  const [strike, setStrike] = useState<number | null>(line?.strikePaise ?? null);
  const [breaks, setBreaks] = useState<Break[]>(line?.breaks ?? []);
  const [qty, setQty] = useState({ minQty: line?.minQty ?? 1, maxQty: line?.maxQty ?? null as number | null, stepQty: line?.stepQty ?? 1 });
  const { busy, error, run, setError } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!choice) { setError(new Error('Choose the item first.')); return; }
    if (!price) { setError(new Error('Type a price.')); return; }
    void run(() => api.put<{ approvalRequired: boolean }>(`/pricing/lists/${list.id}/lines`, {
      variantId: choice.variantId, packId: choice.packId, pricePaise: price, strikePaise: strike, breaks: breaks.filter((b) => b.minQty && b.pricePaise), minQty: qty.minQty, maxQty: qty.maxQty, stepQty: qty.stepQty,
    }), (r) => onDone(r.approvalRequired ? 'This change is beyond the change limit, so it waits for a second person under Approvals. The old price applies until then.' : 'Price saved.'));
  };
  const int = (t: string) => (t.replace(/\D/g, '') ? Number(t.replace(/\D/g, '')) : null);
  return (
    <form onSubmit={submit}>
      {line ? <p><b>{line.itemName}</b> {line.variantName}{line.packName ? ` · ${line.packName}` : ''}</p> : <VariantPicker value={choice} onChange={setChoice} />}
      <div className="row">
        <Field label={`Price (₹, ${list.includesGst ? 'with' : 'without'} GST)`} hint={choice?.mrpPaise ? `MRP ${money(choice.mrpPaise)} per item; never above it` : undefined}><MoneyInput value={price} onChange={setPrice} /></Field>
        <Field label="Struck-through price (₹)" hint="Optional, shown as was"><MoneyInput value={strike} onChange={setStrike} /></Field>
      </div>
      <div className="row">
        <Field label="Smallest order"><input inputMode="numeric" value={qty.minQty} onChange={(e) => setQty({ ...qty, minQty: int(e.target.value) ?? 1 })} /></Field>
        <Field label="Largest order"><input inputMode="numeric" value={qty.maxQty ?? ''} onChange={(e) => setQty({ ...qty, maxQty: int(e.target.value) })} /></Field>
        <Field label="Step"><input inputMode="numeric" value={qty.stepQty} onChange={(e) => setQty({ ...qty, stepQty: int(e.target.value) ?? 1 })} /></Field>
      </div>
      <h3>Volume breaks</h3>
      {breaks.map((b, i) => (
        <div className="row" key={i}>
          <Field label="From quantity"><input inputMode="numeric" value={b.minQty || ''} onChange={(e) => setBreaks(breaks.map((x, j) => (j === i ? { ...x, minQty: int(e.target.value) ?? 0 } : x)))} /></Field>
          <Field label="Price each (₹)"><MoneyInput value={b.pricePaise || null} onChange={(p) => setBreaks(breaks.map((x, j) => (j === i ? { ...x, pricePaise: p ?? 0 } : x)))} /></Field>
          <button type="button" className="link" onClick={() => setBreaks(breaks.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <button type="button" className="secondary" onClick={() => setBreaks([...breaks, { minQty: 0, pricePaise: 0 }])}>Add break</button>
      <ErrorNote error={error} />
      <div className="actions" style={{ marginTop: 12 }}><button disabled={busy}>Save price</button></div>
    </form>
  );
}

function History({ lineId }: { lineId: string }) {
  const history = useLoad(() => api.get<{ data: Array<{ id: string; pricePaise: number | null; breaks: Break[] | null; change: string; approvalId: string | null; changedBy: string | null; changedAt: string }> }>(`/pricing/lines/${lineId}/history`).then((r) => r.data), [lineId]);
  return (
    <>
      <ErrorNote error={history.error} />
      <div className="table-wrap"><table>
        <thead><tr><th>When</th><th>Price</th><th>Change</th><th>By</th></tr></thead>
        <tbody>{history.data?.map((h) => (
          <tr key={h.id}><td>{when(h.changedAt)}</td><td>{money(h.pricePaise)}{h.breaks?.length ? <div className="muted">{h.breaks.map((b) => `${b.minQty}+: ${money(b.pricePaise)}`).join(', ')}</div> : null}</td><td>{h.change}{h.approvalId ? ' (approved)' : ''}</td><td>{h.changedBy ?? '—'}</td></tr>
        ))}</tbody>
      </table></div>
    </>
  );
}

function RuleForm({ target, onDone }: { target: PriceListDetail; onDone: () => void }) {
  const lists = useLoad(() => api.get<{ data: PriceList[] }>('/pricing/lists').then((r) => r.data.filter((x) => x.id !== target.id && x.status !== 'retired' && x.includesGst === target.includesGst)), [target.id]);
  const [form, setForm] = useState({ name: '', sourceListId: '', direction: 'down', percent: '8', rounding: 'nine' });
  const { busy, error, run, setError } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const bp = toBasisPoints(form.percent);
    if (bp === null || Number.isNaN(bp)) { setError(new Error('Type a percentage such as 8 or 2.5.')); return; }
    void run(() => api.post('/pricing/rules', { name: form.name, sourceListId: form.sourceListId, targetListId: target.id, adjustmentBp: form.direction === 'down' ? -bp : bp, rounding: form.rounding }), onDone);
  };
  return (
    <form onSubmit={submit}>
      <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={120} placeholder="Business = retail − 8%" /></Field>
      <Field label="Copy prices from"><select value={form.sourceListId} onChange={(e) => setForm({ ...form, sourceListId: e.target.value })} required><option value="">Choose…</option>{lists.data?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
      <div className="row">
        <Field label="Then"><select value={form.direction} onChange={(e) => setForm({ ...form, direction: e.target.value })}><option value="down">lower by</option><option value="up">raise by</option></select></Field>
        <Field label="Percent"><input inputMode="decimal" value={form.percent} onChange={(e) => setForm({ ...form, percent: e.target.value })} /></Field>
        <Field label="Round to"><select value={form.rounding} onChange={(e) => setForm({ ...form, rounding: e.target.value })}><option value="none">No rounding</option><option value="rupee">The rupee</option><option value="nine">₹…9 endings</option></select></Field>
      </div>
      <p className="muted">Prices you set by hand in {target.name} are kept when the rule runs.</p>
      <ErrorNote error={error} />
      <button disabled={busy}>Add rule</button>
    </form>
  );
}
