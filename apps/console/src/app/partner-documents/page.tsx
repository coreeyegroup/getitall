/**
 * Partner documents that have expired or expire soon, across the places the reader looks after.
 *
 * Why it exists: "partner documents expire silently" is a gap the benchmarks leave open; an expired licence stops
 *   the offers that need it at once, so the team must renew documents before then (Phase 2 specification).
 * Purpose: list documents by expiry date within a window (default: the reminder setting), with the partner.
 * Must never: change a document (renewals are added on the partner's file and verified there).
 * Dependencies: ../../lib/*. Consumers: partner onboarding, compliance.
 */
'use client';
import Link from 'next/link';
import { useState } from 'react';
import { api, query } from '../../lib/api';
import { docName } from '../../lib/partners';
import { Shell } from '../../lib/shell';
import { Badge, Empty, ErrorNote, Field, useLoad } from '../../lib/ui';

interface Row { id: string; partnerId: string; partnerNumber: string; partnerName: string; partnerStatus: string; homeNodeName: string; docType: string; categoryName: string | null; brandName: string | null; number: string | null; expiresOn: string; checkStatus: string; expired: boolean }

export default function ExpiringPage() {
  return <Shell title="Expiring partner documents"><Expiring /></Shell>;
}

function Expiring() {
  const [days, setDays] = useState('');
  const list = useLoad(() => api.get<{ days: number; data: Row[] }>(`/partners/documents/expiring${query({ days: days || null })}`), [days]);
  return (
    <div className="card">
      <div className="toolbar">
        <Field label="Within days" hint={list.data ? `Default from the setting: ${list.data.days}` : undefined}><input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, '').slice(0, 3))} placeholder="setting" /></Field>
      </div>
      <ErrorNote error={list.error} />
      {list.data ? (list.data.data.length === 0 ? <Empty>Nothing expires in this window.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Expires</th><th>Partner</th><th>Document</th><th>For</th><th>Number</th><th>Check</th></tr></thead>
          <tbody>{list.data.data.map((d) => (
            <tr key={d.id}>
              <td>{d.expiresOn} <Badge value={d.expired ? 'expired' : 'expiring'} /></td>
              <td><Link href={`/partners/?id=${d.partnerId}`}>{d.partnerName}</Link><div className="muted">{d.partnerNumber} · {d.homeNodeName} · {d.partnerStatus}</div></td>
              <td>{docName(d.docType)}</td><td>{[d.categoryName, d.brandName].filter(Boolean).join(', ') || 'all'}</td><td className="mono">{d.number ?? '—'}</td><td><Badge value={d.checkStatus} /></td>
            </tr>
          ))}</tbody>
        </table></div>
      )) : <p className="muted">Loading…</p>}
    </div>
  );
}
