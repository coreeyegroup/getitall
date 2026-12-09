/**
 * Approvals: the maker-checker queue. Requests made by one person wait here for a different person to decide.
 *
 * Why it exists: permission changes, role grants and risky settings need a second person (AGENTS.md guardrail);
 *   the checker must see exactly what will change before approving.
 * Purpose: list requests by status; show one request with its full payload; approve (optional reason), reject
 *   (reason required), or cancel your own pending request.
 * Must never: offer the maker a decision on their own request unless the API says nobody else can decide it
 *   (sole administrator: approve or reject with a required reason, audited as decided alone).
 * Dependencies: ../../lib/*. Consumers: checkers, makers, auditors.
 */
'use client';
import { useState } from 'react';
import { api, type Approval } from '../../lib/api';
import { Shell, useConsole } from '../../lib/shell';
import { Badge, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

const STATUSES = ['pending', 'approved', 'rejected', 'cancelled'];
const KINDS: Record<string, string> = {
  'identity.assignment.grant': 'Give a role',
  'identity.role.permissions': 'Change role permissions',
  'settings.change': 'Change a setting',
};

export default function ApprovalsPage() {
  return <Shell title="Approvals"><Approvals /></Shell>;
}

function Approvals() {
  const [status, setStatus] = useState('pending');
  const [selectedId, select] = useQueryParam('id');
  const list = useLoad(() => api.get<{ data: Approval[] }>(`/approvals?status=${status}&limit=200`).then((r) => r.data), [status]);
  return (
    <div className="split">
      <div className="card">
        <div className="toolbar">
          {STATUSES.map((s) => <button key={s} className={s === status ? '' : 'secondary'} onClick={() => setStatus(s)}>{s[0].toUpperCase() + s.slice(1)}</button>)}
        </div>
        <ErrorNote error={list.error} />
        {list.data?.length === 0 ? <Empty>No {status} requests.</Empty> : null}
        {list.data?.length ? (
          <div className="table-wrap"><table>
            <thead><tr><th>Request</th><th>By</th><th>When</th></tr></thead>
            <tbody>{list.data.map((a) => (
              <tr key={a.id} className={a.id === selectedId ? 'clickable selected' : 'clickable'} onClick={() => select(a.id)}>
                <td><b>{KINDS[a.kind] ?? a.kind}</b><div>{a.summary}</div></td><td>{a.makerName}</td><td>{when(a.createdAt)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : null}
      </div>
      <div>{selectedId ? <Detail key={selectedId} id={selectedId} onDecided={list.reload} /> : <div className="card"><Empty>Choose a request to review it.</Empty></div>}</div>
    </div>
  );
}

function Detail({ id, onDecided }: { id: string; onDecided: () => void }) {
  const { me, placeName, reloadApprovals } = useConsole();
  const request = useLoad(() => api.get<Approval>(`/approvals/${id}`), [id]);
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  const a = request.data;
  if (request.error) return <div className="card"><ErrorNote error={request.error} /></div>;
  if (!a) return <div className="card"><p className="muted">Loading…</p></div>;
  const mine = a.makerId === me.person.id;
  const done = () => { setReason(''); request.reload(); onDecided(); reloadApprovals(); };
  const decide = (verb: 'approve' | 'reject' | 'cancel', alone = false) =>
    void run(() => api.post(`/approvals/${a.id}/${verb}`, verb === 'cancel' ? {} : { ...(reason.trim() ? { reason: reason.trim() } : {}), ...(alone ? { alone: true } : {}) }), done);
  return (
    <div className="card">
      <h2>{KINDS[a.kind] ?? a.kind}</h2>
      <p>{a.summary}</p>
      <dl className="facts">
        <dt>Status</dt><dd><Badge value={a.status} /></dd>
        <dt>Requested by</dt><dd>{a.makerName} · {when(a.createdAt)}</dd>
        <dt>Where</dt><dd>{placeName(a.scopeNodeId)}</dd>
        <dt>Checker needs</dt><dd className="mono">{a.requiredPermission}</dd>
        {a.checkerName ? <><dt>Decided by</dt><dd>{a.checkerName} · {when(a.decidedAt)}</dd></> : null}
        {a.reason ? <><dt>Reason</dt><dd>{a.reason}</dd></> : null}
      </dl>
      <h3>Exactly what changes</h3>
      <pre>{JSON.stringify(a.payload, null, 2)}</pre>
      {a.status === 'pending' ? (
        mine && a.canDecideAlone ? (
          <>
            <p className="notice">Nobody else can approve this yet, so you can decide it yourself. Give a reason: it is kept in the audit log as a decision made alone. Once a second administrator exists, they will decide requests like this instead.</p>
            <Field label="Reason" hint="Required"><input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} /></Field>
            <ErrorNote error={error} />
            <div className="actions">
              <button disabled={busy || reason.trim().length < 3} onClick={() => decide('approve', true)}>Approve</button>
              <button className="danger" disabled={busy || reason.trim().length < 3} onClick={() => decide('reject', true)}>Reject</button>
              <button className="secondary" disabled={busy} onClick={() => decide('cancel')}>Cancel my request</button>
            </div>
          </>
        ) : mine ? (
          <>
            <p className="notice">You made this request, so someone else must decide it.</p>
            <ErrorNote error={error} />
            <button className="danger" disabled={busy} onClick={() => decide('cancel')}>Cancel my request</button>
          </>
        ) : (
          <>
            <Field label="Reason" hint="Required to reject; kept with the decision"><input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} /></Field>
            <ErrorNote error={error} />
            <div className="actions">
              <button disabled={busy} onClick={() => decide('approve')}>Approve</button>
              <button className="danger" disabled={busy || !reason.trim()} onClick={() => decide('reject')}>Reject</button>
            </div>
          </>
        )
      ) : null}
    </div>
  );
}
