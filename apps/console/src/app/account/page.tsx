/**
 * My account: my user ID and changing my password.
 *
 * Why it exists: people must be able to change their own password at any time; doing so ends their other sessions.
 * Purpose: show the user ID; change the password with the current one (/auth/password/change).
 * Must never: show or keep a password after saving.
 * Dependencies: ../../lib/*. Consumers: every signed-in person.
 */
'use client';
import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { Shell, useConsole } from '../../lib/shell';
import { ErrorNote, Field, useAction } from '../../lib/ui';

export default function AccountPage() {
  return <Shell title="My account"><Account /></Shell>;
}

function Account() {
  const { me } = useConsole();
  const [form, setForm] = useState({ current: '', password: '', again: '' });
  const [done, setDone] = useState(false);
  const { busy, error, run, setError } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (form.password !== form.again) { setError(new Error('The new passwords differ.')); return; }
    void run(() => api.post('/auth/password/change', { currentPassword: form.current, newPassword: form.password }), () => { setForm({ current: '', password: '', again: '' }); setDone(true); });
  };
  return (
    <div className="card" style={{ maxWidth: 520 }}>
      <dl className="facts"><dt>Name</dt><dd>{me.person.name}</dd><dt>User ID</dt><dd className="mono">{me.loginId ?? 'none yet'}</dd></dl>
      <h2 style={{ marginTop: 18 }}>Change password</h2>
      {me.loginId ? (
        <form onSubmit={submit}>
          <Field label="Current password"><input type="password" autoComplete="current-password" value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} required /></Field>
          <Field label="New password" hint="At least 12 characters"><input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></Field>
          <Field label="Repeat the new password"><input type="password" autoComplete="new-password" value={form.again} onChange={(e) => setForm({ ...form, again: e.target.value })} required /></Field>
          {done ? <p className="notice">Password changed. Your other sessions were logged out.</p> : null}
          <ErrorNote error={error} />
          <button disabled={busy}>Change password</button>
        </form>
      ) : <p className="muted">You have no user ID yet. Ask an administrator to set one.</p>}
    </div>
  );
}
