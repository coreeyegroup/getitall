/**
 * Assortments: named lists of items an account or buyer group may buy (for example a hospital's approved list).
 *
 * Why it exists: institutions buy from approved lists; a buyer limited to its assortments is priced and quoted only
 *   what is in them (Phase 2 specification, "Catalogue for institutions").
 * Purpose: list, create and retire assortments; add and remove items; apply an assortment to an account or a buyer
 *   group, limiting them to it or only listing it for them.
 * Must never: decide permissions (the API does).
 * Dependencies: ../../lib/*. Consumers: catalogue managers, institutional sales.
 */
'use client';
import { useState, type FormEvent } from 'react';
import { api, holds } from '../../lib/api';
import { AccountPicker, ItemPicker, type BuyerGroup } from '../../lib/pricing';
import { Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam } from '../../lib/ui';

interface Assortment { id: string; code: string; name: string; description: string; status: string; version: number; itemCount: number; targetCount: number }
interface Detail extends Omit<Assortment, 'itemCount' | 'targetCount'> {
  items: Array<{ id: string; code: string; name: string; kind: string; status: string }>;
  targets: Array<{ id: string; targetType: 'organisation' | 'group'; targetId: string; targetName: string; restrictTo: boolean }>;
}

export default function AssortmentsPage() {
  return <Shell title="Assortments"><Assortments /></Shell>;
}

function Assortments() {
  const { me } = useConsole();
  const canManage = holds(me, 'catalogue:manage');
  const [selectedId, select] = useQueryParam('id');
  const [creating, setCreating] = useState(false);
  const list = useLoad(() => api.get<{ data: Assortment[] }>('/catalogue/assortments').then((r) => r.data), []);
  return (
    <>
      <div className="split">
        <div className="card">
          <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>Assortments</h2>{canManage ? <button onClick={() => setCreating(true)}>New assortment</button> : null}</div>
          <p className="muted">An account or buyer group limited to its assortments can buy only the items in them. Everyone else is not affected.</p>
          <ErrorNote error={list.error} />
          {list.data ? (list.data.length === 0 ? <Empty>No assortments yet.</Empty> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Assortment</th><th>Items</th><th>Applies to</th><th>Status</th></tr></thead>
              <tbody>{list.data.map((a) => (
                <tr key={a.id} className={a.id === selectedId ? 'clickable selected' : 'clickable'} onClick={() => select(a.id)}>
                  <td><b>{a.name}</b><div className="muted mono">{a.code}</div></td><td>{a.itemCount}</td><td>{a.targetCount}</td><td><Badge value={a.status} /></td>
                </tr>
              ))}</tbody>
            </table></div>
          )) : <p className="muted">Loading…</p>}
        </div>
        <div>{selectedId ? <AssortmentDetail key={selectedId} id={selectedId} canManage={canManage} onChanged={list.reload} /> : <div className="card"><Empty>Choose an assortment.</Empty></div>}</div>
      </div>
      <Dialog title="New assortment" open={creating} onClose={() => setCreating(false)}>
        {creating ? <CreateForm onDone={(id) => { setCreating(false); list.reload(); select(id); }} /> : null}
      </Dialog>
    </>
  );
}

function CreateForm({ onDone }: { onDone: (id: string) => void }) {
  const [form, setForm] = useState({ name: '', code: '', description: '' });
  const { busy, error, run } = useAction();
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  const submit = (e: FormEvent) => { e.preventDefault(); void run(() => api.post<{ id: string }>('/catalogue/assortments', form), (r) => onDone(r.id)); };
  return (
    <form onSubmit={submit}>
      <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value, code: form.code && form.code !== slug(form.name) ? form.code : slug(e.target.value) })} required maxLength={120} /></Field>
      <Field label="Code"><input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toLowerCase() })} required pattern="[a-z0-9][a-z0-9\-]{1,59}" /></Field>
      <Field label="Description"><input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={2000} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Create assortment</button>
    </form>
  );
}

function AssortmentDetail({ id, canManage, onChanged }: { id: string; canManage: boolean; onChanged: () => void }) {
  const detail = useLoad(() => api.get<Detail>(`/catalogue/assortments/${id}`), [id]);
  const groups = useLoad(() => api.get<{ data: BuyerGroup[] }>('/accounts/groups').then((r) => r.data.filter((g) => g.status === 'active')).catch(() => [] as BuyerGroup[]), []);
  const [itemId, setItemId] = useState<string | null>(null);
  const [target, setTarget] = useState<null | { targetType: 'organisation' | 'group'; targetId: string | null; restrictTo: boolean }>(null);
  const action = useAction();
  const a = detail.data;
  if (detail.error) return <div className="card"><ErrorNote error={detail.error} /></div>;
  if (!a) return <div className="card"><p className="muted">Loading…</p></div>;
  const refresh = () => { detail.reload(); onChanged(); };
  const editable = canManage && a.status === 'active';
  const setItems = (add: string[], remove: string[]) => action.run(() => api.post(`/catalogue/assortments/${a.id}/items`, { add, remove }), () => { setItemId(null); refresh(); });
  const retire = () => { if (window.confirm(`Retire ${a.name}? Buyers limited to it are no longer limited by it.`)) void action.run(() => api.patch(`/catalogue/assortments/${a.id}`, { version: a.version, status: 'retired' }), refresh); };
  return (
    <div className="card">
      <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>{a.name}</h2><Badge value={a.status} /></div>
      {a.description ? <p>{a.description}</p> : null}
      <ErrorNote error={action.error} />
      <h3>Applies to</h3>
      {a.targets.length === 0 ? <Empty>No account or group yet.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Who</th><th>Kind</th><th>Effect</th><th /></tr></thead>
          <tbody>{a.targets.map((t) => (
            <tr key={t.id}><td>{t.targetName}</td><td>{t.targetType === 'organisation' ? 'account' : 'buyer group'}</td><td>{t.restrictTo ? 'may buy only these items' : 'listed for them'}</td>
              <td>{editable ? <button className="link" onClick={() => void action.run(() => api.post(`/catalogue/assortment-targets/${t.id}/remove`), refresh)}>Remove</button> : null}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      {editable ? <div className="actions" style={{ margin: '8px 0 16px' }}><button className="secondary" onClick={() => setTarget({ targetType: 'organisation', targetId: null, restrictTo: true })}>Apply to an account or group</button><button className="danger" onClick={retire}>Retire</button></div> : null}
      <h3>Items ({a.items.length})</h3>
      {editable ? (
        <form className="row" onSubmit={(e) => { e.preventDefault(); if (itemId) void setItems([itemId], []); }}>
          <ItemPicker value={itemId} onChange={(v) => setItemId(v)} label="Add a listing" />
          <div className="field"><button disabled={action.busy || !itemId}>Add</button></div>
        </form>
      ) : null}
      {a.items.length === 0 ? <Empty>No items yet.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Listing</th><th>Kind</th><th>Status</th><th /></tr></thead>
          <tbody>{a.items.map((i) => (
            <tr key={i.id}><td>{i.name}<div className="muted mono">{i.code}</div></td><td>{i.kind}</td><td><Badge value={i.status} /></td>
              <td>{editable ? <button className="link" onClick={() => void setItems([], [i.id])}>Remove</button> : null}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      <Dialog title="Apply the assortment" open={!!target} onClose={() => setTarget(null)}>
        {target ? (
          <form onSubmit={(e) => { e.preventDefault(); void action.run(() => api.post(`/catalogue/assortments/${a.id}/targets`, target), () => { setTarget(null); refresh(); }); }}>
            <Field label="To"><select value={target.targetType} onChange={(e) => setTarget({ ...target, targetType: e.target.value as 'organisation' | 'group', targetId: null })}><option value="organisation">An account</option><option value="group">A buyer group</option></select></Field>
            {target.targetType === 'organisation' ? <AccountPicker value={target.targetId} onChange={(v) => setTarget({ ...target, targetId: v })} /> : (
              <Field label="Buyer group"><select value={target.targetId ?? ''} onChange={(e) => setTarget({ ...target, targetId: e.target.value || null })}><option value="">Choose…</option>{groups.data?.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
            )}
            <Field label="Effect"><select value={target.restrictTo ? 'only' : 'listed'} onChange={(e) => setTarget({ ...target, restrictTo: e.target.value === 'only' })}><option value="only">They may buy only items in their assortments</option><option value="listed">Only list it for them (no limit)</option></select></Field>
            <ErrorNote error={action.error} />
            <button disabled={action.busy || !target.targetId}>Apply</button>
          </form>
        ) : null}
      </Dialog>
    </div>
  );
}
