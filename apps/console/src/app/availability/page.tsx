/**
 * Availability: which categories and listings are switched on or off for a place, and for which buyers.
 *
 * Why it exists: the platform opens categories city by city and area by area, and must be able to stop one item in
 *   one place at once (Phase 2 specification, "Availability by place"); "off" anywhere above wins.
 * Purpose: pick a place (or the whole platform), see its switches, set on, off or inherit for a category or a
 *   listing with optional buyer types and dates, and explain the answer for one listing.
 * Must never: decide permissions (the API checks catalogue:availability for the place).
 * Dependencies: ../../lib/*. Consumers: catalogue managers, city and area managers.
 */
'use client';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { api, holds, query } from '../../lib/api';
import { BUYER_TYPES, labelled, type Category, type ItemSummary } from '../../lib/catalogue';
import { PlacePicker, Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

interface Switch {
  id: string; subjectType: 'category' | 'item'; subjectId: string; subjectName: string; subjectCode: string; kind: 'on' | 'off';
  buyerTypes: string[] | null; validFrom: string | null; validTo: string | null; note: string | null; createdAt: string; changedBy: string | null;
}

export default function AvailabilityPage() {
  return <Shell title="Availability by place"><Availability /></Shell>;
}

function Availability() {
  const { me, placeName } = useConsole();
  const [nodeId, setNodeId] = useQueryParam('nodeId');
  const [editing, setEditing] = useState<null | { subjectType: 'category' | 'item'; subjectId?: string }>(null);
  const switches = useLoad(() => api.get<{ data: Switch[] }>(`/catalogue/availability${query({ nodeId })}`).then((r) => r.data), [nodeId]);
  const canSwitch = holds(me, 'catalogue:availability');
  return (
    <>
      <div className="card">
        <p className="muted">
          A listing is offered at a place when something switches it on there or above (its category or itself), nothing switches it off there or above,
          and the listing is live. The most specific place decides; &quot;off&quot; anywhere wins. Buyer types narrow at each level.
        </p>
        <div className="toolbar">
          <Field label="Place"><PlacePicker value={nodeId} onChange={setNodeId} /></Field>
          <span style={{ flex: 1 }} />
          {canSwitch ? <><button onClick={() => setEditing({ subjectType: 'category' })}>Switch a category</button><button className="secondary" onClick={() => setEditing({ subjectType: 'item' })}>Switch a listing</button></> : null}
        </div>
        <h2>Switches set at {placeName(nodeId)}</h2>
        <ErrorNote error={switches.error} />
        {switches.data ? (switches.data.length === 0 ? <Empty>Nothing is switched here; everything follows the place above.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>What</th><th>Switch</th><th>Buyers</th><th>Dates</th><th>Set by</th><th /></tr></thead>
            <tbody>{switches.data.map((s) => (
              <tr key={s.id}>
                <td>{s.subjectType === 'item' ? <Link href={`/item/?id=${s.subjectId}`}>{s.subjectName}</Link> : <Link href={`/catalogue/?id=${s.subjectId}`}>{s.subjectName}</Link>}<div className="muted">{s.subjectType} · <span className="mono">{s.subjectCode}</span></div></td>
                <td><Badge value={s.kind} /></td>
                <td>{s.buyerTypes?.join(', ') ?? 'all'}</td>
                <td>{s.validFrom || s.validTo ? `${s.validFrom ?? '…'} to ${s.validTo ?? '…'}` : 'always'}</td>
                <td>{s.changedBy ?? '—'}<div className="muted">{when(s.createdAt)}</div>{s.note ? <div className="muted">{s.note}</div> : null}</td>
                <td>{canSwitch ? <button className="link" onClick={() => setEditing({ subjectType: s.subjectType, subjectId: s.subjectId })}>Change</button> : null}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )) : <p className="muted">Loading…</p>}
      </div>
      <Dialog title={`Switch a ${editing?.subjectType === 'item' ? 'listing' : 'category'} at ${placeName(nodeId)}`} open={!!editing} onClose={() => setEditing(null)}>
        {editing ? <SwitchForm nodeId={nodeId} subjectType={editing.subjectType} subjectId={editing.subjectId} onDone={() => { setEditing(null); switches.reload(); }} /> : null}
      </Dialog>
    </>
  );
}

function SwitchForm({ nodeId, subjectType, subjectId, onDone }: { nodeId: string | null; subjectType: 'category' | 'item'; subjectId?: string; onDone: () => void }) {
  const [form, setForm] = useState({ subjectId: subjectId ?? '', kind: 'on' as 'on' | 'off' | 'inherit', buyerTypes: [...BUYER_TYPES] as string[], validFrom: '', validTo: '', note: '' });
  const [find, setFind] = useState('');
  const categories = useLoad(() => (subjectType === 'category' ? api.get<{ data: Category[] }>('/catalogue/categories').then((r) => labelled(r.data)) : Promise.resolve([])), [subjectType]);
  const items = useLoad(() => (subjectType === 'item' ? api.get<{ data: ItemSummary[] }>(`/catalogue/items${query({ q: find.trim() || null, limit: 50 })}`).then((r) => r.data) : Promise.resolve([])), [subjectType, find]);
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const all = form.buyerTypes.length === BUYER_TYPES.length;
    void run(() => api.put('/catalogue/availability', {
      subjectType, subjectId: form.subjectId, nodeId, kind: form.kind,
      ...(form.kind === 'on' && !all ? { buyerTypes: form.buyerTypes } : {}),
      ...(form.validFrom ? { validFrom: form.validFrom } : {}), ...(form.validTo ? { validTo: form.validTo } : {}), ...(form.note.trim() ? { note: form.note.trim() } : {}),
    }), onDone);
  };
  return (
    <form onSubmit={submit}>
      {subjectType === 'category' ? (
        <Field label="Category">
          <select value={form.subjectId} onChange={(e) => setForm({ ...form, subjectId: e.target.value })} required>
            <option value="">Choose…</option>
            {categories.data?.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </Field>
      ) : (
        <>
          {subjectId ? null : <Field label="Find a listing"><input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Name or code" /></Field>}
          <Field label="Listing">
            <select value={form.subjectId} onChange={(e) => setForm({ ...form, subjectId: e.target.value })} required>
              <option value="">Choose…</option>
              {subjectId && !items.data?.some((i) => i.id === subjectId) ? <option value={subjectId}>This listing</option> : null}
              {items.data?.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.kind}, {i.status})</option>)}
            </select>
          </Field>
        </>
      )}
      <Field label="Switch">
        <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as 'on' | 'off' | 'inherit' })}>
          <option value="on">On: offer it here</option><option value="off">Off: stop it here and below</option><option value="inherit">Inherit: remove this place&apos;s switch</option>
        </select>
      </Field>
      {form.kind === 'on' ? (
        <Field label="For buyers">
          <span className="checks inline">{BUYER_TYPES.map((t) => (
            <label key={t}><input type="checkbox" checked={form.buyerTypes.includes(t)} onChange={() => setForm({ ...form, buyerTypes: form.buyerTypes.includes(t) ? form.buyerTypes.filter((x) => x !== t) : [...form.buyerTypes, t] })} /> {t}</label>
          ))}</span>
        </Field>
      ) : null}
      {form.kind !== 'inherit' ? (
        <div className="row">
          <Field label="From" hint="Optional"><input type="date" value={form.validFrom} onChange={(e) => setForm({ ...form, validFrom: e.target.value })} /></Field>
          <Field label="Until" hint="Optional"><input type="date" value={form.validTo} onChange={(e) => setForm({ ...form, validTo: e.target.value })} /></Field>
        </div>
      ) : null}
      <Field label="Note" hint="Why, for the audit log"><input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} maxLength={500} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy || (form.kind === 'on' && form.buyerTypes.length === 0)}>Save switch</button>
    </form>
  );
}
