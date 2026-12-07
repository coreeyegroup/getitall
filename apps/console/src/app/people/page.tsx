/**
 * People and access: staff and other people, their role assignments by place, and the actions on them.
 *
 * Why it exists: an admin adds staff and gives each a role for a place without a developer (Phase 1 exit gate);
 *   every grant goes through a second person (maker-checker), revokes take effect at once.
 * Purpose: list and search people in scope; add a person; edit name and email; disable or enable (ends sessions);
 *   reset a lost authenticator; request a role for a place (goes to Approvals); revoke an assignment.
 * Must never: show a full phone number the API masked, or offer a grant the API would not check (the API decides).
 * Dependencies: ../../lib/*. Consumers: people managers, access managers, readers.
 */
'use client';
import { useState, type FormEvent } from 'react';
import { api, holds, query, type Person, type PersonAssignment, type Role } from '../../lib/api';
import { PlacePicker, Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

type PersonDetail = Person & { assignments: PersonAssignment[] };

export default function PeoplePage() {
  const [adding, setAdding] = useState(false);
  return (
    <Shell title="People and access" actions={<AddButton onClick={() => setAdding(true)} />}>
      <People adding={adding} setAdding={setAdding} />
    </Shell>
  );
}

function AddButton({ onClick }: { onClick: () => void }) {
  return <button onClick={onClick}>Add person</button>;
}

function People({ adding, setAdding }: { adding: boolean; setAdding: (open: boolean) => void }) {
  const [q, setQ] = useState('');
  const [selectedId, select] = useQueryParam('id');
  const list = useLoad(() => api.get<{ data: Person[] }>(`/identity/people${query({ q: q.trim() || undefined, limit: 200 })}`).then((r) => r.data), [q]);
  return (
    <>
      <div className="split">
        <div className="card">
          <div className="toolbar"><input type="search" placeholder="Search by name or number" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search people" /></div>
          <ErrorNote error={list.error} />
          {list.data && list.data.length === 0 ? <Empty>No people found.</Empty> : null}
          {list.data?.length ? (
            <div className="table-wrap"><table>
              <thead><tr><th>Name</th><th>Mobile</th><th>Status</th></tr></thead>
              <tbody>{list.data.map((p) => (
                <tr key={p.id} className={p.id === selectedId ? 'clickable selected' : 'clickable'} onClick={() => select(p.id)}>
                  <td>{p.name}</td><td className="mono">{p.phone}</td><td><Badge value={p.status} /></td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : null}
        </div>
        <div>{selectedId ? <PersonCard key={selectedId} id={selectedId} onChanged={list.reload} /> : <div className="card"><Empty>Choose a person to see their access.</Empty></div>}</div>
      </div>
      <Dialog title="Add person" open={adding} onClose={() => setAdding(false)}>
        <AddPerson onDone={(person) => { setAdding(false); list.reload(); select(person.id); }} />
      </Dialog>
    </>
  );
}

function AddPerson({ onDone }: { onDone: (person: Person) => void }) {
  const [form, setForm] = useState({ name: '', phone: '', email: '' });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post<Person>('/identity/people', { name: form.name, phone: form.phone, ...(form.email ? { email: form.email } : {}) }), onDone);
  };
  return (
    <form onSubmit={submit}>
      <Field label="Full name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={120} autoFocus /></Field>
      <Field label="Mobile number" hint="They log in with a code sent to this number"><input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} required inputMode="tel" /></Field>
      <Field label="Email (optional)"><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Add</button>
    </form>
  );
}

function PersonCard({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { me, reloadApprovals } = useConsole();
  const person = useLoad(() => api.get<PersonDetail>(`/identity/people/${id}`), [id]);
  const [dialog, setDialog] = useState<'edit' | 'grant' | 'login' | null>(null);
  const action = useAction();
  const [notice, setNotice] = useState<string | null>(null);
  const p = person.data;
  if (person.error) return <div className="card"><ErrorNote error={person.error} /></div>;
  if (!p) return <div className="card"><p className="muted">Loading…</p></div>;
  const canManage = holds(me, 'identity:people:manage');
  const canAssign = holds(me, 'identity:assignments:manage');
  const refresh = () => { person.reload(); onChanged(); };
  const setStatus = (status: 'active' | 'disabled') =>
    void action.run(() => api.patch(`/identity/people/${p.id}`, { version: p.version, status }), refresh);
  const resetMfa = () => {
    if (!window.confirm(`Remove ${p.name}'s authenticator? They set it up again at their next login.`)) return;
    void action.run(() => api.post<{ approvalRequired?: boolean; summary?: string }>(`/identity/people/${p.id}/mfa-reset`), (r) => {
      reloadApprovals();
      setNotice(r.approvalRequired
        ? `Sent for approval: ${r.summary}. Someone who holds a role needs a second person for this; another administrator approves it under Approvals.`
        : 'Authenticator removed. They will set up a new one at their next login.');
    });
  };
  const revoke = (a: PersonAssignment) => {
    if (!window.confirm(`Remove ${a.roleName} in ${a.scopeName ?? 'the whole platform'} from ${p.name} now?`)) return;
    void action.run(() => api.post(`/identity/assignments/${a.id}/revoke`), refresh);
  };
  return (
    <div className="card">
      <div className="toolbar">
        <h2 style={{ margin: 0, flex: 1 }}>{p.name}</h2>
        {canManage ? <button className="secondary" onClick={() => setDialog('edit')}>Edit</button> : null}
        {canAssign && p.status === 'active' ? <button onClick={() => setDialog('grant')}>Give a role</button> : null}
      </div>
      <dl className="facts">
        <dt>User ID</dt><dd className="mono">{p.loginId ?? '—'}</dd>
        <dt>Mobile</dt><dd className="mono">{p.phone}</dd>
        <dt>Email</dt><dd>{p.email ?? '—'}</dd>
        <dt>Status</dt><dd><Badge value={p.status} /></dd>
        <dt>Added</dt><dd>{when(p.createdAt)}</dd>
      </dl>
      {notice ? <p className="notice">{notice}</p> : null}
      <ErrorNote error={action.error} />
      <h3>Roles</h3>
      {p.assignments.length === 0 ? <Empty>No roles. Give one to let them use the console.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Role</th><th>Where</th><th>Until</th><th>Status</th><th /></tr></thead>
          <tbody>{p.assignments.map((a) => (
            <tr key={a.id}>
              <td>{a.roleName}<div className="muted">{a.departmentName} · {a.level}</div></td>
              <td>{a.scopeName ? `${a.scopeName} (${a.scopeLevel})` : 'Whole platform'}</td>
              <td>{a.validTo ? when(a.validTo) : '—'}</td>
              <td><Badge value={a.status} /></td>
              <td>{canAssign && a.status === 'active' ? <button className="danger" disabled={action.busy} onClick={() => revoke(a)}>Revoke</button> : null}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {canManage ? (
        <div className="actions" style={{ marginTop: 14 }}>
          {p.status === 'active'
            ? <button className="danger" disabled={action.busy} onClick={() => window.confirm(`Disable ${p.name}? Their sessions end now.`) && setStatus('disabled')}>Disable</button>
            : <button className="secondary" disabled={action.busy} onClick={() => setStatus('active')}>Enable</button>}
          {p.id !== me.person.id ? <button className="secondary" disabled={action.busy} onClick={() => setDialog('login')}>{p.loginId ? 'Reset password' : 'Set user ID'}</button> : null}
          <button className="secondary" disabled={action.busy} onClick={resetMfa}>Reset authenticator</button>
        </div>
      ) : null}
      <Dialog title={`Edit ${p.name}`} open={dialog === 'edit'} onClose={() => setDialog(null)}>
        <EditPerson person={p} onDone={() => { setDialog(null); refresh(); }} />
      </Dialog>
      <Dialog title={p.loginId ? `Reset ${p.name}'s password` : `Set ${p.name}'s user ID`} open={dialog === 'login'} onClose={() => setDialog(null)}>
        <SetLogin person={p} onDone={(message) => { setDialog(null); setNotice(message); refresh(); }} />
      </Dialog>
      <Dialog title={`Give ${p.name} a role`} open={dialog === 'grant'} onClose={() => setDialog(null)}>
        <GrantRole person={p} onDone={(message) => { setDialog(null); setNotice(message); refresh(); }} />
      </Dialog>
    </div>
  );
}

function SetLogin({ person, onDone }: { person: PersonDetail; onDone: (message: string) => void }) {
  const { reloadApprovals } = useConsole();
  const [form, setForm] = useState({ loginId: person.loginId ?? '', password: '' });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.put<{ loginId?: string; approvalRequired?: boolean; summary?: string }>(`/identity/people/${person.id}/login`, form), (r) => {
      reloadApprovals();
      onDone(r.approvalRequired
        ? `Sent for approval: ${r.summary}. Another administrator approves it under Approvals; then give ${person.name} the password privately.`
        : `User ID ${r.loginId} set. Give ${person.name} the first password privately; they choose their own at their first login.`);
    });
  };
  return (
    <form onSubmit={submit}>
      <Field label="User ID" hint="3 to 40 lower-case letters, digits, dots, dashes or underscores, starting with a letter"><input value={form.loginId} onChange={(e) => setForm({ ...form, loginId: e.target.value.toLowerCase() })} required autoCapitalize="none" spellCheck={false} /></Field>
      <Field label="First password" hint="At least 12 characters. They must change it at their first login and their sessions end. For someone who holds a role and has logged in before, a second administrator must approve."><input type="text" autoComplete="off" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Save</button>
    </form>
  );
}

function EditPerson({ person, onDone }: { person: PersonDetail; onDone: () => void }) {
  const masked = person.email === '***';
  const [form, setForm] = useState({ name: person.name, email: masked ? '' : person.email ?? '' });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = { version: person.version, name: form.name };
    if (!masked) body.email = form.email ? form.email : null;
    else if (form.email) body.email = form.email;
    void run(() => api.patch(`/identity/people/${person.id}`, body), onDone);
  };
  return (
    <form onSubmit={submit}>
      <Field label="Full name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={120} /></Field>
      <Field label="Email" hint={masked ? 'Hidden from you; type a new one to replace it' : 'Empty removes it'}><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Save</button>
    </form>
  );
}

function GrantRole({ person, onDone }: { person: PersonDetail; onDone: (message: string) => void }) {
  const { me, reloadApprovals } = useConsole();
  const roles = useLoad(() => (holds(me, 'identity:roles:read') ? api.get<{ data: Role[] }>('/identity/roles').then((r) => r.data.filter((x) => x.status === 'active')) : Promise.resolve([] as Role[])), [me]);
  const [form, setForm] = useState<{ roleCode: string; scopeNodeId: string | null; validTo: string }>({ roleCode: '', scopeNodeId: null, validTo: '' });
  const { busy, error, run } = useAction();
  const chosen = roles.data?.find((r) => r.code === form.roleCode);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body = { personId: person.id, roleCode: form.roleCode, scopeNodeId: form.scopeNodeId, ...(form.validTo ? { validTo: new Date(form.validTo).toISOString() } : {}) };
    void run(() => api.post<{ approvalRequired?: boolean; summary?: string }>('/identity/assignments', body), (r) => {
      reloadApprovals();
      onDone(r.approvalRequired ? `Sent for approval: ${r.summary}. Another person with access must approve it under Approvals.` : 'Role given.');
    });
  };
  return (
    <form onSubmit={submit}>
      <Field label="Role">
        {holds(me, 'identity:roles:read') ? (
          <select value={form.roleCode} onChange={(e) => setForm({ ...form, roleCode: e.target.value })} required disabled={!roles.data}>
            <option value="">{roles.data ? 'Choose a role…' : 'Loading roles…'}</option>
            {(roles.data ?? []).map((r) => <option key={r.id} value={r.code}>{r.departmentName} · {r.name} ({r.level})</option>)}
          </select>
        ) : <input value={form.roleCode} onChange={(e) => setForm({ ...form, roleCode: e.target.value })} placeholder="role code, e.g. city_manager" required />}
      </Field>
      {chosen ? <p className="muted">Permissions: {chosen.permissions.join(', ') || 'none yet'}</p> : null}
      <Field label="Where" hint="The role applies to this place and everything inside it"><PlacePicker value={form.scopeNodeId} onChange={(id) => setForm({ ...form, scopeNodeId: id })} /></Field>
      <Field label="Until (optional)" hint="Leave empty for no end date"><input type="date" value={form.validTo} onChange={(e) => setForm({ ...form, validTo: e.target.value })} /></Field>
      <p className="notice">A second person must approve this before it takes effect. You cannot give permissions you do not hold yourself.</p>
      <ErrorNote error={error} />
      <button disabled={busy}>Request</button>
    </form>
  );
}
