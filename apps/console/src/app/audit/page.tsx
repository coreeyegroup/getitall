/**
 * Audit log: who did what, where and when. Read-only; entries can never be changed or deleted (database triggers).
 *
 * Why it exists: every change in the platform leaves a record; auditors and managers must be able to find it fast.
 * Purpose: list entries in scope, newest first, filtered by action, subject and person; load older pages; show an
 *   entry's details.
 * Must never: offer to edit or delete an entry, or show entries outside the reader's scope (the API filters).
 * Dependencies: ../../lib/*. Consumers: auditors, managers.
 */
'use client';
import { Fragment, useState, type FormEvent } from 'react';
import { api, query, type AuditEntry } from '../../lib/api';
import { Shell, useConsole } from '../../lib/shell';
import { Empty, ErrorNote, Field, useAction, when } from '../../lib/ui';
import { useEffect } from 'react';

export default function AuditPage() {
  return <Shell title="Audit log"><Audit /></Shell>;
}

function Audit() {
  const { placeName } = useConsole();
  const [filters, setFilters] = useState({ action: '', subjectType: '', subjectId: '' });
  const [applied, setApplied] = useState(filters);
  const [rows, setRows] = useState<AuditEntry[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  const load = (before: string | null) =>
    run(() => api.get<{ data: AuditEntry[]; nextBefore: string | null }>(`/audit${query({ ...applied, before, limit: 100 })}`), (r) => {
      setRows((current) => (before ? [...current, ...r.data] : r.data));
      setNext(r.nextBefore);
    });
  useEffect(() => { void load(null); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applied]);
  const submit = (e: FormEvent) => { e.preventDefault(); setApplied({ ...filters }); };

  return (
    <>
      <form className="card row" onSubmit={submit}>
        <Field label="Action starts with"><input value={filters.action} onChange={(e) => setFilters({ ...filters, action: e.target.value })} placeholder="settings. or identity.assignment" /></Field>
        <Field label="Subject type"><input value={filters.subjectType} onChange={(e) => setFilters({ ...filters, subjectType: e.target.value })} placeholder="geography.node" /></Field>
        <Field label="Subject ID"><input value={filters.subjectId} onChange={(e) => setFilters({ ...filters, subjectId: e.target.value })} /></Field>
        <div className="field"><button disabled={busy}>Filter</button></div>
      </form>
      <ErrorNote error={error} />
      <div className="card">
        {!busy && rows.length === 0 ? <Empty>No entries.</Empty> : null}
        {rows.length ? (
          <div className="table-wrap"><table>
            <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Subject</th><th>Where</th></tr></thead>
            <tbody>{rows.map((r) => (
              <Fragment key={r.id}>
                <tr className="clickable" onClick={() => setOpen(open === r.id ? null : r.id)}>
                  <td>{when(r.at)}</td><td>{r.actorLabel}</td><td className="mono">{r.action}</td>
                  <td><span className="muted">{r.subjectType}</span> <span className="mono">{r.subjectId.slice(0, 13)}</span></td><td>{placeName(r.scopeNodeId)}</td>
                </tr>
                {open === r.id ? <tr><td colSpan={5}><pre>{JSON.stringify({ subjectId: r.subjectId, requestId: r.requestId, detail: r.detail }, null, 2)}</pre></td></tr> : null}
              </Fragment>
            ))}</tbody>
          </table></div>
        ) : null}
        {next ? <button className="secondary" style={{ marginTop: 12 }} disabled={busy} onClick={() => load(next)}>Older entries</button> : null}
      </div>
    </>
  );
}
