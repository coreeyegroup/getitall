/**
 * Support channels: connect WhatsApp and Telegram from the console, without editing server files.
 *
 * Why it exists: the owner must be able to add, change, switch on or off and delete the messenger connections from
 *   the console (owner feedback, 9 Dec 2026); platform.env remains an optional fallback.
 * Purpose: per messenger, show whether it is connected (here or in the server file) and on; a form for its keys
 *   (secrets shown only as their last four characters; an empty secret field keeps the saved one); Test connection;
 *   Connect webhook (this console's own https address); Switch on or off; Delete; the webhook address and the
 *   WhatsApp verify token to paste into Meta by hand when preferred.
 * Must never: show or keep a saved secret in the page, or send a webhook address other than this console's own.
 * Dependencies: ../../../lib/*. Consumers: platform administrators (support:channels:manage).
 */
'use client';
import { Fragment, useState, type FormEvent } from 'react';
import { api } from '../../../lib/api';
import { Shell } from '../../../lib/shell';
import { ErrorNote, Field, useAction, useLoad, when } from '../../../lib/ui';

type Connection = {
  channel: 'whatsapp' | 'telegram'; source: 'console' | 'server' | 'none'; enabled: boolean;
  settings: Record<string, string>; secretHints: Record<string, string>; verifyToken: string | null;
  webhookPath: string; webhookUrl: string | null; webhookConnectedAt: string | null;
  checkedAt: string | null; checkOk: boolean | null; checkMessage: string | null;
  updatedByName: string | null; updatedAt: string | null; version: number; serverFileHasKeys: boolean;
};
type View = { whatsapp: Connection; telegram: Connection; secretKeyReady: boolean };

const NAME = { whatsapp: 'WhatsApp', telegram: 'Telegram' } as const;
const FIELDS: Record<Connection['channel'], Array<{ name: string; label: string; secret?: boolean; required?: boolean; hint: string }>> = {
  telegram: [
    { name: 'botToken', label: 'Bot token', secret: true, required: true, hint: 'In Telegram, message @BotFather, send /newbot, and paste the token it gives you.' },
  ],
  whatsapp: [
    { name: 'accessToken', label: 'Access token', secret: true, required: true, hint: 'Meta Business settings → System users → Generate token (whatsapp_business_messaging, whatsapp_business_management, never expires).' },
    { name: 'appSecret', label: 'App secret', secret: true, required: true, hint: 'developers.facebook.com → your app → App settings → Basic → App secret.' },
    { name: 'phoneNumberId', label: 'Phone number ID', required: true, hint: 'WhatsApp → API Setup → Phone number ID (a long number, not the phone number).' },
    { name: 'appId', label: 'App ID', hint: 'Optional. App settings → Basic → App ID. Lets the console connect the webhook for you.' },
    { name: 'wabaId', label: 'WhatsApp Business Account ID', hint: 'Optional. WhatsApp → API Setup. Lets the console subscribe your number to the app.' },
  ],
};

export default function SupportChannelsPage() {
  return <Shell title="Support channels"><Channels /></Shell>;
}

function Channels() {
  const view = useLoad(() => api.get<View>('/support-channels'), []);
  if (view.error) return <ErrorNote error={view.error} />;
  if (!view.data) return <p className="muted">Loading…</p>;
  return (
    <>
      <p className="muted">Connect a messenger, press <b>Test connection</b>, then <b>Connect webhook</b>, then <b>Switch on</b>. Keys are stored encrypted and never shown again.</p>
      {!view.data.secretKeyReady ? <p className="error">This server has no GETITALL_SECRET_KEY, so keys cannot be saved here. Run the platform update, which creates it.</p> : null}
      <div className="split">
        <ChannelCard key={`wa-${view.data.whatsapp.version}`} c={view.data.whatsapp} onChange={view.reload} />
        <ChannelCard key={`tg-${view.data.telegram.version}`} c={view.data.telegram} onChange={view.reload} />
      </div>
    </>
  );
}

function ChannelCard({ c, onChange }: { c: Connection; onChange: () => void }) {
  const [form, setForm] = useState<Record<string, string>>(() => Object.fromEntries(FIELDS[c.channel].filter((f) => !f.secret).map((f) => [f.name, c.settings[f.name] ?? ''])));
  const [editing, setEditing] = useState(c.source === 'none');
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const { busy, error, run } = useAction();
  const name = NAME[c.channel];
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const done = () => { setResult(null); onChange(); };

  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.put(`/support-channels/${c.channel}`, { ...form, version: c.version }), () => { setEditing(false); done(); });
  };
  const test = () => void run(() => api.post<{ ok: boolean; message: string }>(`/support-channels/${c.channel}/test`), (r) => { setResult(r); onChange(); });
  const connect = () => void run(() => api.post<{ steps: string[] }>(`/support-channels/${c.channel}/connect-webhook`, { baseUrl: origin }), (r) => { setResult({ ok: true, message: r.steps.join(' ') }); onChange(); });
  const toggle = () => void run(() => api.post(`/support-channels/${c.channel}/switch`, { enabled: !c.enabled, version: c.version }), done);
  const remove = () => {
    if (!window.confirm(`Delete the ${name} connection and its keys? Customers stop getting answers on ${name}.`)) return;
    void run(() => api.delete(`/support-channels/${c.channel}`), done);
  };

  const state = c.source === 'none' ? 'Not connected' : c.source === 'server' ? 'Connected (keys in the server file)' : 'Connected';
  return (
    <div className="card">
      <div className="toolbar">
        <h2 style={{ margin: 0, flex: 1 }}>{name}</h2>
        <span className={`badge ${c.enabled ? 'badge-ok' : 'badge-disabled'}`}>{c.enabled ? 'On' : 'Off'}</span>
      </div>
      <dl className="facts">
        <dt>Status</dt><dd>{state}</dd>
        {c.settings.botUsername ? <><dt>Bot</dt><dd>@{c.settings.botUsername}</dd></> : null}
        {c.settings.phoneNumberId ? <><dt>Phone number ID</dt><dd className="mono">{c.settings.phoneNumberId}</dd></> : null}
        {Object.entries(c.secretHints).filter(([k]) => k !== 'verifyToken' && k !== 'webhookSecret').map(([k, v]) => <Fragment key={k}><dt>{FIELDS[c.channel].find((f) => f.name === k)?.label ?? k}</dt><dd className="mono">{v}</dd></Fragment>)}
        {c.source !== 'none' ? <><dt>Webhook address</dt><dd className="mono">{c.webhookUrl ?? `${origin}${c.webhookPath}`}{c.webhookConnectedAt ? ` · connected ${when(c.webhookConnectedAt)}` : ' · not connected yet'}</dd></> : null}
        {c.verifyToken ? <><dt>Verify token</dt><dd className="mono">{c.verifyToken}</dd></> : null}
        {c.checkedAt ? <><dt>Last test</dt><dd style={{ color: c.checkOk ? undefined : 'var(--bad)' }}>{c.checkMessage} · {when(c.checkedAt)}</dd></> : null}
        {c.updatedByName ? <><dt>Changed by</dt><dd>{c.updatedByName} · {when(c.updatedAt)}</dd></> : null}
      </dl>
      {result ? <p className={result.ok ? 'notice' : 'error'}>{result.message}</p> : null}
      <ErrorNote error={error} />
      {editing ? (
        <form onSubmit={save}>
          {FIELDS[c.channel].map((f) => (
            <Field key={f.name} label={f.label} hint={f.hint}>
              <input
                type={f.secret ? 'password' : 'text'} autoComplete="off" spellCheck={false}
                placeholder={f.secret && c.secretHints[f.name] ? `Saved (${c.secretHints[f.name]}). Leave empty to keep it.` : undefined}
                required={!!f.required && !(f.secret && c.secretHints[f.name]) && !(c.source === 'server' && !f.secret && c.settings[f.name])}
                value={form[f.name] ?? ''} onChange={(e) => setForm({ ...form, [f.name]: e.target.value })}
              />
            </Field>
          ))}
          <div className="actions">
            <button disabled={busy}>{c.source === 'console' ? 'Save changes' : `Connect ${name}`}</button>
            {c.source !== 'none' ? <button type="button" className="secondary" disabled={busy} onClick={() => setEditing(false)}>Cancel</button> : null}
          </div>
          {c.source === 'server' ? <p className="muted">Saving here replaces the keys from the server file for {name}.</p> : null}
        </form>
      ) : (
        <div className="actions">
          <button onClick={toggle} disabled={busy} className={c.enabled ? 'danger' : ''}>{c.enabled ? 'Switch off' : 'Switch on'}</button>
          <button className="secondary" disabled={busy} onClick={test}>Test connection</button>
          <button className="secondary" disabled={busy} onClick={connect}>Connect webhook</button>
          <button className="secondary" disabled={busy} onClick={() => setEditing(true)}>Edit</button>
          {c.source === 'console' ? <button className="danger" disabled={busy} onClick={remove}>Delete</button> : null}
        </div>
      )}
    </div>
  );
}
