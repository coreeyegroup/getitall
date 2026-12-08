/**
 * Stock: locations of GETITALL and partners, their stock levels, receipts, corrections and write-offs, and the
 * stock ledger.
 *
 * Why it exists: customers may only pay for stock that is there, and every unit must be traceable (Phase 3, "stock
 *   locations and ledger").
 * Purpose: list locations in the caller's places (or their partner's), add one, open one to see levels, receive
 *   stock, correct or write it off (large write-offs go to Approvals), and read its ledger.
 * Must never: decide permissions (the API does) or change a level without the API (the ledger is the only writer).
 * Dependencies: ../../lib/*. Consumers: stock controllers, city teams, partner staff.
 */
'use client';
import { useState, type FormEvent } from 'react';
import { api, holds, query } from '../../lib/api';
import { VariantPicker, type VariantChoice } from '../../lib/pricing';
import { PlacePicker, Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

interface Location {
  id: string; code: string; name: string; kind: string; partnerId: string | null; partnerName: string | null; nodeId: string; nodeName: string; pincode: string | null;
  priority: number; status: string; version: number; onHand?: number; reserved?: number;
}
interface Level { variantId: string; variantName: string; itemName: string; onHand: number; reserved: number; available: number; reorderLevel: number | null }
interface LocationDetail extends Location { levels: Level[]; canManage: boolean }
interface Movement { id: string; at: string; kind: string; itemName: string; variantName: string; onHandDelta: number; reservedDelta: number; onHandAfter: number; reservedAfter: number; reason: string | null; refType: string | null; actorName: string | null }
const KINDS: Record<string, string> = { warehouse: 'Warehouse', dark_store: 'Dark store', shop: 'Shop', partner_store: 'Partner store', supplier: 'Supplier' };

export default function StockPage() {
  return <Shell title="Stock"><Stock /></Shell>;
}

function Stock() {
  const { me } = useConsole();
  const [selectedId, select] = useQueryParam('id');
  const [status, setStatus] = useState('active');
  const [creating, setCreating] = useState(false);
  const mine = useLoad(() => api.get<{ data: Array<{ id: string; legalName: string; tradeName: string | null }> }>('/partners/mine').then((r) => r.data).catch(() => []), []);
  const list = useLoad(() => api.get<{ data: Location[] }>(`/inventory/locations${query({ status: status || null })}`).then((r) => r.data), [status]);
  const canCreate = holds(me, 'inventory:manage') || (mine.data?.length ?? 0) > 0;
  return (
    <>
      <div className="split">
        <div className="card">
          <div className="toolbar">
            <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any status</option><option value="active">Active</option><option value="paused">Paused</option><option value="closed">Closed</option></select>
            <span style={{ flex: 1 }} />
            {canCreate ? <button onClick={() => setCreating(true)}>New location</button> : null}
          </div>
          <ErrorNote error={list.error} />
          {list.data ? (list.data.length === 0 ? <Empty>No stock locations yet.</Empty> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Location</th><th>Kind</th><th>Place</th><th>Owner</th><th>On hand</th><th>Held</th><th>Status</th></tr></thead>
              <tbody>{list.data.map((l) => (
                <tr key={l.id} className={l.id === selectedId ? 'clickable selected' : 'clickable'} onClick={() => select(l.id)}>
                  <td><b>{l.name}</b><div className="muted mono">{l.code}</div></td><td>{KINDS[l.kind]}</td><td>{l.nodeName}</td><td>{l.partnerName ?? 'GETITALL'}</td>
                  <td>{l.onHand ?? 0}</td><td>{l.reserved ?? 0}</td><td><Badge value={l.status} /></td>
                </tr>
              ))}</tbody>
            </table></div>
          )) : <p className="muted">Loading…</p>}
        </div>
        <div>{selectedId ? <LocationView key={selectedId} id={selectedId} onChanged={list.reload} /> : <div className="card"><Empty>Choose a location.</Empty></div>}</div>
      </div>
      <Dialog title="New stock location" open={creating} onClose={() => setCreating(false)}>
        {creating ? <LocationForm partners={mine.data ?? []} staff={holds(me, 'inventory:manage')} onDone={(id) => { setCreating(false); list.reload(); select(id); }} /> : null}
      </Dialog>
    </>
  );
}

function LocationForm({ partners, staff, onDone }: { partners: Array<{ id: string; legalName: string; tradeName: string | null }>; staff: boolean; onDone: (id: string) => void }) {
  const [form, setForm] = useState({ code: '', name: '', kind: staff ? 'warehouse' : 'partner_store', partnerId: staff ? '' : partners[0]?.id ?? '', nodeId: null as string | null, pincode: '', address: '', priority: 100 });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post<{ id: string }>('/inventory/locations', { ...form, partnerId: form.partnerId || null, pincode: form.pincode || null, address: form.address || null }), (r) => onDone(r.id));
  };
  return (
    <form onSubmit={submit}>
      <div className="row">
        <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={120} /></Field>
        <Field label="Code"><input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toLowerCase() })} required pattern="[a-z0-9][a-z0-9\-]{1,59}" /></Field>
      </div>
      <div className="row">
        <Field label="Kind"><select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Owner"><select value={form.partnerId} onChange={(e) => setForm({ ...form, partnerId: e.target.value })}>
          {staff ? <option value="">GETITALL (own stock)</option> : null}
          {partners.map((p) => <option key={p.id} value={p.id}>{p.tradeName ?? p.legalName}</option>)}
        </select></Field>
      </div>
      <Field label="Place (it serves this place and every place below it)"><PlacePicker value={form.nodeId} onChange={(v) => setForm({ ...form, nodeId: v })} allowPlatform={false} /></Field>
      <div className="row">
        <Field label="Pincode"><input value={form.pincode} onChange={(e) => setForm({ ...form, pincode: e.target.value })} pattern="[1-9][0-9]{5}" /></Field>
        <Field label="Priority" hint="Lower ships first among locations at the same place"><input type="number" min={1} max={1000} value={form.priority} onChange={(e) => setForm({ ...form, priority: Number(e.target.value) })} /></Field>
      </div>
      <Field label="Address"><input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} maxLength={500} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy || !form.nodeId}>Create location</button>
    </form>
  );
}

function LocationView({ id, onChanged }: { id: string; onChanged: () => void }) {
  const detail = useLoad(() => api.get<LocationDetail>(`/inventory/locations/${id}`), [id]);
  const ledger = useLoad(() => api.get<{ data: Movement[] }>(`/inventory/locations/${id}/movements?limit=50`).then((r) => r.data), [id]);
  const [dialog, setDialog] = useState<'receive' | 'adjust' | null>(null);
  const action = useAction();
  const reload = () => { detail.reload(); ledger.reload(); onChanged(); };
  const l = detail.data;
  if (!l) return <div className="card"><ErrorNote error={detail.error} />{detail.error ? null : <p className="muted">Loading…</p>}</div>;
  const setStatus = (status: string) => action.run(() => api.patch(`/inventory/locations/${id}`, { version: l.version, status }), reload);
  return (
    <div className="card">
      <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>{l.name}</h2><Badge value={l.status} /></div>
      <p className="muted">{KINDS[l.kind]} · {l.nodeName}{l.pincode ? ` · ${l.pincode}` : ''} · {l.partnerName ?? 'GETITALL'} · priority {l.priority}</p>
      <ErrorNote error={action.error} />
      {l.canManage ? (
        <div className="actions">
          <button onClick={() => setDialog('receive')}>Receive stock</button>
          <button className="ghost" onClick={() => setDialog('adjust')}>Correct or write off</button>
          {l.status === 'active' ? <button className="link" onClick={() => void setStatus('paused')}>Pause</button> : null}
          {l.status === 'paused' ? <button className="link" onClick={() => void setStatus('active')}>Resume</button> : null}
          {l.status !== 'closed' ? <button className="link" onClick={() => { if (window.confirm(`Close ${l.name}? It must hold no stock.`)) void setStatus('closed'); }}>Close</button> : null}
        </div>
      ) : null}
      <h3>Levels</h3>
      {l.levels.length === 0 ? <Empty>No stock recorded here.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Item</th><th>On hand</th><th>Held for orders</th><th>Free</th><th>Reorder at</th></tr></thead>
          <tbody>{l.levels.map((v) => (
            <tr key={v.variantId}><td><b>{v.itemName}</b><div className="muted">{v.variantName}</div></td><td>{v.onHand}</td><td>{v.reserved}</td>
              <td>{v.available}{v.reorderLevel !== null && v.available <= v.reorderLevel ? <> <Badge value="reorder" /></> : null}</td><td>{v.reorderLevel ?? '—'}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      <h3>Stock ledger</h3>
      <ErrorNote error={ledger.error} />
      {ledger.data?.length ? (
        <div className="table-wrap"><table>
          <thead><tr><th>When</th><th>What</th><th>Item</th><th>On hand</th><th>Held</th><th>By</th></tr></thead>
          <tbody>{ledger.data.map((m) => (
            <tr key={m.id}><td>{when(m.at)}</td><td><Badge value={m.kind} />{m.reason ? <div className="muted">{m.reason}</div> : null}</td><td>{m.itemName} · {m.variantName}</td>
              <td>{m.onHandDelta > 0 ? '+' : ''}{m.onHandDelta} → {m.onHandAfter}</td><td>{m.reservedDelta > 0 ? '+' : ''}{m.reservedDelta} → {m.reservedAfter}</td><td>{m.actorName ?? m.refType ?? '—'}</td></tr>
          ))}</tbody>
        </table></div>
      ) : <Empty>No movements yet.</Empty>}
      <Dialog title={dialog === 'receive' ? 'Receive stock' : 'Correct or write off stock'} open={!!dialog} onClose={() => setDialog(null)}>
        {dialog ? <MoveForm locationId={id} mode={dialog} onDone={() => { setDialog(null); reload(); }} /> : null}
      </Dialog>
    </div>
  );
}

function MoveForm({ locationId, mode, onDone }: { locationId: string; mode: 'receive' | 'adjust'; onDone: () => void }) {
  const [variant, setVariant] = useState<VariantChoice | null>(null);
  const [form, setForm] = useState({ units: 1, kind: 'adjust', reason: '' });
  const [pending, setPending] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!variant) return;
    const body = mode === 'receive'
      ? { variantId: variant.variantId, units: form.units, reason: form.reason || null }
      : { variantId: variant.variantId, delta: form.kind === 'write_off' ? -Math.abs(form.units) : form.units, kind: form.kind, reason: form.reason };
    void run(() => api.post<{ approvalRequired?: boolean; summary?: string }>(`/inventory/locations/${locationId}/${mode}`, body), (r) => (r.approvalRequired ? setPending(r.summary ?? 'Sent for approval') : onDone()));
  };
  if (pending) return <div><p>A second person must approve this: <b>{pending}</b>. It is waiting in Approvals.</p><button onClick={onDone}>Close</button></div>;
  return (
    <form onSubmit={submit}>
      <VariantPicker value={variant} onChange={setVariant} />
      <div className="row">
        {mode === 'adjust' ? <Field label="Change"><select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}><option value="adjust">Correction (+ or −)</option><option value="write_off">Write-off (damaged, expired, lost)</option></select></Field> : null}
        <Field label={mode === 'receive' ? 'Units received' : form.kind === 'write_off' ? 'Units to write off' : 'Units to add (negative to take away)'}>
          <input type="number" value={form.units} min={mode === 'receive' || form.kind === 'write_off' ? 1 : undefined} onChange={(e) => setForm({ ...form, units: Number(e.target.value) })} required />
        </Field>
      </div>
      <Field label="Reason"><input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} required={mode === 'adjust'} maxLength={500} placeholder={mode === 'receive' ? 'Supplier invoice number, transfer…' : 'Count correction, damaged…'} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy || !variant}>{mode === 'receive' ? 'Receive' : 'Save'}</button>
    </form>
  );
}
