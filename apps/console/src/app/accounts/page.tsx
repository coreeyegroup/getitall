/**
 * Business and institution accounts: who buys for a shop, school, hospital, hotel, association or company, from
 * which sites and GSTINs, under which agreement, rules and payment terms.
 *
 * Why it exists: business and institutional buyers get their own prices, packs and quotes; their account is set up
 *   and verified once so checkout (Phase 3) and booking (Phase 4) can use it (Phase 2 specification, "Institutions").
 * Purpose: list and find accounts; create one in a place; add sites (GSTIN checked), people and agreements; record
 *   payment terms and buying rules; ask a second person to verify and activate; suspend, reactivate or close.
 * Must never: grant credit (terms are recorded only); decide permissions (the API does).
 * Dependencies: ../../lib/*. Consumers: institutional sales, account managers, readers.
 */
'use client';
import Link from 'next/link';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api, holds, query } from '../../lib/api';
import { money, MoneyInput, MEMBER_ROLES, ORGANISATION_TYPES, PersonPicker, type Organisation, type OrganisationDetail } from '../../lib/pricing';
import { PlacePicker, Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

export default function AccountsPage() {
  return <Shell title="Business and institution accounts"><Accounts /></Shell>;
}

const label = (t: string) => t.replace(/_/g, ' ');

function Accounts() {
  const { me } = useConsole();
  const canManage = holds(me, 'accounts:manage');
  const [selectedId, select] = useQueryParam('id');
  const [filter, setFilter] = useState({ buyerType: '', status: '', q: '' });
  const [creating, setCreating] = useState(false);
  const list = useLoad(() => api.get<{ data: Organisation[] }>(`/accounts/organisations${query({ buyerType: filter.buyerType || null, status: filter.status || null, q: filter.q.trim() || null })}`).then((r) => r.data), [filter.buyerType, filter.status, filter.q]);
  return (
    <>
      <div className="split">
        <div className="card">
          <div className="toolbar">
            <select aria-label="Buyer type" value={filter.buyerType} onChange={(e) => setFilter({ ...filter, buyerType: e.target.value })}><option value="">Businesses and institutions</option><option value="business">Businesses</option><option value="institution">Institutions</option></select>
            <select aria-label="Status" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}><option value="">Any status</option><option value="pending">Pending</option><option value="active">Active</option><option value="suspended">Suspended</option><option value="closed">Closed</option></select>
            <input type="search" placeholder="Name or GSTIN" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} aria-label="Find" />
            <span style={{ flex: 1 }} />
            <Link href="/groups/">Buyer groups</Link>
            {canManage ? <button onClick={() => setCreating(true)}>New account</button> : null}
          </div>
          <ErrorNote error={list.error} />
          {list.data ? (list.data.length === 0 ? <Empty>No accounts match.</Empty> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Account</th><th>Type</th><th>Looked after by</th><th>Sites</th><th>Status</th></tr></thead>
              <tbody>{list.data.map((o) => (
                <tr key={o.id} className={o.id === selectedId ? 'clickable selected' : 'clickable'} onClick={() => select(o.id)}>
                  <td><b>{o.legalName}</b>{o.tradeName ? <div className="muted">{o.tradeName}</div> : null}</td><td>{o.buyerType}<div className="muted">{label(o.type)}</div></td><td>{o.homeNodeName}</td><td>{o.siteCount ?? 0}</td><td><Badge value={o.status} /></td>
                </tr>
              ))}</tbody>
            </table></div>
          )) : <p className="muted">Loading…</p>}
        </div>
        <div>{selectedId ? <Detail key={selectedId} id={selectedId} canManage={canManage} onChanged={list.reload} /> : <div className="card"><Empty>Choose an account.</Empty></div>}</div>
      </div>
      <Dialog title="New account" open={creating} onClose={() => setCreating(false)}>
        {creating ? <AccountForm onDone={(o) => { setCreating(false); list.reload(); select(o.id); }} /> : null}
      </Dialog>
    </>
  );
}

function AccountForm({ onDone }: { onDone: (o: OrganisationDetail) => void }) {
  const [form, setForm] = useState({ buyerType: 'business', type: 'shop', legalName: '', tradeName: '', pan: '', homeNodeId: null as string | null });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post<OrganisationDetail>('/accounts/organisations', { buyerType: form.buyerType, type: form.type, legalName: form.legalName, homeNodeId: form.homeNodeId, ...(form.tradeName ? { tradeName: form.tradeName } : {}), ...(form.pan ? { pan: form.pan } : {}) }), onDone);
  };
  return (
    <form onSubmit={submit}>
      <div className="row">
        <Field label="Buys as"><select value={form.buyerType} onChange={(e) => setForm({ ...form, buyerType: e.target.value })}><option value="business">A business</option><option value="institution">An institution</option></select></Field>
        <Field label="Kind"><select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>{ORGANISATION_TYPES.map((t) => <option key={t} value={t}>{label(t)}</option>)}</select></Field>
      </div>
      <Field label="Legal name"><input value={form.legalName} onChange={(e) => setForm({ ...form, legalName: e.target.value })} required maxLength={200} /></Field>
      <Field label="Trade name" hint="Optional"><input value={form.tradeName} onChange={(e) => setForm({ ...form, tradeName: e.target.value })} maxLength={200} /></Field>
      <Field label="PAN" hint="Optional"><input value={form.pan} onChange={(e) => setForm({ ...form, pan: e.target.value.toUpperCase() })} pattern="[A-Z]{5}[0-9]{4}[A-Z]" /></Field>
      <Field label="Looked after by" hint="The state, city or area team responsible"><PlacePicker value={form.homeNodeId} onChange={(homeNodeId) => setForm({ ...form, homeNodeId })} allowPlatform={false} levels={['state', 'city', 'area']} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy || !form.homeNodeId}>Create account</button>
    </form>
  );
}

type DialogState = null | 'site' | 'member' | 'agreement' | 'terms' | 'activate';

function Detail({ id, canManage, onChanged }: { id: string; canManage: boolean; onChanged: () => void }) {
  const { placeName } = useConsole();
  const account = useLoad(() => api.get<OrganisationDetail>(`/accounts/organisations/${id}`), [id]);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const action = useAction();
  const o = account.data;
  if (account.error) return <div className="card"><ErrorNote error={account.error} /></div>;
  if (!o) return <div className="card"><p className="muted">Loading…</p></div>;
  const refresh = () => { account.reload(); onChanged(); };
  const done = (message?: string) => { setDialog(null); if (message) setNotice(message); refresh(); };
  const setStatus = (status: 'active' | 'suspended' | 'closed') => {
    if (status !== 'active' && !window.confirm(`${status === 'closed' ? 'Close' : 'Suspend'} ${o.legalName}? ${status === 'closed' ? 'A closed account stays closed.' : 'It cannot buy until reactivated.'}`)) return;
    void action.run(() => api.patch(`/accounts/organisations/${o.id}`, { version: o.version, status }), refresh);
  };
  const editable = canManage && o.status !== 'closed';
  const terms = o.paymentTerms;
  return (
    <>
      <div className="card">
        <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>{o.legalName}</h2><Badge value={o.status} /></div>
        <dl className="facts">
          <dt>Buys as</dt><dd>{o.buyerType} ({label(o.type)})</dd>
          {o.tradeName ? <><dt>Trade name</dt><dd>{o.tradeName}</dd></> : null}
          <dt>PAN</dt><dd className="mono">{o.pan ?? '—'}</dd>
          <dt>Looked after by</dt><dd>{o.homeNodeName}</dd>
          <dt>Verified</dt><dd>{o.verifiedAt ? `${when(o.verifiedAt)}: ${o.verificationNote}` : o.approvalId ? 'waiting for a second person' : 'not yet'}</dd>
          <dt>Payment terms</dt><dd>{terms.method === 'credit' ? `Credit, Net ${terms.creditDays}${terms.creditLimitPaise ? `, limit ${money(terms.creditLimitPaise)}` : ''} (recorded only)` : label(terms.method)}</dd>
          <dt>Buying rules</dt><dd>{[o.buyingRules.approvalAbovePaise ? `approval above ${money(o.buyingRules.approvalAbovePaise)}` : null, o.buyingRules.monthlyBudgetPaisePerSite ? `budget ${money(o.buyingRules.monthlyBudgetPaisePerSite)} per site a month` : null].filter(Boolean).join('; ') || 'none'} (enforced at checkout from Phase 3)</dd>
          <dt>Buyer groups</dt><dd>{o.groups.length ? o.groups.map((g) => g.name).join(', ') : '—'}</dd>
        </dl>
        {notice ? <p className="notice">{notice}</p> : null}
        <ErrorNote error={action.error} />
        {editable ? (
          <div className="actions">
            {o.status === 'pending' && !o.approvalId ? <button onClick={() => setDialog('activate')}>Ask to verify and activate</button> : null}
            <button className="secondary" onClick={() => setDialog('terms')}>Terms and rules</button>
            {o.status === 'active' ? <button className="secondary" disabled={action.busy} onClick={() => setStatus('suspended')}>Suspend</button> : null}
            {o.status === 'suspended' ? <button className="secondary" disabled={action.busy} onClick={() => setStatus('active')}>Reactivate</button> : null}
            <button className="danger" disabled={action.busy} onClick={() => setStatus('closed')}>Close</button>
          </div>
        ) : null}
        <p className="muted"><Link href={`/quotes/`}>Quotes</Link> · <Link href="/price-check/">Check a price for this account</Link></p>
      </div>
      <Section title="Sites" action={editable ? <button className="secondary" onClick={() => setDialog('site')}>Add site</button> : null}>
        {o.sites.length === 0 ? <Empty>No sites. A business needs a site with its GSTIN.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Site</th><th>GSTIN</th><th>Area</th><th>Use</th><th /></tr></thead>
            <tbody>{o.sites.map((s) => (
              <tr key={s.id}>
                <td>{s.name}<div className="muted">{s.address}{s.pincode ? ` ${s.pincode}` : ''}</div></td><td className="mono">{s.gstin ?? '—'}</td>
                <td>{s.areaNodeId ? placeName(s.areaNodeId) : 'not served yet'}</td><td>{s.uses} {s.status !== 'active' ? <Badge value={s.status} /> : null}</td>
                <td>{editable && s.status === 'active' ? <button className="link" onClick={() => { if (window.confirm(`Close the site ${s.name}?`)) void action.run(() => api.patch(`/accounts/sites/${s.id}`, { version: s.version, status: 'closed' }), refresh); }}>Close</button> : null}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>
      <Section title="People" action={editable ? <button className="secondary" onClick={() => setDialog('member')}>Add person</button> : null}>
        {o.members.length === 0 ? <Empty>No people yet: add buyers, approvers and finance contacts.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Person</th><th>Role</th><th>Sites</th><th /></tr></thead>
            <tbody>{o.members.map((m) => (
              <tr key={m.id}>
                <td>{m.personName}</td><td>{label(m.role)}</td><td>{m.siteIds.length ? m.siteIds.map((sid) => o.sites.find((s) => s.id === sid)?.name ?? '…').join(', ') : 'all'}</td>
                <td>{editable ? <button className="link" onClick={() => void action.run(() => api.post(`/accounts/members/${m.id}/remove`), refresh)}>Remove</button> : null}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>
      <Section title="Agreements" action={editable ? <button className="secondary" onClick={() => setDialog('agreement')}>Add agreement</button> : null}>
        {o.agreements.length === 0 ? <Empty>No agreement on file.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Reference</th><th>Kind</th><th>Valid</th><th /></tr></thead>
            <tbody>{o.agreements.map((a) => (
              <tr key={a.id}>
                <td>{a.documentUrl ? <a href={a.documentUrl} target="_blank" rel="noreferrer">{a.reference}</a> : a.reference}{a.note ? <div className="muted">{a.note}</div> : null}</td><td>{label(a.kind)}</td>
                <td>{a.validFrom ?? '…'} to {a.validTo ?? '…'} {a.status !== 'active' ? <Badge value={a.status} /> : null}</td>
                <td>{editable && a.status === 'active' ? <button className="link" onClick={() => void action.run(() => api.post(`/accounts/agreements/${a.id}/end`), refresh)}>End</button> : null}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>
      <Dialog title="Add a site" open={dialog === 'site'} onClose={() => setDialog(null)}>{dialog === 'site' ? <SiteForm id={o.id} onDone={(notes) => done(notes.length ? notes.join(' ') : 'Site added.')} /> : null}</Dialog>
      <Dialog title="Add a person" open={dialog === 'member'} onClose={() => setDialog(null)}>{dialog === 'member' ? <MemberForm account={o} onDone={() => done()} /> : null}</Dialog>
      <Dialog title="Add an agreement" open={dialog === 'agreement'} onClose={() => setDialog(null)}>{dialog === 'agreement' ? <AgreementForm id={o.id} onDone={() => done()} /> : null}</Dialog>
      <Dialog title="Payment terms and buying rules" open={dialog === 'terms'} onClose={() => setDialog(null)}>{dialog === 'terms' ? <TermsForm account={o} onDone={() => done('Saved.')} /> : null}</Dialog>
      <Dialog title={`Verify and activate ${o.legalName}`} open={dialog === 'activate'} onClose={() => setDialog(null)}>{dialog === 'activate' ? <ActivateForm id={o.id} onDone={() => done('Sent for verification: another person with the verify permission approves it under Approvals.')} /> : null}</Dialog>
    </>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <div className="card"><div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>{title}</h2>{action}</div>{children}</div>;
}

function SiteForm({ id, onDone }: { id: string; onDone: (notes: string[]) => void }) {
  const [form, setForm] = useState({ name: '', address: '', pincode: '', gstin: '', uses: 'both' });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post<{ notes: string[] }>(`/accounts/organisations/${id}/sites`, { name: form.name, address: form.address, uses: form.uses, ...(form.pincode ? { pincode: form.pincode } : {}), ...(form.gstin ? { gstin: form.gstin } : {}) }), (r) => onDone(r.notes ?? []));
  };
  return (
    <form onSubmit={submit}>
      <Field label="Site name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={120} placeholder="Main campus" /></Field>
      <Field label="Address"><textarea rows={2} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} required minLength={5} maxLength={500} /></Field>
      <div className="row">
        <Field label="Pincode"><input inputMode="numeric" value={form.pincode} onChange={(e) => setForm({ ...form, pincode: e.target.value })} pattern="[1-9][0-9]{5}" /></Field>
        <Field label="GSTIN" hint="For this site's state; checked by its check digit"><input value={form.gstin} onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase().trim() })} maxLength={15} /></Field>
        <Field label="Used for"><select value={form.uses} onChange={(e) => setForm({ ...form, uses: e.target.value })}><option value="both">Billing and delivery</option><option value="billing">Billing</option><option value="shipping">Delivery and service</option></select></Field>
      </div>
      <ErrorNote error={error} />
      <button disabled={busy}>Add site</button>
    </form>
  );
}

function MemberForm({ account, onDone }: { account: OrganisationDetail; onDone: () => void }) {
  const [personId, setPersonId] = useState<string | null>(null);
  const [role, setRole] = useState('buyer');
  const [siteIds, setSiteIds] = useState<string[]>([]);
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => { e.preventDefault(); void run(() => api.post(`/accounts/organisations/${account.id}/members`, { personId, role, siteIds }), onDone); };
  return (
    <form onSubmit={submit}>
      <p className="muted">Add the person under People and access first if they are not there yet.</p>
      <PersonPicker value={personId} onChange={setPersonId} />
      <Field label="Role"><select value={role} onChange={(e) => setRole(e.target.value)}>{MEMBER_ROLES.map((r) => <option key={r} value={r}>{label(r)}</option>)}</select></Field>
      {account.sites.length ? (
        <Field label="Sites" hint="None ticked: every site">
          <span className="checks inline">{account.sites.filter((s) => s.status === 'active').map((s) => (
            <label key={s.id}><input type="checkbox" checked={siteIds.includes(s.id)} onChange={() => setSiteIds(siteIds.includes(s.id) ? siteIds.filter((x) => x !== s.id) : [...siteIds, s.id])} /> {s.name}</label>
          ))}</span>
        </Field>
      ) : null}
      <ErrorNote error={error} />
      <button disabled={busy || !personId}>Add</button>
    </form>
  );
}

function AgreementForm({ id, onDone }: { id: string; onDone: () => void }) {
  const [form, setForm] = useState({ kind: 'agreement', reference: '', validFrom: '', validTo: '', documentUrl: '', note: '' });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post(`/accounts/organisations/${id}/agreements`, Object.fromEntries(Object.entries(form).filter(([, v]) => v !== ''))), onDone);
  };
  return (
    <form onSubmit={submit}>
      <Field label="Kind"><select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}><option value="agreement">Signed agreement</option><option value="rate_contract">Rate contract</option><option value="purchase_order">Purchase order</option></select></Field>
      <Field label="Reference"><input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} required maxLength={120} /></Field>
      <div className="row">
        <Field label="From"><input type="date" value={form.validFrom} onChange={(e) => setForm({ ...form, validFrom: e.target.value })} /></Field>
        <Field label="To"><input type="date" value={form.validTo} onChange={(e) => setForm({ ...form, validTo: e.target.value })} /></Field>
      </div>
      <Field label="Document link" hint="Optional https link"><input value={form.documentUrl} onChange={(e) => setForm({ ...form, documentUrl: e.target.value })} pattern="https://.+" /></Field>
      <Field label="Note"><input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} maxLength={1000} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Add agreement</button>
    </form>
  );
}

function TermsForm({ account, onDone }: { account: OrganisationDetail; onDone: () => void }) {
  const [method, setMethod] = useState(account.paymentTerms.method);
  const [creditDays, setCreditDays] = useState(String(account.paymentTerms.creditDays ?? 30));
  const [creditLimit, setCreditLimit] = useState<number | null>(account.paymentTerms.creditLimitPaise ?? null);
  const [approvalAbove, setApprovalAbove] = useState<number | null>(account.buyingRules.approvalAbovePaise ?? null);
  const [budget, setBudget] = useState<number | null>(account.buyingRules.monthlyBudgetPaisePerSite ?? null);
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const paymentTerms = method === 'credit' ? { method, creditDays: Number(creditDays), ...(creditLimit ? { creditLimitPaise: creditLimit } : {}) } : { method };
    const buyingRules = { ...(approvalAbove ? { approvalAbovePaise: approvalAbove } : {}), ...(budget ? { monthlyBudgetPaisePerSite: budget } : {}), ...(account.buyingRules.allowedCategoryIds ? { allowedCategoryIds: account.buyingRules.allowedCategoryIds } : {}) };
    void run(() => api.patch(`/accounts/organisations/${account.id}`, { version: account.version, paymentTerms, buyingRules }), onDone);
  };
  return (
    <form onSubmit={submit}>
      <Field label="Payment"><select value={method} onChange={(e) => setMethod(e.target.value)}><option value="prepaid">Prepaid</option><option value="pay_on_delivery">Pay on delivery</option><option value="credit">Credit (recorded only until Phase 5)</option></select></Field>
      {method === 'credit' ? (
        <div className="row">
          <Field label="Credit days" hint="Net 7 to Net 90"><input inputMode="numeric" value={creditDays} onChange={(e) => setCreditDays(e.target.value.replace(/\D/g, ''))} /></Field>
          <Field label="Credit limit (₹)"><MoneyInput value={creditLimit} onChange={setCreditLimit} /></Field>
        </div>
      ) : null}
      <div className="row">
        <Field label="Order approval above (₹)" hint="Orders above this need the account's approver"><MoneyInput value={approvalAbove} onChange={setApprovalAbove} /></Field>
        <Field label="Monthly budget per site (₹)"><MoneyInput value={budget} onChange={setBudget} /></Field>
      </div>
      <ErrorNote error={error} />
      <button disabled={busy}>Save</button>
    </form>
  );
}

function ActivateForm({ id, onDone }: { id: string; onDone: () => void }) {
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(() => api.post(`/accounts/organisations/${id}/activate`, { note }), onDone); }}>
      <p className="muted">A business needs a site with a GSTIN; an institution needs a GSTIN or an agreement on file. A second person checks the documents and approves.</p>
      <Field label="What was checked" hint="For example: GSTIN certificate seen and matched on the GST portal"><textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} required maxLength={1000} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Send for verification</button>
    </form>
  );
}
