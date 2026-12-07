/**
 * Departments and roles: the "what" of access. Roles are data (department, level, permissions), not code.
 *
 * Why it exists: the admin shapes departments and roles without a developer; a role's permissions only change after a
 *   second person approves (maker-checker), because they change what many people can do.
 * Purpose: list, add, rename and retire departments; list roles by department; add a role; propose a new permission
 *   set for a role (goes to Approvals), using the API's permission catalogue.
 * Must never: change permissions directly, or offer write permissions on a viewer role (the API refuses both).
 * Dependencies: ../../lib/*. Consumers: role managers, readers.
 */
'use client';
import { useState, type FormEvent } from 'react';
import { api, holds, type Department, type PermissionDefinition, type Role } from '../../lib/api';
import { Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, ErrorNote, Field, useAction, useLoad, useQueryParam } from '../../lib/ui';

const LEVELS = ['L1', 'L2', 'L3', 'L4', 'viewer'];

export default function RolesPage() {
  return <Shell title="Departments and roles"><Roles /></Shell>;
}

function Roles() {
  const { me } = useConsole();
  const canManage = holds(me, 'identity:roles:manage');
  const departments = useLoad(() => api.get<{ data: Department[] }>('/identity/departments').then((r) => r.data), []);
  const roles = useLoad(() => api.get<{ data: Role[] }>('/identity/roles').then((r) => r.data), []);
  const catalogue = useLoad(() => api.get<{ data: PermissionDefinition[] }>('/identity/permissions').then((r) => r.data), []);
  const [selectedId, select] = useQueryParam('id');
  const [dialog, setDialog] = useState<'department' | 'role' | { edit: Department } | null>(null);
  const selected = roles.data?.find((r) => r.id === selectedId) ?? null;
  const action = useAction();
  const retire = (d: Department) => {
    if (!window.confirm(`Retire ${d.name}? Its roles stay, but no new roles can be added to it.`)) return;
    void action.run(() => api.patch(`/identity/departments/${d.id}`, { version: d.version, status: 'retired' }), departments.reload);
  };

  return (
    <>
      <div className="split">
        <div className="card">
          <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>Roles</h2>{canManage ? <button onClick={() => setDialog('role')}>Add role</button> : null}</div>
          <ErrorNote error={roles.error} />
          {roles.data ? (
            <div className="table-wrap"><table>
              <thead><tr><th>Role</th><th>Department</th><th>Level</th><th>Permissions</th></tr></thead>
              <tbody>{roles.data.map((r) => (
                <tr key={r.id} className={r.id === selectedId ? 'clickable selected' : 'clickable'} onClick={() => select(r.id)}>
                  <td>{r.name}<div className="muted mono">{r.code}</div></td><td>{r.departmentName}</td><td>{r.level}</td><td>{r.permissions.length}</td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : <p className="muted">Loading…</p>}
        </div>
        <div>
          {selected && catalogue.data ? <RolePermissions key={`${selected.id}:${selected.permissions.join()}`} role={selected} catalogue={catalogue.data} canManage={canManage} /> : null}
          <div className="card">
            <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>Departments</h2>{canManage ? <button className="secondary" onClick={() => setDialog('department')}>Add department</button> : null}</div>
            <ErrorNote error={departments.error ?? action.error} />
            {departments.data ? (
              <div className="table-wrap"><table>
                <tbody>{departments.data.map((d) => (
                  <tr key={d.id}>
                    <td>{d.name}<div className="muted mono">{d.code}</div></td><td><Badge value={d.status} /></td>
                    <td>{canManage ? <span className="actions"><button className="link" onClick={() => setDialog({ edit: d })}>Rename</button>{d.status === 'active' ? <button className="link" onClick={() => retire(d)}>Retire</button> : null}</span> : null}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            ) : null}
          </div>
        </div>
      </div>
      <Dialog title="Add department" open={dialog === 'department'} onClose={() => setDialog(null)}>
        <DepartmentForm onDone={() => { setDialog(null); departments.reload(); }} />
      </Dialog>
      <Dialog title="Rename department" open={typeof dialog === 'object' && dialog !== null} onClose={() => setDialog(null)}>
        {typeof dialog === 'object' && dialog ? <DepartmentForm department={dialog.edit} onDone={() => { setDialog(null); departments.reload(); }} /> : null}
      </Dialog>
      <Dialog title="Add role" open={dialog === 'role'} onClose={() => setDialog(null)}>
        {departments.data && catalogue.data ? <RoleForm departments={departments.data.filter((d) => d.status === 'active')} catalogue={catalogue.data} onDone={(role) => { setDialog(null); roles.reload(); select(role.id); }} /> : null}
      </Dialog>
    </>
  );
}

function DepartmentForm({ department, onDone }: { department?: Department; onDone: () => void }) {
  const [form, setForm] = useState({ code: department?.code ?? '', name: department?.name ?? '' });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => (department ? api.patch(`/identity/departments/${department.id}`, { version: department.version, name: form.name }) : api.post('/identity/departments', form)), onDone);
  };
  return (
    <form onSubmit={submit}>
      {department ? null : <Field label="Code" hint="Lower-case letters, digits and _, e.g. quality_control"><input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} required /></Field>}
      <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={120} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Save</button>
    </form>
  );
}

function PermissionChecks({ catalogue, level, value, onChange, disabled }: { catalogue: PermissionDefinition[]; level: string; value: string[]; onChange: (next: string[]) => void; disabled?: boolean }) {
  return (
    <div className="checks">
      {catalogue.map((p) => {
        const blocked = level === 'viewer' && !p.readOnly;
        return (
          <label key={p.key} title={blocked ? 'Viewer roles cannot hold write permissions' : undefined}>
            <input type="checkbox" disabled={disabled || blocked} checked={value.includes(p.key)}
              onChange={(e) => onChange(e.target.checked ? [...value, p.key].sort() : value.filter((k) => k !== p.key))} />
            <span><span className="mono">{p.key}</span><br /><span className="muted">{p.description}</span></span>
          </label>
        );
      })}
    </div>
  );
}

function RolePermissions({ role, catalogue, canManage }: { role: Role; catalogue: PermissionDefinition[]; canManage: boolean }) {
  const { reloadApprovals } = useConsole();
  const [value, setValue] = useState<string[]>(role.permissions);
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const changed = value.join() !== [...role.permissions].sort().join();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.put(`/identity/roles/${role.id}/permissions`, { permissions: value }), () => { reloadApprovals(); setNotice('Sent for approval. The new permissions apply once another person approves them.'); });
  };
  return (
    <form className="card" onSubmit={submit}>
      <h2>{role.name}</h2>
      <p className="muted">{role.departmentName} · level {role.level} · <span className="mono">{role.code}</span></p>
      <PermissionChecks catalogue={catalogue} level={role.level} value={value} onChange={setValue} disabled={!canManage} />
      {notice ? <p className="notice">{notice}</p> : null}
      <ErrorNote error={error} />
      {canManage ? <button disabled={busy || !changed} style={{ marginTop: 12 }}>Request change</button> : null}
    </form>
  );
}

function RoleForm({ departments, catalogue, onDone }: { departments: Department[]; catalogue: PermissionDefinition[]; onDone: (role: { id: string }) => void }) {
  const { reloadApprovals } = useConsole();
  const [form, setForm] = useState({ departmentCode: '', code: '', name: '', level: 'L2' });
  const [permissions, setPermissions] = useState<string[]>([]);
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post<{ id: string }>('/identity/roles', { ...form, permissions }), (role) => { reloadApprovals(); onDone(role); });
  };
  return (
    <form onSubmit={submit}>
      <div className="row">
        <Field label="Department"><select value={form.departmentCode} onChange={(e) => setForm({ ...form, departmentCode: e.target.value })} required><option value="">Choose…</option>{departments.map((d) => <option key={d.id} value={d.code}>{d.name}</option>)}</select></Field>
        <Field label="Level" hint="L1 highest … L4, or read-only viewer"><select value={form.level} onChange={(e) => { setForm({ ...form, level: e.target.value }); setPermissions([]); }}>{LEVELS.map((l) => <option key={l}>{l}</option>)}</select></Field>
      </div>
      <div className="row">
        <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={120} /></Field>
        <Field label="Code" hint="lower_case, e.g. area_supervisor"><input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} required /></Field>
      </div>
      <Field label="Permissions" hint="The role is created now; its permissions apply after a second person approves them">
        <PermissionChecks catalogue={catalogue} level={form.level} value={permissions} onChange={setPermissions} />
      </Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Add role</button>
    </form>
  );
}
