/**
 * Places: the geography tree (country › state › city › area › centre), with add, edit, area pincodes and polygons,
 * centre service areas, and a "which area serves this pincode" check.
 *
 * Why it exists: geography is data, never code (AGENTS.md); an admin must create a state, city and areas without a
 *   developer (Phase 1 exit gate).
 * Purpose: browse children of one place at a time; show and edit the selected place (optimistic version check);
 *   add the next level down; link centres to the areas they serve; resolve a pincode or a map point.
 * Must never: guess the area for a location itself (the API resolves), or hide the API's validation messages.
 * Dependencies: ../../lib/*. Consumers: geography managers and readers.
 */
'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { api, holds, query, type Me, type Place } from '../../lib/api';
import { Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

const LEVELS = ['country', 'state', 'city', 'area', 'centre'];
const STATUSES = ['planned', 'pre_launch', 'pilot', 'live', 'paused', 'closed'];
const CENTRE_TYPES = ['warehouse', 'dark_store', 'partner_shop', 'service_hub', 'salon', 'training_centre', 'other'];
const childLevel = (level: string) => LEVELS[LEVELS.indexOf(level) + 1];

export default function PlacesPage() {
  return <Shell title="Places"><Places /></Shell>;
}

function Places() {
  const { me, reloadPlaces } = useConsole();
  const [selectedId, select] = useQueryParam('id');
  const selected = useLoad(() => (selectedId ? api.get<Place>(`/geography/nodes/${selectedId}`) : Promise.resolve(null)), [selectedId]);
  const place = selected.data;
  // Show the children of the selected place; with nothing selected, the top of my scope.
  const children = useLoad(
    () => api.get<{ data: Place[] }>(`/geography/nodes${query(place ? { parentId: place.id, limit: 500 } : { limit: 500 })}`).then((r) => r.data),
    [place?.id],
  );
  // Readers scoped to a state, city or area start at their own places: the list also returns the places above them
  // (for context), but those cannot be opened.
  const roots = readableRoots(me);
  const rows = (children.data ?? []).filter((p) =>
    place ? true : roots === 'all' ? !children.data?.some((other) => other.id === p.parentId) : roots.includes(p.id));
  const [adding, setAdding] = useState(false);
  const canManage = holds(me, 'geography:manage');
  const refresh = () => { selected.reload(); children.reload(); reloadPlaces(); };

  return (
    <>
      <Breadcrumbs place={place} onSelect={select} />
      <div className="split">
        <div className="card">
          <div className="toolbar">
            <h2 style={{ margin: 0, flex: 1 }}>{place ? `In ${place.name}` : 'Top level'}</h2>
            {canManage && place && childLevel(place.level) ? <button onClick={() => setAdding(true)}>Add {childLevel(place.level)}</button> : null}
          </div>
          <ErrorNote error={children.error} />
          {children.loading && !children.data ? <p className="muted">Loading…</p> : rows.length === 0 ? (
            <Empty>{place && childLevel(place.level) ? `No ${childLevel(place.level)} here yet.` : 'Nothing here.'}</Empty>
          ) : (
            <div className="table-wrap"><table>
              <thead><tr><th>Name</th><th>Code</th><th>Level</th><th>Status</th></tr></thead>
              <tbody>{rows.map((p) => (
                <tr key={p.id} className="clickable" onClick={() => select(p.id)}>
                  <td><a href={`?id=${p.id}`} onClick={(e) => { e.preventDefault(); select(p.id); }}>{p.name}</a></td>
                  <td className="mono">{p.code}</td><td>{p.level}</td><td><Badge value={p.status} /></td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
        <div>
          <ErrorNote error={selected.error} />
          {place ? <PlaceDetail key={`${place.id}:${place.version}`} place={place} canManage={canManage} onChanged={refresh} /> : <ResolveCheck />}
        </div>
      </div>
      {place && childLevel(place.level) ? (
        <Dialog title={`Add ${childLevel(place.level)} in ${place.name}`} open={adding} onClose={() => setAdding(false)}>
          <AddPlace parent={place} onDone={(created) => { setAdding(false); refresh(); select(created.id); }} />
        </Dialog>
      ) : null}
    </>
  );
}

/** 'all' for platform-wide readers, otherwise the places where my geography:read assignments start. */
function readableRoots(me: Me): 'all' | string[] {
  const scopes = me.assignments.filter((a) => a.permissions.includes('geography:read')).map((a) => a.scopeNodeId);
  return scopes.includes(null) ? 'all' : (scopes as string[]);
}

function Breadcrumbs({ place, onSelect }: { place: Place | null; onSelect: (id: string | null) => void }) {
  const { me, places } = useConsole();
  const byId = new Map(places.map((p) => [p.id, p]));
  const roots = readableRoots(me);
  // Places above my scope are shown for context but cannot be opened.
  const firstOpen = place ? (roots === 'all' ? 0 : place.path.findIndex((id) => roots.includes(id))) : 0;
  return (
    <div className="crumbs">
      <button className="link" onClick={() => onSelect(null)}>All places</button>
      {place?.path.map((id, index) => (
        <span key={id}>› {id === place.id ? <b>{place.name}</b> : index < firstOpen ? <span>{byId.get(id)?.name ?? '…'}</span> : <button className="link" onClick={() => onSelect(id)}>{byId.get(id)?.name ?? '…'}</button>}</span>
      ))}
    </div>
  );
}

function PlaceDetail({ place, canManage, onChanged }: { place: Place; canManage: boolean; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="card">
      <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>{place.name}</h2>{canManage ? <button className="secondary" onClick={() => setEditing(true)}>Edit</button> : null}</div>
      <dl className="facts">
        <dt>Level</dt><dd>{place.level}</dd>
        <dt>Code</dt><dd className="mono">{place.code}</dd>
        <dt>Status</dt><dd><Badge value={place.status} /></dd>
        {place.level === 'state' ? <><dt>GST state code</dt><dd>{place.gstStateCode ?? '—'}</dd></> : null}
        {place.level === 'centre' ? <><dt>Centre type</dt><dd>{place.centreType?.replace(/_/g, ' ')}</dd></> : null}
        <dt>Time zone</dt><dd>{place.timezone ?? 'From settings'}</dd>
        {place.level === 'area' ? <><dt>Pincodes</dt><dd>{place.pincodes?.length ? place.pincodes.join(', ') : '—'}</dd><dt>Map polygon</dt><dd>{place.polygon ? 'Set' : '—'}</dd></> : null}
        <dt>Version</dt><dd>{place.version}</dd>
      </dl>
      {place.level === 'centre' ? <CentreAreas centre={place} canManage={canManage} /> : null}
      <Dialog title={`Edit ${place.name}`} open={editing} onClose={() => setEditing(false)}>
        <EditPlace place={place} onDone={() => { setEditing(false); onChanged(); }} />
      </Dialog>
    </div>
  );
}

function parseList(text: string) {
  return text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
}
function parsePolygon(text: string): unknown {
  if (!text.trim()) return null;
  try { return JSON.parse(text); } catch { return '__invalid__'; }
}

function AddPlace({ parent, onDone }: { parent: Place; onDone: (created: Place) => void }) {
  const level = childLevel(parent.level)!;
  const [form, setForm] = useState({ name: '', code: '', status: 'planned', gstStateCode: '', pincodes: '', polygon: '', centreType: 'service_hub', timezone: '' });
  const { busy, error, run, setError } = useAction();
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const polygon = level === 'area' ? parsePolygon(form.polygon) : null;
    if (polygon === '__invalid__') { setError(new Error('The polygon is not valid JSON.')); return; }
    const body: Record<string, unknown> = { level, parentId: parent.id, name: form.name, code: form.code.toUpperCase(), status: form.status };
    if (level === 'state' && form.gstStateCode) body.gstStateCode = form.gstStateCode;
    if (level === 'area' && form.pincodes.trim()) body.pincodes = parseList(form.pincodes);
    if (level === 'area' && polygon) body.polygon = polygon;
    if (level === 'centre') body.centreType = form.centreType;
    if (form.timezone) body.timezone = form.timezone;
    void run(() => api.post<Place>('/geography/nodes', body), onDone);
  };
  return (
    <form onSubmit={submit}>
      <div className="row">
        <Field label="Name"><input value={form.name} onChange={set('name')} required maxLength={120} autoFocus /></Field>
        <Field label="Code" hint="Capital letters, digits and dashes, e.g. KA, BLR, HSR-LAYOUT"><input value={form.code} onChange={set('code')} required maxLength={40} /></Field>
      </div>
      <Field label="Status"><select value={form.status} onChange={set('status')}>{STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}</select></Field>
      {level === 'state' ? <Field label="GST state code" hint="2 digits, e.g. 29 for Karnataka"><input value={form.gstStateCode} onChange={set('gstStateCode')} maxLength={2} /></Field> : null}
      {level === 'area' ? <>
        <Field label="Pincodes" hint="6-digit pincodes separated by commas or spaces"><textarea value={form.pincodes} onChange={set('pincodes')} /></Field>
        <Field label="Map polygon (optional)" hint="GeoJSON Polygon or MultiPolygon, [longitude, latitude] points"><textarea className="code" value={form.polygon} onChange={set('polygon')} /></Field>
      </> : null}
      {level === 'centre' ? <Field label="Centre type"><select value={form.centreType} onChange={set('centreType')}>{CENTRE_TYPES.map((t) => <option key={t} value={t}>{t.replace(/_/g, ' ')}</option>)}</select></Field> : null}
      <Field label="Time zone (optional)" hint="Leave empty to use the settings default (Asia/Kolkata)"><input value={form.timezone} onChange={set('timezone')} placeholder="Asia/Kolkata" /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Add {level}</button>
    </form>
  );
}

function EditPlace({ place, onDone }: { place: Place; onDone: () => void }) {
  const [form, setForm] = useState({
    name: place.name, status: place.status, gstStateCode: place.gstStateCode ?? '', pincodes: (place.pincodes ?? []).join(', '),
    polygon: place.polygon ? JSON.stringify(place.polygon, null, 1) : '', centreType: place.centreType ?? 'other', timezone: place.timezone ?? '',
  });
  const { busy, error, run, setError } = useAction();
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = { version: place.version, name: form.name, status: form.status };
    if (place.level === 'state' && form.gstStateCode) body.gstStateCode = form.gstStateCode;
    if (place.level === 'area') {
      const polygon = parsePolygon(form.polygon);
      if (polygon === '__invalid__') { setError(new Error('The polygon is not valid JSON.')); return; }
      body.pincodes = parseList(form.pincodes);
      body.polygon = polygon;
    }
    if (place.level === 'centre') body.centreType = form.centreType;
    if (form.timezone) body.timezone = form.timezone;
    void run(() => api.patch(`/geography/nodes/${place.id}`, body), onDone);
  };
  return (
    <form onSubmit={submit}>
      <Field label="Name"><input value={form.name} onChange={set('name')} required maxLength={120} /></Field>
      <Field label="Status" hint="Closed areas stop serving their pincodes"><select value={form.status} onChange={set('status')}>{STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}</select></Field>
      {place.level === 'state' ? <Field label="GST state code"><input value={form.gstStateCode} onChange={set('gstStateCode')} maxLength={2} /></Field> : null}
      {place.level === 'area' ? <>
        <Field label="Pincodes"><textarea value={form.pincodes} onChange={set('pincodes')} /></Field>
        <Field label="Map polygon" hint="GeoJSON; empty removes it"><textarea className="code" value={form.polygon} onChange={set('polygon')} /></Field>
      </> : null}
      {place.level === 'centre' ? <Field label="Centre type"><select value={form.centreType} onChange={set('centreType')}>{CENTRE_TYPES.map((t) => <option key={t} value={t}>{t.replace(/_/g, ' ')}</option>)}</select></Field> : null}
      <Field label="Time zone"><input value={form.timezone} onChange={set('timezone')} placeholder="Asia/Kolkata" /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Save</button>
    </form>
  );
}

interface CentreArea { areaId: string; areaName: string; areaCode: string; maxDistanceM: number | null; maxMinutes: number | null }

function CentreAreas({ centre, canManage }: { centre: Place; canManage: boolean }) {
  const links = useLoad(() => api.get<{ data: CentreArea[] }>(`/geography/centres/${centre.id}/areas`).then((r) => r.data), [centre.id]);
  const { places } = useConsole();
  const [form, setForm] = useState({ areaId: '', maxDistanceM: '', maxMinutes: '' });
  const { busy, error, run } = useAction();
  const areas = places.filter((p) => p.level === 'area');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, number> = {};
    if (form.maxDistanceM) body.maxDistanceM = Number(form.maxDistanceM);
    if (form.maxMinutes) body.maxMinutes = Number(form.maxMinutes);
    void run(() => api.put(`/geography/centres/${centre.id}/areas/${form.areaId}`, body), () => { setForm({ areaId: '', maxDistanceM: '', maxMinutes: '' }); links.reload(); });
  };
  return (
    <>
      <h3>Areas this centre serves</h3>
      <ErrorNote error={links.error} />
      {links.data?.length ? (
        <ul>{links.data.map((l) => <li key={l.areaId}>{l.areaName} <span className="muted">{[l.maxDistanceM && `${l.maxDistanceM} m`, l.maxMinutes && `${l.maxMinutes} min`].filter(Boolean).join(' · ')}</span></li>)}</ul>
      ) : <Empty>None yet.</Empty>}
      {canManage ? (
        <form onSubmit={submit} className="row">
          <Field label="Area"><select value={form.areaId} onChange={(e) => setForm({ ...form, areaId: e.target.value })} required><option value="">Choose…</option>{areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
          <Field label="Max distance (m)"><input type="number" min={1} value={form.maxDistanceM} onChange={(e) => setForm({ ...form, maxDistanceM: e.target.value })} /></Field>
          <Field label="Max minutes"><input type="number" min={1} value={form.maxMinutes} onChange={(e) => setForm({ ...form, maxMinutes: e.target.value })} /></Field>
          <div className="field"><button disabled={busy}>Save link</button></div>
        </form>
      ) : null}
      <ErrorNote error={error} />
    </>
  );
}

function ResolveCheck() {
  const [input, setInput] = useState('');
  const [result, setResult] = useState<Place | null | undefined>(undefined);
  const { busy, error, run } = useAction();
  useEffect(() => setResult(undefined), [input]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    const point = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(text);
    const q = point ? query({ lat: point[1], lng: point[2] }) : query({ pincode: text });
    void run(() => api.get<{ area: Place | null } | Place | null>(`/geography/resolve${q}`), (r) => setResult(r && 'area' in r ? r.area : (r as Place | null)));
  };
  return (
    <div className="card">
      <h2>Which area serves a location?</h2>
      <form onSubmit={submit} className="row">
        <Field label="Pincode, or latitude, longitude"><input value={input} onChange={(e) => setInput(e.target.value)} placeholder="560102 or 12.91, 77.64" required /></Field>
        <div className="field"><button disabled={busy}>Check</button></div>
      </form>
      <ErrorNote error={error} />
      {result === null ? <p className="muted">No open area covers this location.</p> : null}
      {result ? <p>Served by <b>{result.name}</b> <span className="mono">{result.code}</span> <Badge value={result.status} /> <span className="muted">updated {when((result as Place & { updatedAt?: string }).updatedAt)}</span></p> : null}
    </div>
  );
}
