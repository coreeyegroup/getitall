/**
 * My partner business: the partner workspace inside the console for a partner's own people (owner, catalogue
 * manager, accounts, technician).
 *
 * Why it exists: partners see the status of every part of their file with the reviewer's reason, keep their
 *   documents up to date, accept their agreement themselves, and pause or resume their offers (Phase 2
 *   specification, "Partner workspace"), before the separate partner site exists.
 * Purpose: list the partners the person works for and open one file in partner mode.
 * Must never: show another partner's file, or let a partner verify their own entries (the API refuses both).
 * Dependencies: ../../lib/*. Consumers: partner staff.
 */
'use client';
import { api } from '../../lib/api';
import { PartnerFile, typeLabel } from '../../lib/partners';
import { Shell } from '../../lib/shell';
import { Badge, Empty, ErrorNote, useLoad, useQueryParam } from '../../lib/ui';

interface Mine { id: string; number: string; legalName: string; tradeName: string | null; status: string; types: string[]; roles: string[] }

export default function MyPartnerPage() {
  return <Shell title="My partner business"><MyPartner /></Shell>;
}

function MyPartner() {
  const mine = useLoad(() => api.get<{ data: Mine[] }>('/partners/mine').then((r) => r.data), []);
  const [chosen, choose] = useQueryParam('id');
  const id = chosen ?? (mine.data?.length === 1 ? mine.data[0].id : null);
  if (mine.error) return <div className="card"><ErrorNote error={mine.error} /></div>;
  if (!mine.data) return <div className="card"><p className="muted">Loading…</p></div>;
  if (!mine.data.length) return <div className="card"><Empty>You do not work for a GETITALL partner yet. Ask your GETITALL contact to add you to your business's team.</Empty></div>;
  return (
    <>
      {mine.data.length > 1 ? (
        <div className="card"><div className="toolbar">{mine.data.map((p) => (
          <button key={p.id} className={p.id === id ? '' : 'secondary'} onClick={() => choose(p.id)}>{p.tradeName ?? p.legalName} <Badge value={p.status} /></button>
        ))}</div></div>
      ) : null}
      {id ? <PartnerFile key={id} id={id} can={{ manage: false, verify: false, approve: false }} /> : <div className="card"><Empty>Choose a business.</Empty></div>}
      {mine.data.length === 1 ? <p className="muted">{mine.data[0].number} · {mine.data[0].types.map(typeLabel).join(', ')} · your roles: {mine.data[0].roles.join(', ').replace(/_/g, ' ')}</p> : null}
    </>
  );
}
