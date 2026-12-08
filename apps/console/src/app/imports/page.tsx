/**
 * Bulk import of products from a spreadsheet saved as CSV: the template per category, a dry run with every error by
 *   row, applying a clean file in one batch, and reverting a batch.
 *
 * Why it exists: large catalogues (a supplier's whole range, an institution's rate contract) are kept in spreadsheets;
 *   checking before changing anything and being able to undo a batch makes that safe (Phase 2 specification).
 * Purpose: choose a category and download its template; upload a file (add, update, or add and update); see the
 *   errors by row and download the same file with an errors column to correct; apply; revert with a reason.
 * Must never: send a file anywhere but the API, or decide permissions (the API does).
 * Dependencies: ../../lib/*. Consumers: catalogue managers.
 */
'use client';
import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { labelled, type Category } from '../../lib/catalogue';
import { Shell } from '../../lib/shell';
import { Badge, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

interface Batch {
  id: string; number: string; mode: string; categoryName: string; fileName: string; status: string; rowCount: number; errorCount: number; itemCount: number;
  createdAt: string; createdByName: string | null; appliedAt: string | null; revertedAt: string | null; revertReason: string | null; approvalId: string | null;
}
interface BatchDetail extends Batch { errors: Array<{ rowNo: number; itemCode: string | null; errors: string[] }>; items: Array<{ itemId: string; code: string; name: string; action: string; status: string }> }
const MODES: Record<string, string> = { add_update: 'Add new items and update existing ones', add: 'Only add new items', update: 'Only update existing items' };

function download(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = fileName; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function ImportsPage() {
  return <Shell title="Bulk import"><Imports /></Shell>;
}

function Imports() {
  const [selectedId, select] = useQueryParam('id');
  const batches = useLoad(() => api.get<{ data: Batch[] }>('/imports').then((r) => r.data), []);
  return (
    <>
      <Upload onChecked={(id) => { batches.reload(); select(id); }} />
      <div className="split">
        <div className="card">
          <h2>Imports</h2>
          <ErrorNote error={batches.error} />
          {batches.data ? (batches.data.length === 0 ? <Empty>No imports yet.</Empty> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Import</th><th>Rows</th><th>Errors</th><th>Status</th></tr></thead>
              <tbody>{batches.data.map((b) => (
                <tr key={b.id} className={b.id === selectedId ? 'clickable selected' : 'clickable'} onClick={() => select(b.id)}>
                  <td><b>{b.number}</b><div className="muted">{b.fileName || '—'} · {b.categoryName} · {when(b.createdAt)}</div></td><td>{b.rowCount}</td><td>{b.errorCount}</td>
                  <td><Badge value={b.approvalId ? 'pending_approval' : b.status} /></td>
                </tr>
              ))}</tbody>
            </table></div>
          )) : <p className="muted">Loading…</p>}
        </div>
        <div>{selectedId ? <BatchView key={selectedId} id={selectedId} onChanged={batches.reload} /> : <div className="card"><Empty>Choose an import.</Empty></div>}</div>
      </div>
    </>
  );
}

function Upload({ onChecked }: { onChecked: (id: string) => void }) {
  const categories = useLoad(() => api.get<{ data: Category[] }>('/catalogue/categories').then((r) => labelled(r.data).filter((c) => c.kind !== 'service' && c.status === 'active')), []);
  const [categoryId, setCategoryId] = useState('');
  const [mode, setMode] = useState('add_update');
  const [file, setFile] = useState<File | null>(null);
  const action = useAction();
  const template = () => void action.run(() => api.get<{ fileName: string; csv: string }>(`/imports/template?categoryId=${categoryId}`), (t) => download(t.fileName, t.csv));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    void action.run(async () => api.post<{ id: string }>('/imports', { categoryId, mode, fileName: file.name, csv: await file.text() }), (r) => onChecked(r.id));
  };
  return (
    <div className="card">
      <h2>Check a file</h2>
      <p className="muted">Save the sheet as CSV (one row per variant; item fields may repeat on each row of an item). Checking changes nothing: every error is listed by row first. A blank cell keeps what is there now.</p>
      <form onSubmit={submit}>
        <div className="row">
          <Field label="Category"><select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} required><option value="">Choose…</option>{categories.data?.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></Field>
          <Field label="What the file does"><select value={mode} onChange={(e) => setMode(e.target.value)}>{Object.entries(MODES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="CSV file"><input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        </div>
        <ErrorNote error={action.error} />
        <div className="actions">
          <button type="button" className="secondary" disabled={!categoryId || action.busy} onClick={template}>Download template</button>
          <button disabled={!categoryId || !file || action.busy}>{action.busy ? 'Checking…' : 'Check the file'}</button>
        </div>
      </form>
    </div>
  );
}

function BatchView({ id, onChanged }: { id: string; onChanged: () => void }) {
  const batch = useLoad(() => api.get<BatchDetail>(`/imports/${id}`), [id]);
  const action = useAction();
  const b = batch.data;
  if (batch.error) return <div className="card"><ErrorNote error={batch.error} /></div>;
  if (!b) return <div className="card"><p className="muted">Loading…</p></div>;
  const refresh = () => { batch.reload(); onChanged(); };
  const apply = () => void action.run(() => api.post(`/imports/${b.id}/apply`), refresh);
  const revert = () => {
    const reason = window.prompt(`Why revert ${b.number}? Items it added are retired; items it updated go back to what was live before.`);
    if (reason) void action.run(() => api.post(`/imports/${b.id}/revert`, { reason }), refresh);
  };
  const errorsFile = () => void action.run(() => api.get<{ fileName: string; csv: string }>(`/imports/${b.id}/errors`), (f) => download(f.fileName, f.csv));
  return (
    <div className="card">
      <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>{b.number}</h2><Badge value={b.approvalId ? 'pending_approval' : b.status} /></div>
      <p>{b.fileName || 'File'} · {b.categoryName} · {MODES[b.mode]}</p>
      <p>{b.rowCount} {b.rowCount === 1 ? 'row' : 'rows'} · {b.errorCount} with errors · {b.itemCount} {b.itemCount === 1 ? 'item' : 'items'} {b.status === 'checked' ? 'would change' : 'changed'}</p>
      {b.revertReason ? <p className="muted">Reverted {when(b.revertedAt)}: {b.revertReason}</p> : null}
      <ErrorNote error={action.error} />
      <div className="actions" style={{ marginBottom: 12 }}>
        {b.errorCount > 0 ? <button className="secondary" onClick={errorsFile}>Download the file with errors</button> : null}
        {b.status === 'checked' && b.errorCount === 0 && !b.approvalId ? <button onClick={apply} disabled={action.busy}>Apply</button> : null}
        {b.approvalId ? <span className="muted">Waiting for a second person in Approvals.</span> : null}
        {b.status === 'applied' ? <button className="danger" onClick={revert} disabled={action.busy}>Revert</button> : null}
      </div>
      {b.errors.length ? (
        <div className="table-wrap"><table>
          <thead><tr><th>Row</th><th>Item</th><th>What to fix</th></tr></thead>
          <tbody>{b.errors.map((e) => <tr key={e.rowNo}><td>{e.rowNo}</td><td className="mono">{e.itemCode ?? ''}</td><td>{e.errors.join(' ')}</td></tr>)}</tbody>
        </table></div>
      ) : null}
      {b.items.length ? (
        <div className="table-wrap"><table>
          <thead><tr><th>Item</th><th>Change</th><th>Status now</th></tr></thead>
          <tbody>{b.items.slice(0, 500).map((i) => <tr key={i.itemId}><td>{i.name}<div className="muted mono">{i.code}</div></td><td>{i.action}</td><td><Badge value={i.status} /></td></tr>)}</tbody>
        </table></div>
      ) : null}
    </div>
  );
}
