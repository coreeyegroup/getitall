/**
 * Buyer groups: named sets of accounts and people (for example "Hospitals Bengaluru" or "Gold retail members")
 * that price lists can target.
 *
 * Why it exists: one price list can serve many similar buyers without copying it per account (Phase 2 specification).
 * Purpose: list, add, rename and retire groups; add and remove accounts and people.
 * Must never: decide permissions (the API does).
 * Dependencies: ../../lib/*. Consumers: pricing managers, institutional sales, readers.
 */
'use client';
import { useState, type FormEvent } from 'react';
import { api, holds } from '../../lib/api';
import { AccountPicker, PersonPicker, type BuyerGroup } from '../../lib/pricing';
import { Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

interface GroupDetail extends BuyerGroup { members: Array<{ subjectType: 'person' | 'organisation'; subjectId: string; name: string; addedAt: string }> }

export default function GroupsPage() {
  return <Shell title="Buyer groups"><Groups /></Shell>;
}

function Groups() {
  const { me } = useConsole();
  const canManage = holds(me, 'accounts:manage');
  const [selectedId, select] = useQueryParam('id');
  const [creating, setCreating] = useState(false);
  const groups = useLoad(() => api.get<{ data: BuyerGroup[] }>('/accounts/groups').then((r) => r.data), []);
  return (
    <>
      <div className="split">
        <div className="card">
          <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>Groups</h2>{canManage ? <button onClick={() => setCreating(true)}>New group</button> : null}</div>
          <ErrorNote error={groups.error} />
          {groups.data ? (groups.data.length === 0 ? <Empty>No buyer groups yet.</Empty> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Group</th><th>Members</th><th>Status</th></tr></thead>
              <tbody>{groups.data.map((g) => (
                <tr key={g.id} className={g.id === selectedId ? 'clickable selected' : 'clickable'} onClick={() => select(g.id)}>
                  <td><b>{g.name}</b><div className="muted mono">{g.code}</div></td><td>{g.memberCount ?? 0}</td><td><Badge value={g.status} /></td>
                </tr>
              ))}</tbody>
            </table></div>
          )) : <p className="muted">Loading…</p>}
        </div>
        <div>{selectedId ? <Detail key={selectedId} id={selectedId} canManage={canManage} onChanged={groups.reload} /> : <div className="card"><Empty>Choose a group.</Empty></div>}</div>
      </div>
      <Dialog title="New buyer group" open={creating} onClose={() => setCreating(false)}>
        {creating ? <GroupForm onDone={(g) => { setCreating(false); groups.reload(); select(g.id); }} /> : null}
      </Dialog>
    </>
  );
}

function GroupForm({ onDone }: { onDone: (g: BuyerGroup) => void }) {
  const [form, setForm] = useState({ name: '', code: '', description: '' });
  const { busy, error, run } = useAction();
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  const submit = (e: FormEvent) => { e.preventDefault(); void run(() => api.post<BuyerGroup>('/accounts/groups', form), onDone); };
  return (
    <form onSubmit={submit}>
      <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value, code: form.code && form.code !== slug(form.name) ? form.code : slug(e.target.value) })} required maxLength={120} /></Field>
      <Field label="Code"><input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toLowerCase() })} required pattern="[a-z0-9][a-z0-9\-]{1,59}" /></Field>
      <Field label="Description"><input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={1000} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Create group</button>
    </form>
  );
}

function Detail({ id, canManage, onChanged }: { id: string; canManage: boolean; onChanged: () => void }) {
  const group = useLoad(() => api.get<GroupDetail>(`/accounts/groups/${id}`), [id]);
  const [adding, setAdding] = useState<null | 'organisation' | 'person'>(null);
  const [subjectId, setSubjectId] = useState<string | null>(null);
  const action = useAction();
  const g = group.data;
  if (group.error) return <div className="card"><ErrorNote error={group.error} /></div>;
  if (!g) return <div className="card"><p className="muted">Loading…</p></div>;
  const refresh = () => { group.reload(); onChanged(); };
  const setMember = (subjectType: 'person' | 'organisation', sid: string, present: boolean) => action.run(() => api.post(`/accounts/groups/${g.id}/members`, { subjectType, subjectId: sid, present }), () => { setAdding(null); setSubjectId(null); refresh(); });
  const retire = () => { if (window.confirm(`Retire ${g.name}? Price lists for it stop matching anyone.`)) void action.run(() => api.patch(`/accounts/groups/${g.id}`, { version: g.version, status: 'retired' }), refresh); };
  const editable = canManage && g.status === 'active';
  return (
    <div className="card">
      <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>{g.name}</h2><Badge value={g.status} /></div>
      {g.description ? <p>{g.description}</p> : null}
      <ErrorNote error={action.error} />
      {editable ? (
        <div className="actions" style={{ marginBottom: 12 }}>
          <button className="secondary" onClick={() => setAdding('organisation')}>Add account</button>
          <button className="secondary" onClick={() => setAdding('person')}>Add person</button>
          <button className="danger" onClick={retire}>Retire</button>
        </div>
      ) : null}
      {g.members.length === 0 ? <Empty>No members.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Member</th><th>Kind</th><th>Added</th><th /></tr></thead>
          <tbody>{g.members.map((m) => (
            <tr key={`${m.subjectType}:${m.subjectId}`}><td>{m.name}</td><td>{m.subjectType === 'organisation' ? 'account' : 'person'}</td><td>{when(m.addedAt)}</td>
              <td>{editable ? <button className="link" onClick={() => void setMember(m.subjectType, m.subjectId, false)}>Remove</button> : null}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      <Dialog title={adding === 'organisation' ? 'Add an account' : 'Add a person'} open={!!adding} onClose={() => setAdding(null)}>
        {adding ? (
          <form onSubmit={(e) => { e.preventDefault(); if (subjectId) void setMember(adding, subjectId, true); }}>
            {adding === 'organisation' ? <AccountPicker value={subjectId} onChange={setSubjectId} /> : <PersonPicker value={subjectId} onChange={setSubjectId} />}
            <ErrorNote error={action.error} />
            <button disabled={action.busy || !subjectId}>Add</button>
          </form>
        ) : null}
      </Dialog>
    </div>
  );
}
