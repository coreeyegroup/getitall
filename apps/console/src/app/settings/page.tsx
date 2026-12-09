/**
 * Settings: every changeable business rule and feature switch, at the whole platform or at one place.
 *
 * Why it exists: "the admin can change anything, any time" (blueprint, configuration engine): values inherit from the
 *   platform down to state, city, area and centre; changes can be scheduled; risky ones need a second person.
 * Purpose: pick a scope; show each setting's effective value, where it comes from and scheduled changes; change,
 *   schedule or reset it with a note; show its history at that scope.
 * Must never: validate values on its own terms (the API's registry decides), or change a value without a record.
 * Dependencies: ../../lib/*. Consumers: setting owners and readers.
 */
'use client';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, holds, query, type Setting } from '../../lib/api';
import { PlacePicker, Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

interface HistoryRow { id: string; kind: string; value: unknown; validFrom: string; note: string | null; createdAt: string; changedBy: string | null; approvedBy: string | null }

const show = (s: Pick<Setting, 'type' | 'unit'>, value: unknown) =>
  s.type === 'boolean' ? (value ? 'On' : 'Off') : `${String(value)}${s.unit ? ` ${s.unit}` : ''}`;

export default function SettingsPage() {
  return <Shell title="Settings"><Settings /></Shell>;
}

function Settings() {
  const { me, places } = useConsole();
  const [scope, setScope] = useState<string | null>(null);
  const [focusKey] = useQueryParam('key');
  const [filter, setFilter] = useState('');
  useEffect(() => { if (focusKey) setFilter(focusKey); }, [focusKey]);
  const settings = useLoad(() => api.get<{ data: Setting[] }>(`/settings/effective${query({ nodeId: scope })}`).then((r) => r.data), [scope]);
  const [changing, setChanging] = useState<Setting | null>(null);
  const [history, setHistory] = useState<Setting | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const level = scope ? places.find((p) => p.id === scope)?.level ?? 'area' : 'platform';
  const canChange = holds(me, 'settings:change');
  const groups = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const rows = (settings.data ?? []).filter((s) => !needle || s.key.includes(needle) || s.label.toLowerCase().includes(needle) || s.group.toLowerCase().includes(needle));
    const out = new Map<string, Setting[]>();
    for (const s of rows) out.set(s.group, [...(out.get(s.group) ?? []), s]);
    return [...out.entries()];
  }, [settings.data, filter]);

  return (
    <>
      <div className="card">
        <div className="row">
          <Field label="Show values at" hint="Values set higher up apply below unless a place sets its own"><PlacePicker value={scope} onChange={setScope} levels={['country', 'state', 'city', 'area', 'centre']} /></Field>
          <Field label="Find a setting"><input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="name, key or group" /></Field>
        </div>
        {groups.length > 1 ? (
          <div className="chips" aria-label="Setting groups">
            {groups.map(([group, rows]) => <a key={group} className="chip" href={`#group-${slug(group)}`}>{group} · {rows.length}</a>)}
          </div>
        ) : null}
      </div>
      {notice ? <p className="notice">{notice}</p> : null}
      <ErrorNote error={settings.error} />
      {settings.loading && !settings.data ? <p className="muted">Loading…</p> : null}
      {settings.data && groups.length === 0 ? <Empty>No setting matches.</Empty> : null}
      {groups.map(([group, rows]) => (
        <div className="card" key={group} id={`group-${slug(group)}`} style={{ scrollMarginTop: 72 }}>
          <h2>{group}</h2>
          <div className="table-wrap"><table>
            <thead><tr><th>Setting</th><th>Value</th><th>From</th><th /></tr></thead>
            <tbody>{rows.map((s) => {
              const allowedHere = s.scopes.includes(level);
              return (
                <tr key={s.key}>
                  <td><b>{s.label}</b>{s.risky ? <> <Badge value="needs approval" /></> : null}<div className="muted">{s.description}</div><div className="muted mono">{s.key}</div></td>
                  <td><b>{show(s, s.value)}</b>{s.scheduled.length ? <div className="muted">{s.scheduled.map((x, i) => <div key={i}>{x.kind === 'reset' ? 'Reset' : show(s, x.value)} from {when(x.validFrom)}</div>)}</div> : null}</td>
                  <td><Badge value={s.source} /></td>
                  <td><span className="actions">
                    {canChange && allowedHere ? <button className="secondary" onClick={() => { setNotice(null); setChanging(s); }}>Change</button> : null}
                    <button className="link" onClick={() => setHistory(s)}>History</button>
                  </span>{!allowedHere ? <div className="muted">Set at: {s.scopes.join(', ')}</div> : null}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        </div>
      ))}
      <Dialog title={changing ? `Change: ${changing.label}` : ''} open={!!changing} onClose={() => setChanging(null)}>
        {changing ? <ChangeForm setting={changing} scope={scope} onDone={(message) => { setChanging(null); setNotice(message); settings.reload(); }} /> : null}
      </Dialog>
      <Dialog title={history ? `History: ${history.label}` : ''} open={!!history} onClose={() => setHistory(null)}>
        {history ? <History setting={history} scope={scope} /> : null}
      </Dialog>
    </>
  );
}

function ChangeForm({ setting, scope, onDone }: { setting: Setting; scope: string | null; onDone: (message: string) => void }) {
  const { reloadApprovals, placeName } = useConsole();
  const [raw, setRaw] = useState(String(setting.value));
  const [reset, setReset] = useState(false);
  const [validFrom, setValidFrom] = useState('');
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  const value = () => (setting.type === 'boolean' ? raw === 'true' : setting.type === 'integer' ? Number(raw) : raw);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = { key: setting.key, scopeNodeId: scope, ...(reset ? { reset: true } : { value: value() }) };
    if (validFrom) body.validFrom = new Date(validFrom).toISOString();
    if (note.trim()) body.note = note.trim();
    void run(() => api.post<{ approvalRequired?: boolean; applied?: boolean }>('/settings/changes', body), (r) => {
      reloadApprovals();
      onDone(r.approvalRequired ? `${setting.label}: sent for approval. It changes once another person approves it.` : `${setting.label}: ${validFrom ? 'scheduled' : 'changed'}.`);
    });
  };
  return (
    <form onSubmit={submit}>
      <p className="muted">At: <b>{placeName(scope)}</b>. Now: <b>{show(setting, setting.value)}</b> ({setting.source}). Default: {show(setting, setting.default)}.</p>
      {scope !== null || setting.source !== 'default' ? (
        <label className="checks" style={{ marginBottom: 12 }}><span><input type="checkbox" checked={reset} onChange={(e) => setReset(e.target.checked)} /> Remove the value set here, so the value from above (or the default) applies</span></label>
      ) : null}
      {!reset ? (
        <Field label="New value" hint={setting.type === 'integer' ? `${setting.min} to ${setting.max}${setting.unit ? ` ${setting.unit}` : ''}` : undefined}>
          {setting.type === 'boolean' ? <select value={raw} onChange={(e) => setRaw(e.target.value)}><option value="true">On</option><option value="false">Off</option></select>
            : setting.type === 'enum' ? <select value={raw} onChange={(e) => setRaw(e.target.value)}>{setting.options?.map((o) => <option key={o} value={o}>{o.replace(/_/g, ' ')}</option>)}</select>
            : setting.type === 'integer' ? <input type="number" min={setting.min} max={setting.max} step={1} value={raw} onChange={(e) => setRaw(e.target.value)} required />
            : <input value={raw} onChange={(e) => setRaw(e.target.value)} maxLength={setting.maxLength} pattern={setting.pattern} required />}
        </Field>
      ) : null}
      <Field label="Starts (optional)" hint="Leave empty to apply now; pick a time to schedule it"><input type="datetime-local" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} /></Field>
      <Field label="Why (kept in the history)"><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
      {setting.risky ? <p className="notice">This setting needs a second person’s approval before it changes.</p> : null}
      <ErrorNote error={error} />
      <button disabled={busy}>{setting.risky ? 'Request change' : 'Save'}</button>
    </form>
  );
}

function History({ setting, scope }: { setting: Setting; scope: string | null }) {
  const rows = useLoad(() => api.get<{ data: HistoryRow[] }>(`/settings/history/${encodeURIComponent(setting.key)}${query({ scopeNodeId: scope })}`).then((r) => r.data), [setting.key, scope]);
  return (
    <div>
      <ErrorNote error={rows.error} />
      {rows.data?.length === 0 ? <Empty>Never changed at this scope; it uses the value from above or the default.</Empty> : null}
      {rows.data?.length ? (
        <div className="table-wrap"><table>
          <thead><tr><th>From</th><th>Value</th><th>By</th><th>Note</th></tr></thead>
          <tbody>{rows.data.map((r) => (
            <tr key={r.id}><td>{when(r.validFrom)}</td><td>{r.kind === 'reset' ? 'Reset' : show(setting, r.value)}</td>
              <td>{r.changedBy ?? 'System'}{r.approvedBy ? <div className="muted">approved by {r.approvedBy}</div> : null}</td><td className="muted">{r.note ?? ''}</td></tr>
          ))}</tbody>
        </table></div>
      ) : null}
    </div>
  );
}

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-');
