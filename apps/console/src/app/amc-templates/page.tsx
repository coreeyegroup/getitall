/**
 * AMC templates: annual maintenance contracts as products (covered services, visits per year, response time, parts,
 *   price per year or month), sold and scheduled from Phase 4.
 *
 * Why it exists: institutions and homes buy maintenance by the year; the template fixes what a contract covers
 *   before any is sold (Phase 2 specification, "Services").
 * Purpose: list, create and change templates; activate (a reviewer) and retire them.
 * Must never: decide permissions (the API does) or hold money as a floating-point number (paise are integers).
 * Dependencies: ../../lib/*. Consumers: catalogue managers and reviewers.
 */
'use client';
import { useState, type FormEvent } from 'react';
import { api, holds } from '../../lib/api';
import { BUYER_TYPES } from '../../lib/catalogue';
import { ItemPicker, MoneyInput, money } from '../../lib/pricing';
import { Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad } from '../../lib/ui';

interface Template {
  id: string; code: string; name: string; description: string; serviceItemIds: string[]; visitsPerYear: number; responseHours: number | null;
  parts: 'included' | 'charged' | 'listed'; partsNote: string; priceYearPaise: number | null; priceMonthPaise: number | null; perSite: boolean; buyerTypes: string[];
  status: string; version: number; services?: Array<{ id: string; code: string; name: string; status: string }>;
}
const PARTS: Record<string, string> = { included: 'Parts included', charged: 'Parts charged extra', listed: 'Listed parts included, others charged' };

export default function AmcPage() {
  return <Shell title="AMC templates"><Templates /></Shell>;
}

function Templates() {
  const { me } = useConsole();
  const canManage = holds(me, 'catalogue:manage');
  const canReview = holds(me, 'catalogue:review');
  const list = useLoad(() => api.get<{ data: Template[] }>('/catalogue/amc-templates').then((r) => r.data), []);
  const [editing, setEditing] = useState<Template | 'new' | null>(null);
  const action = useAction();
  const setStatus = (t: Template, status: string) => action.run(() => api.patch(`/catalogue/amc-templates/${t.id}`, { version: t.version, status }), list.reload);
  return (
    <div className="card">
      <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>Annual maintenance contract templates</h2>{canManage ? <button onClick={() => setEditing('new')}>New template</button> : null}</div>
      <ErrorNote error={list.error ?? action.error} />
      {list.data ? (list.data.length === 0 ? <Empty>No AMC templates yet.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Template</th><th>Services</th><th>Visits a year</th><th>Response</th><th>Parts</th><th>Price</th><th>Status</th><th /></tr></thead>
          <tbody>{list.data.map((t) => (
            <tr key={t.id}>
              <td><b>{t.name}</b><div className="muted mono">{t.code}</div></td><td>{t.serviceItemIds.length}</td><td>{t.visitsPerYear}</td>
              <td>{t.responseHours ? `${t.responseHours} h` : '—'}</td><td>{PARTS[t.parts]}</td>
              <td>{t.priceYearPaise !== null ? `${money(t.priceYearPaise)} a year` : ''}{t.priceYearPaise !== null && t.priceMonthPaise !== null ? ' · ' : ''}{t.priceMonthPaise !== null ? `${money(t.priceMonthPaise)} a month` : ''}{t.perSite ? ' per site' : ''}</td>
              <td><Badge value={t.status} /></td>
              <td><div className="actions">
                {canManage && t.status !== 'retired' ? <button className="link" onClick={() => setEditing(t)}>Edit</button> : null}
                {canManage && canReview && t.status === 'draft' ? <button className="link" onClick={() => void setStatus(t, 'active')}>Activate</button> : null}
                {canManage && t.status !== 'retired' ? <button className="link" onClick={() => { if (window.confirm(`Retire ${t.name}?`)) void setStatus(t, 'retired'); }}>Retire</button> : null}
              </div></td>
            </tr>
          ))}</tbody>
        </table></div>
      )) : <p className="muted">Loading…</p>}
      <Dialog title={editing === 'new' ? 'New AMC template' : 'Edit AMC template'} open={!!editing} onClose={() => setEditing(null)}>
        {editing ? <TemplateForm template={editing === 'new' ? null : editing} onDone={() => { setEditing(null); list.reload(); }} /> : null}
      </Dialog>
    </div>
  );
}

function TemplateForm({ template, onDone }: { template: Template | null; onDone: () => void }) {
  const detail = useLoad(() => (template ? api.get<Template>(`/catalogue/amc-templates/${template.id}`) : Promise.resolve(null)), [template?.id]);
  const [form, setForm] = useState({
    code: template?.code ?? '', name: template?.name ?? '', description: template?.description ?? '', visitsPerYear: template?.visitsPerYear ?? 2, responseHours: template?.responseHours ?? 48,
    parts: template?.parts ?? 'charged', partsNote: template?.partsNote ?? '', priceYearPaise: template?.priceYearPaise ?? null, priceMonthPaise: template?.priceMonthPaise ?? null,
    perSite: template?.perSite ?? true, buyerTypes: template?.buyerTypes ?? [...BUYER_TYPES],
  });
  const [services, setServices] = useState<Array<{ id: string; name: string }> | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const chosen = services ?? detail.data?.services?.map((s) => ({ id: s.id, name: s.name })) ?? [];
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body = { ...form, serviceItemIds: chosen.map((s) => s.id) };
    void run(() => (template ? api.patch(`/catalogue/amc-templates/${template.id}`, { ...body, code: undefined, version: template.version }) : api.post('/catalogue/amc-templates', body)), onDone);
  };
  return (
    <form onSubmit={submit}>
      <div className="row">
        <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={200} /></Field>
        <Field label="Code"><input value={form.code} disabled={!!template} onChange={(e) => setForm({ ...form, code: e.target.value.toLowerCase() })} required pattern="[a-z0-9][a-z0-9\-]{1,59}" /></Field>
      </div>
      <Field label="Description"><textarea rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
      <Field label="Covered services">
        <div>{chosen.length ? chosen.map((s) => <span key={s.id} style={{ marginRight: 8 }}>{s.name} <button type="button" className="link" onClick={() => setServices(chosen.filter((x) => x.id !== s.id))}>×</button></span>) : <span className="muted">None yet</span>}</div>
      </Field>
      <div className="row">
        <ItemPicker kind="service" value={picking} onChange={(v, name) => { if (v && !chosen.some((s) => s.id === v)) setServices([...chosen, { id: v, name: name ?? v }]); setPicking(null); }} label="Add a service" />
      </div>
      <div className="row">
        <Field label="Visits a year"><input type="number" min={0} max={365} value={form.visitsPerYear} onChange={(e) => setForm({ ...form, visitsPerYear: Number(e.target.value) })} /></Field>
        <Field label="Response within (hours)"><input type="number" min={1} max={720} value={form.responseHours ?? ''} onChange={(e) => setForm({ ...form, responseHours: Number(e.target.value) })} /></Field>
        <Field label="Parts"><select value={form.parts} onChange={(e) => setForm({ ...form, parts: e.target.value as Template['parts'] })}>{Object.entries(PARTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      </div>
      <Field label="Parts note"><input value={form.partsNote} onChange={(e) => setForm({ ...form, partsNote: e.target.value })} maxLength={2000} placeholder="For example: gas top-up included once a year" /></Field>
      <div className="row">
        <Field label="Price a year (₹)"><MoneyInput label="Price a year" value={form.priceYearPaise} onChange={(v) => setForm({ ...form, priceYearPaise: v })} /></Field>
        <Field label="Price a month (₹)"><MoneyInput label="Price a month" value={form.priceMonthPaise} onChange={(v) => setForm({ ...form, priceMonthPaise: v })} /></Field>
        <Field label="Priced"><select value={form.perSite ? 'site' : 'contract'} onChange={(e) => setForm({ ...form, perSite: e.target.value === 'site' })}><option value="site">Per site</option><option value="contract">Per contract</option></select></Field>
      </div>
      <Field label="Who may buy it">
        <div>{BUYER_TYPES.map((t) => <label key={t} style={{ marginRight: 12 }}><input type="checkbox" checked={form.buyerTypes.includes(t)} onChange={(e) => setForm({ ...form, buyerTypes: e.target.checked ? [...form.buyerTypes, t] : form.buyerTypes.filter((x) => x !== t) })} /> {t}</label>)}</div>
      </Field>
      <ErrorNote error={error} />
      <button disabled={busy}>{template ? 'Save' : 'Create draft'}</button>
    </form>
  );
}
