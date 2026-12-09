/**
 * Partners: suppliers, distributors, service companies, individual professionals and centres, with their file
 * verified part by part and activated by a second person.
 *
 * Why it exists: a partner can sell or serve only after each part of their file is verified by someone other than
 *   the person who entered it (Phase 2 specification, "Partners").
 * Purpose: find partners (by status, type, name, number, PAN or GSTIN), add one in a place, and open the file.
 * Must never: decide permissions (the API does).
 * Dependencies: ../../lib/*. Consumers: partner onboarding officers, partner approvers, readers.
 */
'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api, holds, query } from '../../lib/api';
import { DetailsForm, PARTNER_TYPES, PartnerFile, typeLabel, type PartnerSummary } from '../../lib/partners';
import { Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, useLoad, useQueryParam } from '../../lib/ui';

export default function PartnersPage() {
  return <Shell title="Partners"><Partners /></Shell>;
}

function Partners() {
  const { me } = useConsole();
  const can = { manage: holds(me, 'partners:manage'), verify: holds(me, 'partners:verify'), approve: holds(me, 'partners:approve') };
  const [selectedId, select] = useQueryParam('id');
  const params = useSearchParams();
  const [filter, setFilter] = useState({ status: params.get('status') ?? '', type: '', q: '' });
  const [creating, setCreating] = useState(false);
  const list = useLoad(() => api.get<{ data: PartnerSummary[] }>(`/partners${query({ status: filter.status || null, type: filter.type || null, q: filter.q.trim() || null })}`).then((r) => r.data), [filter.status, filter.type, filter.q]);
  return (
    <>
      <div className="split">
        <div className="card">
          <div className="toolbar">
            <select aria-label="Status" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}><option value="">Any status</option><option value="applicant">Applicants</option><option value="active">Active</option><option value="suspended">Suspended</option><option value="closed">Closed</option></select>
            <select aria-label="Partner type" value={filter.type} onChange={(e) => setFilter({ ...filter, type: e.target.value })}><option value="">Every type</option>{Object.entries(PARTNER_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <input type="search" placeholder="Name, PT number, PAN or GSTIN" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} aria-label="Find" />
            <span style={{ flex: 1 }} />
            <Link href="/partner-documents/">Expiring documents</Link>
            <Link href="/partner-agreements/">Agreements</Link>
            {can.manage ? <button onClick={() => setCreating(true)}>New partner</button> : null}
          </div>
          <ErrorNote error={list.error} />
          {list.data ? (list.data.length === 0 ? <Empty>No partners match.</Empty> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Partner</th><th>Types</th><th>Looked after by</th><th>To check</th><th>Offers</th><th>Status</th></tr></thead>
              <tbody>{list.data.map((p) => (
                <tr key={p.id} className={p.id === selectedId ? 'clickable selected' : 'clickable'} onClick={() => select(p.id)}>
                  <td><b>{p.tradeName ?? p.legalName}</b><div className="muted">{p.number}{p.tradeName ? ` · ${p.legalName}` : ''}</div></td>
                  <td>{p.types.map(typeLabel).join(', ')}</td><td>{p.homeNodeName}</td><td>{p.pendingChecks ? <Badge value="pending" /> : null} {p.pendingChecks || '—'}</td>
                  <td>{p.offerCount ?? 0}</td><td><Badge value={p.status} />{p.payoutHold ? <div className="muted">payouts on hold</div> : null}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )) : <p className="muted">Loading…</p>}
        </div>
        <div>{selectedId ? <PartnerFile key={selectedId} id={selectedId} can={can} onChanged={list.reload} /> : <div className="card"><Empty>Choose a partner.</Empty></div>}</div>
      </div>
      <Dialog title="New partner" open={creating} onClose={() => setCreating(false)}>
        {creating ? <DetailsForm onDone={(p) => { setCreating(false); list.reload(); select(p.id); }} /> : null}
      </Dialog>
    </>
  );
}
