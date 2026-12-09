/**
 * My account: my user ID, changing my password, my authenticator, and my WhatsApp or Telegram support chats.
 *
 * Why it exists: people must be able to change their own password at any time (their other sessions end), and to
 *   choose a second factor for themselves when it is optional (0.22.0).
 * Purpose: show the user ID; change the password with the current one (/auth/password/change); set up an
 *   authenticator (/auth/mfa/enrol, /auth/mfa/verify) or remove it with a current code (/auth/mfa/remove); make a
 *   one-time code that proves a WhatsApp or Telegram chat is mine (/conversations/link-code, 0.29.0), list the chats
 *   connected to me and disconnect one (/conversations/my-chats).
 * Must never: show or keep a password after saving.
 * Dependencies: qrcode, ../../lib/*. Consumers: every signed-in person.
 */
'use client';
import QRCode from 'qrcode';
import { useEffect, useState, type FormEvent } from 'react';
import { api, type Me } from '../../lib/api';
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
      <Authenticator />
      <SupportChats />
    </div>
  );
}

/** Set up or remove my authenticator. Once set up it is asked at every login. */
function Authenticator() {
  const [mfa, setMfa] = useState<Me['mfa'] | null>(null);
  const [enrolment, setEnrolment] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const refresh = () => api.get<Me>('/auth/me').then((me) => setMfa(me.mfa));
  useEffect(() => { void refresh(); }, []);
  if (mfa === null) return null;
  const start = () => void run(async () => {
    const result = await api.post<{ secret: string; otpauthUri: string }>('/auth/mfa/enrol');
    setEnrolment({ secret: result.secret, qr: await QRCode.toDataURL(result.otpauthUri, { margin: 1, width: 400 }) });
  });
  const confirm = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post('/auth/mfa/verify', { code }), () => { setEnrolment(null); setCode(''); setNotice('Authenticator set up. It will be asked at every login.'); void refresh(); });
  };
  const remove = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post('/auth/mfa/remove', { code }), () => { setCode(''); setNotice('Authenticator removed. Your other sessions were logged out.'); void refresh(); });
  };
  return (
    <section style={{ marginTop: 18 }}>
      <h2>Authenticator app</h2>
      {notice ? <p className="notice">{notice}</p> : null}
      {mfa.enrolled ? (
        mfa.requiredByPolicy ? <p className="muted">Set up. Your role requires it, so it cannot be removed here.</p> : (
          <form onSubmit={remove}>
            <p className="muted">Set up and asked at every login. To remove it, enter a current code from the app.</p>
            <Field label="Code from the app"><input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" value={code} onChange={(e) => setCode(e.target.value)} required /></Field>
            <ErrorNote error={error} />
            <button className="danger" disabled={busy}>Remove authenticator</button>
          </form>
        )
      ) : enrolment ? (
        <form onSubmit={confirm}>
          <p>Scan this with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password), then enter the 6 digits it shows.</p>
          <img className="qr" src={enrolment.qr} alt="Authenticator QR code" />
          <p className="muted">Can’t scan? Enter this key in the app: <code data-testid="mfa-secret">{enrolment.secret}</code></p>
          <Field label="Code from the app"><input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" value={code} onChange={(e) => setCode(e.target.value)} required /></Field>
          <ErrorNote error={error} />
          <button disabled={busy}>Confirm</button>
        </form>
      ) : (
        <>
          <p className="muted">Optional. With an authenticator, a stolen password alone cannot open your account.</p>
          <ErrorNote error={error} />
          <button className="secondary" disabled={busy} onClick={start}>Set up an authenticator</button>
        </>
      )}
    </section>
  );
}

type Chat = { id: string; channel: 'whatsapp' | 'telegram'; displayName: string | null; trust: string; linkedAt: string | null; verifiedAt: string | null };
type LinkCode = { code: string; expiresInMinutes: number; telegramLink: string | null; whatsappText: string };

function SupportChats() {
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [code, setCode] = useState<LinkCode | null>(null);
  const { busy, error, run } = useAction();
  const load = () => { void api.get<{ data: Chat[] }>('/conversations/my-chats').then((r) => setChats(r.data), () => setChats([])); };
  useEffect(load, []);
  return (
    <>
      <h2 style={{ marginTop: 18 }}>WhatsApp and Telegram support</h2>
      <p className="muted">Connect a chat to see full order details there. Make a code here and send it to our support chat within its time limit. It works once.</p>
      <ErrorNote error={error} />
      {code ? (
        <div className="notice">
          <p>Your code is <b className="mono">{code.code}</b>. It expires in {code.expiresInMinutes} minutes.</p>
          <p>On WhatsApp, send <b className="mono">{code.whatsappText}</b> to our support number.</p>
          {code.telegramLink ? <p>On Telegram, <a href={code.telegramLink} target="_blank" rel="noreferrer">open our bot</a> and press Start.</p> : null}
        </div>
      ) : null}
      <button className="secondary" disabled={busy} onClick={() => void run(() => api.post<LinkCode>('/conversations/link-code', {}), setCode)}>Make a connection code</button>
      {chats?.length ? (
        <ul>{chats.map((c) => (
          <li key={c.id}>{c.channel === 'whatsapp' ? 'WhatsApp' : 'Telegram'} · {c.displayName ?? 'chat'} · {c.trust === 'verified' ? 'connected with a code' : 'matched by phone number'}{' '}
            <button className="secondary" disabled={busy} onClick={() => void run(() => api.post(`/conversations/my-chats/${c.id}/unlink`, {}), load)}>Disconnect</button></li>
        ))}</ul>
      ) : null}
    </>
  );
}
