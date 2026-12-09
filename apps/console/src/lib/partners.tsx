/**
 * The partner file as one screen, shared by GETITALL staff (Partners) and by the partner's own people (My partner
 * business): business details, tax IDs, bank account, documents with expiry, agreements, categories, coverage,
 * staff, offers and every verification decision, with the actions each viewer may take.
 *
 * Why it exists: a partner can sell or serve only after each part of their file is verified by someone other than
 *   the person who entered it (Phase 2 specification, "Partners"); both sides must see the same file and the same
 *   reasons.
 * Purpose: show the file; enter parts; verify or reject a part with a reason; accept the agreement (the partner
 *   themself) or record a signed copy (staff); ask a second person to activate; suspend, reactivate or close.
 * Must never: show a bank account number beyond its last four digits; decide permissions (the API does).
 * Dependencies: ./api, ./ui, ./shell, ./pricing, ./catalogue. Consumers: app/partners, app/my-partner.
 */
'use client';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api, query } from './api';
import { labelled, type Category, type Reference } from './catalogue';
import { PersonPicker, VariantPicker, type PriceList, type VariantChoice } from './pricing';
import { PlacePicker, useConsole } from './shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad, when } from './ui';

export const PARTNER_TYPES: Record<string, string> = { supplier: 'Supplier (brand or manufacturer)', distributor: 'Distributor or seller', service_company: 'Service company', professional: 'Individual professional', centre: 'Centre (store, salon, hub)' };
export const CONSTITUTIONS: Record<string, string> = { individual: 'Individual', proprietor: 'Proprietorship', partnership: 'Partnership', llp: 'LLP', company: 'Company', trust_society: 'Trust or society', other: 'Other' };
export const STAFF_ROLES: Record<string, string> = { owner: 'Owner', catalogue_manager: 'Catalogue manager', accounts: 'Accounts', technician: 'Technician' };
/** Suggested document types; any short code works, and categories name the licences they need. */
export const DOC_TYPES: Record<string, string> = {
  fssai: 'FSSAI licence', drug_licence: 'Drug licence', bis: 'BIS certificate', trade_licence: 'Trade licence', shop_establishment: 'Shop and establishment', gst_certificate: 'GST certificate',
  trademark: 'Trademark or brand ownership', brand_authorisation: 'Brand authorisation', insurance: 'Insurance', identity: 'Identity proof', police_check: 'Police or background check',
  premises_proof: 'Premises proof', premises_photos: 'Premises photos', training_certificate: 'Training certificate', other: 'Other',
};
export const typeLabel = (t: string) => PARTNER_TYPES[t]?.split(' (')[0] ?? t;
export const docName = (t: string) => DOC_TYPES[t] ?? t.replace(/_/g, ' ');

interface Checked { checkStatus: string; checkReason: string | null; enteredBy: string | null; checkedAt: string | null }
export interface PartnerSummary {
  id: string; number: string; legalName: string; tradeName: string | null; types: string[]; homeNodeName: string; status: string; checkStatus: string; payoutHold: boolean; offerCount?: number; pendingChecks?: number;
}
export interface PartnerFileData extends PartnerSummary, Checked {
  constitution: string; homeNodeId: string; phone: string | null; email: string | null; address: string | null; pincode: string | null; statusReason: string | null;
  approvalId: string | null; activatedAt: string | null; payoutHoldReason: string | null; version: number; viewerIs: 'staff' | 'partner'; myRoles: string[];
  taxIds: Array<Checked & { id: string; kind: string; value: string }>;
  bankAccounts: Array<Checked & { id: string; holderName: string; ifsc: string; accountLast4: string; method: string; current: boolean; createdAt: string }>;
  documents: Array<Checked & { id: string; docType: string; categoryId: string | null; categoryName: string | null; brandName: string | null; number: string | null; issuedOn: string | null; expiresOn: string | null; fileUrl: string | null; note: string | null; expiry: 'ok' | 'expiring' | 'expired' | null }>;
  staff: Array<{ id: string; personId: string; personName: string; role: string }>;
  categories: Array<{ id: string; categoryId: string; categoryName: string; requiredDocuments: string[]; status: string; reason: string | null; requestedBy: string | null }>;
  coverage: Array<{ id: string; nodeId: string; nodeName: string; nodeLevel: string; pincodes: string[] }>;
  offers: Array<{ id: string; itemId: string; itemName: string; itemKind: string; nodeName: string | null; priceListId: string | null; priceListName: string | null; minOrderQty: number; leadTimeHours: number | null; note: string | null; status: string; version: number }>;
  agreements: Array<{ partnerType: string; versionId: string | null; version: number | null; title: string | null; commissionBp: number | null; accepted: boolean; acceptedAt: string | null; onBehalf: boolean | null; lastAcceptedAt: string | null }>;
  verifications: Array<{ part: string; partId: string; decision: string; reason: string; decidedByName: string | null; decidedAt: string }>;
  readiness: string[];
}
export interface Can { manage: boolean; verify: boolean; approve: boolean }

type DialogState = null | 'edit' | 'tax' | 'bank' | 'document' | 'category' | 'coverage' | 'staff' | 'offer' | 'activate' | { decide: { part: string; id: string; label: string } } | { status: 'active' | 'suspended' | 'closed' };

/** The whole partner file with the actions this viewer may take. */
export function PartnerFile({ id, can, onChanged }: { id: string; can: Can; onChanged?: () => void }) {
  const { me } = useConsole();
  const file = useLoad(() => api.get<PartnerFileData>(`/partners/${id}`), [id]);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const action = useAction();
  const p = file.data;
  if (file.error) return <div className="card"><ErrorNote error={file.error} /></div>;
  if (!p) return <div className="card"><p className="muted">Loading…</p></div>;
  const refresh = () => { file.reload(); onChanged?.(); };
  const done = (message?: string) => { setDialog(null); if (message) setNotice(message); refresh(); };
  const staff = p.viewerIs === 'staff';
  const roles = new Set(p.myRoles);
  const open = p.status !== 'closed';
  const may = {
    details: open && (staff ? can.manage : roles.has('owner')),
    money: open && (staff ? can.manage : roles.has('owner') || roles.has('accounts')),
    documents: open && (staff ? can.manage : roles.size > 0 && !(roles.size === 1 && roles.has('technician'))),
    catalogue: open && staff && can.manage,
    verify: staff && can.verify,
  };
  // Only someone other than the person who entered a part may decide it.
  const decideButton = (part: string, partId: string, label: string, enteredBy: string | null, pending: boolean) =>
    may.verify && pending && enteredBy !== me?.person.id ? <button className="link" onClick={() => setDialog({ decide: { part, id: partId, label } })}>Verify or reject</button> : null;
  const checked = (c: Checked) => <><Badge value={c.checkStatus} />{c.checkReason ? <div className="muted">{c.checkReason}</div> : null}</>;
  const currentBank = p.bankAccounts.find((b) => b.current);
  return (
    <>
      <div className="card">
        <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>{p.tradeName ?? p.legalName} <span className="muted mono">{p.number}</span></h2><Badge value={p.status} /></div>
        <dl className="facts">
          <dt>Legal name</dt><dd>{p.legalName} ({CONSTITUTIONS[p.constitution] ?? p.constitution})</dd>
          <dt>Partner types</dt><dd>{p.types.map(typeLabel).join(', ')}</dd>
          <dt>Looked after by</dt><dd>{p.homeNodeName}</dd>
          <dt>Contact</dt><dd>{[p.phone, p.email].filter(Boolean).join(' · ') || '—'}{p.address ? <div className="muted">{p.address}{p.pincode ? ` ${p.pincode}` : ''}</div> : null}</dd>
          <dt>Business details</dt><dd>{checked(p)} {decideButton('business', p.id, 'business details', p.enteredBy, p.checkStatus === 'pending')}</dd>
          {p.activatedAt ? <><dt>Activated</dt><dd>{when(p.activatedAt)}{p.statusReason ? `: ${p.statusReason}` : ''}</dd></> : null}
          {p.status !== 'active' && p.statusReason && !p.activatedAt ? <><dt>Note</dt><dd>{p.statusReason}</dd></> : null}
        </dl>
        {p.payoutHold ? <p className="error" role="status">Payouts on hold: {p.payoutHoldReason}</p> : null}
        {p.status === 'applicant' ? (
          p.approvalId ? <p className="notice">Activation is waiting for a second person under Approvals.</p>
            : p.readiness.length ? <div className="notice"><b>Before activation:</b><ul>{p.readiness.map((r) => <li key={r}>{r}</li>)}</ul></div>
              : <p className="notice">Every part is verified: ready to activate.</p>
        ) : null}
        {notice ? <p className="notice">{notice}</p> : null}
        <ErrorNote error={action.error} />
        <div className="actions">
          {staff && can.manage && p.status === 'applicant' && !p.approvalId && !p.readiness.length ? <button onClick={() => setDialog('activate')}>Ask to activate</button> : null}
          {may.details ? <button className="secondary" onClick={() => setDialog('edit')}>Edit details</button> : null}
          {staff && can.approve && p.status === 'active' ? <button className="secondary" onClick={() => setDialog({ status: 'suspended' })}>Suspend</button> : null}
          {staff && can.approve && p.status === 'suspended' ? <button className="secondary" onClick={() => setDialog({ status: 'active' })}>Reactivate</button> : null}
          {staff && can.approve && open ? <button className="danger" onClick={() => setDialog({ status: 'closed' })}>Close</button> : null}
        </div>
      </div>

      <Section title="PAN, GSTIN and Udyam" action={may.money ? <button className="secondary" onClick={() => setDialog('tax')}>Add</button> : null}>
        {p.taxIds.length === 0 ? <Empty>No tax numbers yet. Every partner needs a verified PAN.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Kind</th><th>Number</th><th>Check</th><th /></tr></thead>
            <tbody>{p.taxIds.map((t) => (
              <tr key={t.id}><td>{t.kind.toUpperCase()}</td><td className="mono">{t.value}</td><td>{checked(t)}</td>
                <td>{decideButton('tax_id', t.id, `${t.kind.toUpperCase()} ${t.value}`, t.enteredBy, t.checkStatus === 'pending')}{' · '}
                  {may.money ? <button className="link" onClick={() => void action.run(() => api.post(`/partners/tax-ids/${t.id}/remove`), refresh)}>Remove</button> : null}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>

      <Section title="Bank account" action={may.money ? <button className="secondary" onClick={() => setDialog('bank')}>{currentBank ? 'Change' : 'Add'}</button> : null}>
        {!currentBank ? <Empty>No bank account yet.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Holder</th><th>Account</th><th>Checked by</th><th>Check</th><th /></tr></thead>
            <tbody>{p.bankAccounts.map((b) => (
              <tr key={b.id} className={b.current ? '' : 'muted'}><td>{b.holderName}{b.current ? '' : ' (replaced)'}</td><td className="mono">{b.ifsc} · …{b.accountLast4}</td><td>{b.method === 'penny_drop' ? 'Penny drop' : 'Cancelled cheque'}</td>
                <td>{checked(b)}</td><td>{b.current ? decideButton('bank_account', b.id, `bank account …${b.accountLast4}`, b.enteredBy, b.checkStatus === 'pending') : null}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>

      <Section title="Documents and licences" action={may.documents ? <button className="secondary" onClick={() => setDialog('document')}>Add document</button> : null}>
        {p.documents.length === 0 ? <Empty>No documents yet.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Document</th><th>For</th><th>Number</th><th>Expires</th><th>Check</th><th /></tr></thead>
            <tbody>{p.documents.map((d) => (
              <tr key={d.id}>
                <td>{d.fileUrl ? <a href={d.fileUrl} target="_blank" rel="noreferrer">{docName(d.docType)}</a> : docName(d.docType)}{d.note ? <div className="muted">{d.note}</div> : null}</td>
                <td>{[d.categoryName, d.brandName].filter(Boolean).join(', ') || 'all'}</td><td className="mono">{d.number ?? '—'}</td>
                <td>{d.expiresOn ?? 'no expiry'} {d.expiry && d.expiry !== 'ok' ? <Badge value={d.expiry} /> : null}</td><td>{checked(d)}</td>
                <td>{decideButton('document', d.id, docName(d.docType), d.enteredBy, d.checkStatus === 'pending')}{' · '}
                  {may.documents ? <button className="link" onClick={() => { if (window.confirm(`Remove ${docName(d.docType)}?`)) void action.run(() => api.post(`/partners/documents/${d.id}/remove`), refresh); }}>Remove</button> : null}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>

      <Section title="Agreements">
        <div className="table-wrap"><table>
          <thead><tr><th>Type</th><th>Published version</th><th>Accepted</th><th /></tr></thead>
          <tbody>{p.agreements.map((a) => (
            <tr key={a.partnerType}>
              <td>{typeLabel(a.partnerType)}</td>
              <td>{a.versionId ? `${a.title} (v${a.version}${a.commissionBp !== null ? `, commission ${a.commissionBp / 100}%` : ''})` : <span className="muted">none published yet</span>}</td>
              <td>{a.accepted ? `${when(a.acceptedAt)}${a.onBehalf ? ' (signed copy recorded by staff)' : ''}` : a.lastAcceptedAt ? <span className="muted">an older version, {when(a.lastAcceptedAt)}</span> : 'not yet'}</td>
              <td>{a.versionId && !a.accepted && open && (staff ? can.manage : roles.has('owner')) ? (
                <button className="link" disabled={action.busy} onClick={() => { if (window.confirm(staff ? 'Record that the partner signed this version on paper?' : `Accept "${a.title}" version ${a.version} for ${p.legalName}?`)) void action.run(() => api.post(`/partners/${p.id}/agreements/${a.versionId}/accept`), refresh); }}>
                  {staff ? 'Record signed copy' : 'Accept'}
                </button>
              ) : null}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </Section>

      <Section title="Categories" action={may.catalogue ? <button className="secondary" onClick={() => setDialog('category')}>Request a category</button> : null}>
        {p.categories.length === 0 ? <Empty>No categories yet: the partner sells or serves only in approved categories.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Category</th><th>Licences it needs</th><th>Status</th><th /></tr></thead>
            <tbody>{p.categories.map((c) => (
              <tr key={c.id}><td>{c.categoryName}</td><td>{c.requiredDocuments.length ? c.requiredDocuments.map(docName).join(', ') : '—'}</td>
                <td><Badge value={c.status} />{c.reason ? <div className="muted">{c.reason}</div> : null}</td>
                <td>{decideButton('category', c.id, `category ${c.categoryName}`, c.requestedBy, c.status === 'requested')}{' · '}
                  {may.catalogue ? <button className="link" onClick={() => void action.run(() => api.post(`/partners/categories/${c.id}/remove`), refresh)}>Remove</button> : null}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>

      <Section title="Places covered" action={may.catalogue ? <button className="secondary" onClick={() => setDialog('coverage')}>Add a place</button> : null}>
        {p.coverage.length === 0 ? <Empty>No places yet.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Place</th><th>Pincodes</th><th /></tr></thead>
            <tbody>{p.coverage.map((c) => (
              <tr key={c.id}><td>{c.nodeName} <span className="muted">{c.nodeLevel}</span></td><td>{c.pincodes.length ? c.pincodes.join(', ') : 'the whole place'}</td>
                <td>{may.catalogue ? <button className="link" onClick={() => void action.run(() => api.post(`/partners/coverage/${c.id}/remove`), refresh)}>Remove</button> : null}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>

      <Section title="Offers" action={may.catalogue ? <button className="secondary" onClick={() => setDialog('offer')}>Add an offer</button> : null}>
        {p.offers.length === 0 ? <Empty>No offers yet.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Product or service</th><th>Where</th><th>Price list</th><th>Minimum, lead time</th><th>Status</th><th /></tr></thead>
            <tbody>{p.offers.map((o) => (
              <tr key={o.id}><td>{o.itemName}<div className="muted">{o.itemKind}</div></td><td>{o.nodeName ?? 'everywhere covered'}</td><td>{o.priceListName ?? <span className="muted">price on request</span>}</td>
                <td>{o.minOrderQty}{o.leadTimeHours !== null ? `, ${o.leadTimeHours} h` : ''}</td><td><Badge value={o.status} /></td>
                <td>{open && (staff ? can.manage : roles.has('owner') || roles.has('catalogue_manager')) ? (
                  <>
                    <button className="link" onClick={() => void action.run(() => api.patch(`/partners/offers/${o.id}`, { version: o.version, status: o.status === 'active' ? 'paused' : 'active' }), refresh)}>{o.status === 'active' ? 'Pause' : 'Resume'}</button>{' · '}
                    <button className="link" onClick={() => { if (window.confirm(`Retire the offer for ${o.itemName}?`)) void action.run(() => api.patch(`/partners/offers/${o.id}`, { version: o.version, status: 'retired' }), refresh); }}>Retire</button>
                  </>
                ) : null}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>

      <Section title="Team" action={may.catalogue ? <button className="secondary" onClick={() => setDialog('staff')}>Add a person</button> : null}>
        {p.staff.length === 0 ? <Empty>No team members yet. Add the owner so they can use the partner workspace.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Person</th><th>Role</th><th /></tr></thead>
            <tbody>{p.staff.map((s) => (
              <tr key={s.id}><td>{s.personName}</td><td>{STAFF_ROLES[s.role] ?? s.role}</td>
                <td>{staff ? (can.manage ? <button className="link" onClick={() => void action.run(() => api.post(`/partners/staff/${s.id}/remove`), refresh)}>Remove</button> : null)
                  : roles.has('owner') && s.personId !== me?.person.id ? <button className="link" onClick={() => void action.run(() => api.post(`/partners/staff/${s.id}/remove`), refresh)}>Remove</button> : null}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>

      <Section title="Decisions">
        {p.verifications.length === 0 ? <Empty>No decisions yet.</Empty> : (
          <ul className="plain">{p.verifications.map((v, i) => <li key={i}><Badge value={v.decision} /> {v.part.replace(/_/g, ' ')}: {v.reason} <span className="muted">— {v.decidedByName ?? 'someone'}, {when(v.decidedAt)}</span></li>)}</ul>
        )}
      </Section>

      <Dialog title="Business details" open={dialog === 'edit'} onClose={() => setDialog(null)}>{dialog === 'edit' ? <DetailsForm partner={p} onDone={() => done('Saved. Changed details go back for verification.')} /> : null}</Dialog>
      <Dialog title="Add a tax number" open={dialog === 'tax'} onClose={() => setDialog(null)}>{dialog === 'tax' ? <TaxForm id={p.id} onDone={() => done()} /> : null}</Dialog>
      <Dialog title="Bank account" open={dialog === 'bank'} onClose={() => setDialog(null)}>{dialog === 'bank' ? <BankForm id={p.id} changing={!!currentBank} onDone={(hold) => done(hold ? 'Saved. Payouts are on hold until the new account is verified.' : 'Saved.')} /> : null}</Dialog>
      <Dialog title="Add a document" open={dialog === 'document'} onClose={() => setDialog(null)}>{dialog === 'document' ? <DocumentForm partner={p} onDone={() => done('Added. Someone else verifies it against the original.')} /> : null}</Dialog>
      <Dialog title="Request a category" open={dialog === 'category'} onClose={() => setDialog(null)}>{dialog === 'category' ? <CategoryForm id={p.id} onDone={() => done()} /> : null}</Dialog>
      <Dialog title="Add a place" open={dialog === 'coverage'} onClose={() => setDialog(null)}>{dialog === 'coverage' ? <CoverageForm id={p.id} onDone={() => done()} /> : null}</Dialog>
      <Dialog title="Add a team member" open={dialog === 'staff'} onClose={() => setDialog(null)}>{dialog === 'staff' ? <StaffForm id={p.id} onDone={() => done()} /> : null}</Dialog>
      <Dialog title="Add an offer" open={dialog === 'offer'} onClose={() => setDialog(null)}>{dialog === 'offer' ? <OfferForm partner={p} onDone={() => done('Offer added. "Why this price?" shows whether it can sell in a place, and why not.')} /> : null}</Dialog>
      <Dialog title={`Activate ${p.legalName}`} open={dialog === 'activate'} onClose={() => setDialog(null)}>{dialog === 'activate' ? <NoteForm label="What was checked" button="Send for activation" submit={(note) => api.post(`/partners/${p.id}/activate`, { note })} onDone={() => done('Sent: another person with the partner approver role activates it under Approvals.')} /> : null}</Dialog>
      {dialog && typeof dialog === 'object' && 'decide' in dialog ? (
        <Dialog title={`Verify or reject ${dialog.decide.label}`} open onClose={() => setDialog(null)}><DecideForm part={dialog.decide.part} id={dialog.decide.id} onDone={() => done()} /></Dialog>
      ) : null}
      {dialog && typeof dialog === 'object' && 'status' in dialog ? (
        <Dialog title={{ active: 'Reactivate', suspended: 'Suspend', closed: 'Close' }[dialog.status] + ` ${p.legalName}`} open onClose={() => setDialog(null)}>
          <NoteForm label="Reason" button={{ active: 'Reactivate', suspended: 'Suspend', closed: 'Close for good' }[dialog.status]} submit={(reason) => api.post(`/partners/${p.id}/status`, { version: p.version, status: dialog.status, reason })} onDone={() => done()} />
        </Dialog>
      ) : null}
    </>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <div className="card"><div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>{title}</h2>{action}</div>{children}</div>;
}

function NoteForm({ label, button, submit, onDone }: { label: string; button: string; submit: (note: string) => Promise<unknown>; onDone: () => void }) {
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(() => submit(note), onDone); }}>
      <Field label={label}><textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} required maxLength={1000} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>{button}</button>
    </form>
  );
}

function DecideForm({ part, id, onDone }: { part: string; id: string; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  const decide = (decision: 'verified' | 'rejected') => void run(() => api.post(`/partners/parts/${part}/${id}/decide`, { decision, reason, alone: true }), onDone);
  return (
    <form onSubmit={(e) => { e.preventDefault(); decide('verified'); }}>
      <p className="muted">Check it against the original document. Someone other than the person who entered it must decide, unless nobody else can (then your decision is marked as made alone in the audit log).</p>
      <Field label="What you checked, or why it is rejected"><textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} maxLength={1000} /></Field>
      <ErrorNote error={error} />
      <div className="actions"><button disabled={busy}>Verify</button><button type="button" className="danger" disabled={busy || reason.trim().length < 3} onClick={() => decide('rejected')}>Reject</button></div>
    </form>
  );
}

export function DetailsForm({ partner, onDone }: { partner?: PartnerFileData; onDone: (p: PartnerFileData) => void }) {
  const [form, setForm] = useState({
    legalName: partner?.legalName ?? '', tradeName: partner?.tradeName ?? '', constitution: partner?.constitution ?? 'proprietor', types: partner?.types ?? ['distributor'],
    homeNodeId: partner?.homeNodeId ?? null as string | null, phone: partner?.phone ?? '', email: partner?.email ?? '', address: partner?.address ?? '', pincode: partner?.pincode ?? '',
  });
  const { busy, error, run } = useAction();
  const toggle = (t: string) => setForm({ ...form, types: form.types.includes(t) ? form.types.filter((x) => x !== t) : [...form.types, t] });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body = { legalName: form.legalName, tradeName: form.tradeName || null, constitution: form.constitution, types: form.types, phone: form.phone || null, email: form.email || null, address: form.address || null, pincode: form.pincode || null };
    void run(() => (partner ? api.patch<PartnerFileData>(`/partners/${partner.id}`, { ...body, version: partner.version }) : api.post<PartnerFileData>('/partners', { ...Object.fromEntries(Object.entries(body).filter(([, v]) => v !== null)), homeNodeId: form.homeNodeId })), onDone);
  };
  return (
    <form onSubmit={submit}>
      <Field label="Legal name"><input value={form.legalName} onChange={(e) => setForm({ ...form, legalName: e.target.value })} required minLength={2} maxLength={200} /></Field>
      <div className="row">
        <Field label="Trade name" hint="Shown to buyers; optional"><input value={form.tradeName} onChange={(e) => setForm({ ...form, tradeName: e.target.value })} maxLength={200} /></Field>
        <Field label="Constitution"><select value={form.constitution} onChange={(e) => setForm({ ...form, constitution: e.target.value })}>{Object.entries(CONSTITUTIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      </div>
      <Field label="Partner types" hint="One partner can be several">
        <span className="checks">{Object.entries(PARTNER_TYPES).map(([k, v]) => <label key={k}><input type="checkbox" checked={form.types.includes(k)} onChange={() => toggle(k)} /> {v}</label>)}</span>
      </Field>
      {!partner ? <Field label="Looked after by" hint="The state, city or area team responsible"><PlacePicker value={form.homeNodeId} onChange={(homeNodeId) => setForm({ ...form, homeNodeId })} allowPlatform={false} levels={['state', 'city', 'area']} /></Field> : null}
      <div className="row">
        <Field label="Mobile"><input inputMode="numeric" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value.replace(/\D/g, '') })} pattern="[6-9][0-9]{9}" /></Field>
        <Field label="Email"><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} maxLength={200} /></Field>
      </div>
      <div className="row">
        <Field label="Address"><input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} maxLength={500} /></Field>
        <Field label="Pincode"><input inputMode="numeric" value={form.pincode} onChange={(e) => setForm({ ...form, pincode: e.target.value })} pattern="[1-9][0-9]{5}" /></Field>
      </div>
      <ErrorNote error={error} />
      <button disabled={busy || !form.types.length || (!partner && !form.homeNodeId)}>{partner ? 'Save' : 'Add partner'}</button>
    </form>
  );
}

function TaxForm({ id, onDone }: { id: string; onDone: () => void }) {
  const [kind, setKind] = useState('pan');
  const [value, setValue] = useState('');
  const { busy, error, run } = useAction();
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(() => api.post(`/partners/${id}/tax-ids`, { kind, value }), onDone); }}>
      <div className="row">
        <Field label="Kind"><select value={kind} onChange={(e) => setKind(e.target.value)}><option value="pan">PAN</option><option value="gstin">GSTIN (one per state)</option><option value="udyam">Udyam registration</option></select></Field>
        <Field label="Number" hint={kind === 'gstin' ? 'Checked by its check digit and against the PAN' : undefined}><input value={value} onChange={(e) => setValue(e.target.value.toUpperCase().trim())} required maxLength={20} /></Field>
      </div>
      <ErrorNote error={error} />
      <button disabled={busy}>Add</button>
    </form>
  );
}

function BankForm({ id, changing, onDone }: { id: string; changing: boolean; onDone: (hold: boolean) => void }) {
  const [form, setForm] = useState({ holderName: '', ifsc: '', accountNumber: '', method: 'cancelled_cheque' });
  const { busy, error, run } = useAction();
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(() => api.post<{ payoutHold: boolean }>(`/partners/${id}/bank-accounts`, form), (r) => onDone(r.payoutHold)); }}>
      {changing ? <p className="notice">A new account replaces the current one. Payouts stay on hold until someone else verifies it.</p> : null}
      <Field label="Account holder"><input value={form.holderName} onChange={(e) => setForm({ ...form, holderName: e.target.value })} required maxLength={200} /></Field>
      <div className="row">
        <Field label="IFSC"><input value={form.ifsc} onChange={(e) => setForm({ ...form, ifsc: e.target.value.toUpperCase().trim() })} required pattern="[A-Za-z]{4}0[A-Za-z0-9]{6}" /></Field>
        <Field label="Account number" hint="Stored sealed; only the last four digits are shown"><input inputMode="numeric" autoComplete="off" value={form.accountNumber} onChange={(e) => setForm({ ...form, accountNumber: e.target.value.replace(/\D/g, '') })} required pattern="[0-9]{9,18}" /></Field>
      </div>
      <Field label="Checked by"><select value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}><option value="cancelled_cheque">Cancelled cheque (checked by hand)</option><option value="penny_drop">Penny drop</option></select></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Save</button>
    </form>
  );
}

function DocumentForm({ partner, onDone }: { partner: PartnerFileData; onDone: () => void }) {
  const staff = partner.viewerIs === 'staff';
  const brands = useLoad(() => (staff ? api.get<{ data: Reference[] }>('/catalogue/brands').then((r) => r.data) : Promise.resolve([] as Reference[])), [staff]);
  const [form, setForm] = useState({ docType: 'fssai', otherType: '', categoryId: '', brandId: '', number: '', issuedOn: '', expiresOn: '', fileUrl: '', note: '' });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const docType = form.docType === 'other' ? form.otherType : form.docType;
    const body = { docType, categoryId: form.categoryId, brandId: form.brandId, number: form.number, issuedOn: form.issuedOn, expiresOn: form.expiresOn, fileUrl: form.fileUrl, note: form.note };
    void run(() => api.post(`/partners/${partner.id}/documents`, Object.fromEntries(Object.entries(body).filter(([, v]) => v !== ''))), onDone);
  };
  return (
    <form onSubmit={submit}>
      <div className="row">
        <Field label="Document"><select value={form.docType} onChange={(e) => setForm({ ...form, docType: e.target.value })}>{Object.entries(DOC_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        {form.docType === 'other' ? <Field label="Code" hint="Lower-case, for example gas_licence"><input value={form.otherType} onChange={(e) => setForm({ ...form, otherType: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '') })} required pattern="[a-z][a-z0-9_]{1,39}" /></Field> : null}
      </div>
      <div className="row">
        <Field label="For category" hint="Optional: a licence for one category"><select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}><option value="">All</option>{partner.categories.map((c) => <option key={c.categoryId} value={c.categoryId}>{c.categoryName}</option>)}</select></Field>
        {staff ? <Field label="For brand" hint="Needed for a brand authorisation"><select value={form.brandId} onChange={(e) => setForm({ ...form, brandId: e.target.value })}><option value="">—</option>{brands.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field> : null}
      </div>
      <div className="row">
        <Field label="Number"><input value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} maxLength={80} /></Field>
        <Field label="Issued"><input type="date" value={form.issuedOn} onChange={(e) => setForm({ ...form, issuedOn: e.target.value })} /></Field>
        <Field label="Expires" hint="Offers that need it stop the day after"><input type="date" value={form.expiresOn} onChange={(e) => setForm({ ...form, expiresOn: e.target.value })} /></Field>
      </div>
      <Field label="Link to the file" hint="Optional https link"><input value={form.fileUrl} onChange={(e) => setForm({ ...form, fileUrl: e.target.value })} pattern="https://.+" /></Field>
      <Field label="Note"><input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} maxLength={500} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Add document</button>
    </form>
  );
}

function CategoryForm({ id, onDone }: { id: string; onDone: () => void }) {
  const categories = useLoad(() => api.get<{ data: Category[] }>('/catalogue/categories').then((r) => labelled(r.data).filter((c) => c.status === 'active')), []);
  const [categoryId, setCategoryId] = useState('');
  const { busy, error, run } = useAction();
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(() => api.post(`/partners/${id}/categories`, { categoryId }), onDone); }}>
      <p className="muted">A verifier approves it once the licences the category needs are verified. Approval covers every category below it.</p>
      <Field label="Category"><select aria-label="Category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} required><option value="">Choose…</option>{categories.data?.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></Field>
      <ErrorNote error={error} />
      <button disabled={busy || !categoryId}>Request</button>
    </form>
  );
}

function CoverageForm({ id, onDone }: { id: string; onDone: () => void }) {
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [pincodes, setPincodes] = useState('');
  const { busy, error, run } = useAction();
  const list = pincodes.split(/[\s,]+/).filter(Boolean);
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(() => api.post(`/partners/${id}/coverage`, { nodeId, ...(list.length ? { pincodes: list } : {}) }), onDone); }}>
      <Field label="Place"><PlacePicker value={nodeId} onChange={setNodeId} allowPlatform={false} levels={['state', 'city', 'area']} /></Field>
      <Field label="Only these pincodes" hint="Optional, separated by commas; empty: the whole place"><input value={pincodes} onChange={(e) => setPincodes(e.target.value)} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy || !nodeId}>Add</button>
    </form>
  );
}

function StaffForm({ id, onDone }: { id: string; onDone: () => void }) {
  const [personId, setPersonId] = useState<string | null>(null);
  const [role, setRole] = useState('owner');
  const { busy, error, run } = useAction();
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(() => api.post(`/partners/${id}/staff`, { personId, role }), onDone); }}>
      <p className="muted">Add the person under People and access first (with a user ID so they can log in to the partner workspace).</p>
      <PersonPicker value={personId} onChange={setPersonId} />
      <Field label="Role"><select value={role} onChange={(e) => setRole(e.target.value)}>{Object.entries(STAFF_ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      <ErrorNote error={error} />
      <button disabled={busy || !personId}>Add</button>
    </form>
  );
}

function OfferForm({ partner, onDone }: { partner: PartnerFileData; onDone: () => void }) {
  const [choice, setChoice] = useState<VariantChoice | null>(null);
  const lists = useLoad(() => api.get<{ data: PriceList[] }>(`/pricing/lists${query({ sellerId: partner.id })}`).then((r) => r.data.filter((l) => l.status !== 'retired')), [partner.id]);
  const [form, setForm] = useState({ nodeId: '', priceListId: '', minOrderQty: '1', leadTimeHours: '', note: '' });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post(`/partners/${partner.id}/offers`, {
      itemId: choice?.itemId, minOrderQty: Number(form.minOrderQty) || 1, ...(form.nodeId ? { nodeId: form.nodeId } : {}), ...(form.priceListId ? { priceListId: form.priceListId } : {}),
      ...(form.leadTimeHours ? { leadTimeHours: Number(form.leadTimeHours) } : {}), ...(form.note ? { note: form.note } : {}),
    }), onDone);
  };
  return (
    <form onSubmit={submit}>
      <VariantPicker value={choice} onChange={setChoice} />
      <div className="row">
        <Field label="Where" hint="Empty: everywhere the partner covers"><select value={form.nodeId} onChange={(e) => setForm({ ...form, nodeId: e.target.value })}><option value="">Everywhere covered</option>{partner.coverage.map((c) => <option key={c.nodeId} value={c.nodeId}>{c.nodeName}</option>)}</select></Field>
        <Field label="Partner's price list" hint="Make one under Price lists with this partner as the seller; empty: price on request">
          <select aria-label="Partner's price list" value={form.priceListId} onChange={(e) => setForm({ ...form, priceListId: e.target.value })}><option value="">Price on request</option>{lists.data?.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.status})</option>)}</select>
        </Field>
      </div>
      <div className="row">
        <Field label="Minimum order"><input inputMode="numeric" value={form.minOrderQty} onChange={(e) => setForm({ ...form, minOrderQty: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Lead time (hours)"><input inputMode="numeric" value={form.leadTimeHours} onChange={(e) => setForm({ ...form, leadTimeHours: e.target.value.replace(/\D/g, '') })} /></Field>
      </div>
      <Field label="Note"><input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} maxLength={500} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy || !choice}>Add offer</button>
    </form>
  );
}
