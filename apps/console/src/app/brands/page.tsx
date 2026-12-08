/**
 * Brands and skills: the shared reference lists that listings point to.
 *
 * Why it exists: product listings name a brand (some brands only for authorised sellers), and services name the
 *   skills a technician must hold (Phase 2 specification).
 * Purpose: list, add, rename and retire brands and skills.
 * Must never: decide permissions (the API does).
 * Dependencies: ../../lib/*. Consumers: catalogue managers and readers.
 */
'use client';
import { useState, type FormEvent } from 'react';
import { api, holds } from '../../lib/api';
import type { Reference } from '../../lib/catalogue';
import { Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad } from '../../lib/ui';

type Kind = 'brands' | 'skills';

export default function BrandsPage() {
  return <Shell title="Brands and skills"><div className="split"><List kind="brands" /><List kind="skills" /></div></Shell>;
}

function List({ kind }: { kind: Kind }) {
  const { me } = useConsole();
  const canManage = holds(me, 'catalogue:manage');
  const list = useLoad(() => api.get<{ data: Reference[] }>(`/catalogue/${kind}`).then((r) => r.data), [kind]);
  const [editing, setEditing] = useState<null | { reference?: Reference }>(null);
  const action = useAction();
  const one = kind === 'brands' ? 'brand' : 'skill';
  const retire = (r: Reference) => {
    if (!window.confirm(`Retire ${r.name}? Existing listings keep it; new ones cannot choose it.`)) return;
    void action.run(() => api.patch(`/catalogue/${kind}/${r.id}`, { version: r.version, status: 'retired' }), list.reload);
  };
  return (
    <div className="card">
      <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>{kind === 'brands' ? 'Brands' : 'Technician skills'}</h2>{canManage ? <button onClick={() => setEditing({})}>Add {one}</button> : null}</div>
      <ErrorNote error={list.error ?? action.error} />
      {list.data ? (list.data.length === 0 ? <Empty>No {kind} yet.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr><th>{kind === 'brands' ? 'Brand' : 'Skill'}</th><th>Status</th><th /></tr></thead>
          <tbody>{list.data.map((r) => (
            <tr key={r.id}>
              <td>{r.name}<div className="muted mono">{r.code}</div>{r.authorisedSellersOnly ? <div className="muted">authorised sellers only</div> : null}{r.ownerPartnerName ? <div className="muted">Owner: {r.ownerPartnerName}</div> : null}{r.description ? <div className="muted">{r.description}</div> : null}</td>
              <td><Badge value={r.status} /></td>
              <td>{canManage && r.status === 'active' ? <span className="actions"><button className="link" onClick={() => setEditing({ reference: r })}>Edit</button><button className="link" onClick={() => retire(r)}>Retire</button></span> : null}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )) : <p className="muted">Loading…</p>}
      <Dialog title={editing?.reference ? `Edit ${editing.reference.name}` : `Add ${one}`} open={!!editing} onClose={() => setEditing(null)}>
        {editing ? <ReferenceForm kind={kind} reference={editing.reference} onDone={() => { setEditing(null); list.reload(); }} /> : null}
      </Dialog>
    </div>
  );
}

function ReferenceForm({ kind, reference, onDone }: { kind: Kind; reference?: Reference; onDone: () => void }) {
  const [form, setForm] = useState({ code: reference?.code ?? '', name: reference?.name ?? '', description: reference?.description ?? '', authorisedSellersOnly: reference?.authorisedSellersOnly ?? false, ownerPartnerId: reference?.ownerPartnerId ?? '' });
  const suppliers = useLoad(() => (kind === 'brands' ? api.get<{ data: Array<{ id: string; number: string; legalName: string; status: string }> }>('/partners?type=supplier&limit=500').then((r) => r.data.filter((p) => p.status !== 'closed')).catch(() => []) : Promise.resolve([])), [kind]);
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body = kind === 'brands' ? { name: form.name, authorisedSellersOnly: form.authorisedSellersOnly, ownerPartnerId: form.ownerPartnerId || null } : { name: form.name, description: form.description };
    void run(() => (reference ? api.patch(`/catalogue/${kind}/${reference.id}`, { ...body, version: reference.version }) : api.post(`/catalogue/${kind}`, { ...body, code: form.code })), onDone);
  };
  return (
    <form onSubmit={submit}>
      <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={120} /></Field>
      {reference ? null : <Field label="Code" hint="Lower-case letters, digits and dashes; cannot change later"><input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toLowerCase() })} required pattern="[a-z0-9][a-z0-9\-]{1,59}" /></Field>}
      {kind === 'brands' ? (
        <>
          <label className="checks"><span><input type="checkbox" checked={form.authorisedSellersOnly} onChange={(e) => setForm({ ...form, authorisedSellersOnly: e.target.checked })} /> Only authorised sellers may sell this brand</span></label>
          <Field label="Owner" hint="The supplier partner that owns the brand; it may sell without an authorisation"><select value={form.ownerPartnerId} onChange={(e) => setForm({ ...form, ownerPartnerId: e.target.value })}><option value="">Not recorded</option>{suppliers.data?.map((p) => <option key={p.id} value={p.id}>{p.legalName} ({p.number})</option>)}</select></Field>
        </>
      ) : <Field label="Description"><input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={1000} /></Field>}
      <ErrorNote error={error} />
      <button disabled={busy}>{reference ? 'Save' : `Add ${kind === 'brands' ? 'brand' : 'skill'}`}</button>
    </form>
  );
}
