/**
 * Partner agreements: one text per partner type and version; partners accept the published version.
 *
 * Why it exists: "the partner accepts the agreement version for their type; the accepted version, time and IP are
 *   stored. Commission and fee terms are recorded now and used in Phase 5" (Phase 2 specification, "Partners").
 * Purpose: read every version, draft a new one, and publish it (the version it replaces is retired).
 * Must never: change a published text (a change is a new version).
 * Dependencies: ../../lib/*. Consumers: legal, partner onboarding, partners.
 */
'use client';
import { useState, type FormEvent } from 'react';
import { api, holds, query } from '../../lib/api';
import { PARTNER_TYPES, typeLabel } from '../../lib/partners';
import { Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad, when } from '../../lib/ui';

interface Version { id: string; partnerType: string; version: number; title: string; body: string; commissionBp: number | null; feeTerms: string; status: string; publishedAt: string | null; acceptedBy: number }

export default function AgreementsPage() {
  return <Shell title="Partner agreements"><Agreements /></Shell>;
}

function Agreements() {
  const { me } = useConsole();
  const canWrite = holds(me, 'partners:agreements');
  const [type, setType] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [open, setOpen] = useState<Version | null>(null);
  const list = useLoad(() => api.get<{ data: Version[] }>(`/partners/agreements${query({ partnerType: type || null })}`).then((r) => r.data), [type]);
  const action = useAction();
  return (
    <div className="card">
      <div className="toolbar">
        <select aria-label="Partner type" value={type} onChange={(e) => setType(e.target.value)}><option value="">Every type</option>{Object.entries(PARTNER_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <span style={{ flex: 1 }} />
        {canWrite ? <button onClick={() => setDrafting(true)}>New version</button> : null}
      </div>
      <p className="muted">Partners accept the published version for each of their types before activation. Publishing a new version retires the old one; partners who accepted the old one see that they have not accepted the new one.</p>
      <ErrorNote error={list.error ?? action.error} />
      {list.data ? (list.data.length === 0 ? <Empty>No agreements yet.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Type</th><th>Version</th><th>Title</th><th>Commission</th><th>Accepted by</th><th>Status</th><th /></tr></thead>
          <tbody>{list.data.map((v) => (
            <tr key={v.id}>
              <td>{typeLabel(v.partnerType)}</td><td>v{v.version}</td><td><button className="link" onClick={() => setOpen(v)}>{v.title}</button></td>
              <td>{v.commissionBp !== null ? `${v.commissionBp / 100}%` : '—'}</td><td>{v.acceptedBy}</td><td><Badge value={v.status} />{v.publishedAt ? <div className="muted">{when(v.publishedAt)}</div> : null}</td>
              <td>{canWrite && v.status === 'draft' ? <button className="link" disabled={action.busy} onClick={() => { if (window.confirm(`Publish ${v.title} v${v.version}? It replaces the published ${typeLabel(v.partnerType)} agreement.`)) void action.run(() => api.post(`/partners/agreements/${v.id}/publish`), list.reload); }}>Publish</button> : null}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )) : <p className="muted">Loading…</p>}
      <Dialog title="New agreement version" open={drafting} onClose={() => setDrafting(false)}>{drafting ? <DraftForm onDone={() => { setDrafting(false); list.reload(); }} /> : null}</Dialog>
      <Dialog title={open ? `${open.title} (v${open.version})` : ''} open={!!open} onClose={() => setOpen(null)}>
        {open ? <><p className="muted">{typeLabel(open.partnerType)} · {open.status}{open.feeTerms ? ` · ${open.feeTerms}` : ''}</p><pre style={{ whiteSpace: 'pre-wrap' }}>{open.body}</pre></> : null}
      </Dialog>
    </div>
  );
}

function DraftForm({ onDone }: { onDone: () => void }) {
  const [form, setForm] = useState({ partnerType: 'distributor', title: '', body: '', commission: '', feeTerms: '' });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const commissionBp = form.commission ? Math.round(Number(form.commission.replace(',', '.')) * 100) : null;
    void run(() => api.post('/partners/agreements', { partnerType: form.partnerType, title: form.title, body: form.body, ...(commissionBp !== null ? { commissionBp } : {}), ...(form.feeTerms ? { feeTerms: form.feeTerms } : {}) }), onDone);
  };
  return (
    <form onSubmit={submit}>
      <div className="row">
        <Field label="For"><select value={form.partnerType} onChange={(e) => setForm({ ...form, partnerType: e.target.value })}>{Object.entries(PARTNER_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Commission (%)" hint="Recorded now; used for payouts in Phase 5"><input inputMode="decimal" value={form.commission} onChange={(e) => setForm({ ...form, commission: e.target.value.replace(/[^0-9.,]/g, '') })} /></Field>
      </div>
      <Field label="Title"><input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required minLength={2} maxLength={200} /></Field>
      <Field label="Fees" hint="Optional, for example: listing free; ₹500 a month for featured placement"><input value={form.feeTerms} onChange={(e) => setForm({ ...form, feeTerms: e.target.value })} maxLength={2000} /></Field>
      <Field label="Agreement text"><textarea rows={12} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} required minLength={10} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Save draft</button>
    </form>
  );
}
