/**
 * One product or service: the working copy (draft) editor, its review state, the live version and where it is offered.
 *
 * Why it exists: a listing is edited as a draft while the live version keeps selling; a draft goes live only after the
 *   publish check passes and, where the setting asks, a second person approves (Phase 2 specification, DEC-33).
 * Purpose: edit basics, attributes, legal label facts, variants with their packs (products) or options (services),
 *   service details and add-ons; save, check, submit, withdraw or discard the draft; pause, resume or retire the
 *   listing; explain whether it can be offered at a place.
 * Must never: turn money or rates into floating-point values; decide permissions (the API does).
 * Dependencies: ../../lib/*. Consumers: catalogue managers, reviewers and readers.
 */
'use client';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { api, holds, query } from '../../lib/api';
import {
  BUYER_TYPES, emptyDraft, labelled, percent, PRICING_METHODS, rupees, toBasisPoints, toPaise, UNITS,
  type Addon, type Attribute, type Category, type CategoryDetail, type Draft, type Item, type Pack, type Reference, type Variant,
} from '../../lib/catalogue';
import { PlacePicker, Shell, useConsole } from '../../lib/shell';
import { Badge, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

export default function ItemPage() {
  return <Shell title="Product or service"><ItemScreen /></Shell>;
}

interface Check { ready: boolean; problems: Array<{ field: string; message: string }> }

function ItemScreen() {
  const [id] = useQueryParam('id');
  const item = useLoad(() => (id ? api.get<Item>(`/catalogue/items/${id}`) : Promise.resolve(null)), [id]);
  // Kept here: the editor starts afresh after each change on the server, but its message should survive that.
  const [notice, setNotice] = useState<string | null>(null);
  if (!id) return <div className="card"><Empty>Choose a listing from <Link href="/items/">Products and services</Link>.</Empty></div>;
  if (item.error) return <div className="card"><ErrorNote error={item.error} /></div>;
  if (!item.data) return <p className="muted">Loading…</p>;
  return <Editor key={`${item.data.id}:${item.data.updatedAt}:${item.data.status}`} item={item.data} onChanged={item.reload} notice={notice} setNotice={setNotice} />;
}

function Editor({ item, onChanged, notice, setNotice }: { item: Item; onChanged: () => void; notice: string | null; setNotice: (n: string | null) => void }) {
  const { me } = useConsole();
  const canManage = holds(me, 'catalogue:manage');
  const inReview = item.draftState === 'in_review';
  const editable = canManage && !inReview && item.status !== 'retired';
  const [draft, setDraft] = useState<Draft>(() => item.draft ?? item.live ?? emptyDraft(item.kind, item.name));
  const [categoryId, setCategoryId] = useState(item.categoryId);
  const [dirty, setDirty] = useState(false);
  const [check, setCheck] = useState<Check | null>(null);
  const action = useAction();
  const categories = useLoad(() => api.get<{ data: Category[] }>('/catalogue/categories').then((r) => labelled(r.data).filter((c) => c.status === 'active' && (c.kind === 'both' || c.kind === item.kind))), [item.kind]);
  const category = useLoad(() => api.get<CategoryDetail>(`/catalogue/categories/${categoryId}`), [categoryId]);
  const brands = useLoad(() => (item.kind === 'product' ? api.get<{ data: Reference[] }>('/catalogue/brands').then((r) => r.data) : Promise.resolve([])), [item.kind]);
  const skills = useLoad(() => (item.kind === 'service' ? api.get<{ data: Reference[] }>('/catalogue/skills').then((r) => r.data) : Promise.resolve([])), [item.kind]);

  const change = (next: Draft) => { setDraft(next); setDirty(true); setCheck(null); setNotice(null); };
  const attributes = (category.data?.attributes ?? []).filter((a) => a.status === 'active');
  const itemAttributes = attributes.filter((a) => !a.variant);
  const variantAttributes = attributes.filter((a) => a.variant);

  const save = () => action.run(() => api.put<Item>(`/catalogue/items/${item.id}/draft`, { draft, ...(categoryId !== item.categoryId ? { categoryId } : {}) }), () => { setDirty(false); setNotice('Draft saved.'); onChanged(); });
  const runCheck = () => action.run(() => api.get<Check>(`/catalogue/items/${item.id}/check`), setCheck);
  const submit = () => action.run(() => api.post<{ published: boolean; approvalId?: string }>(`/catalogue/items/${item.id}/submit`), (r) => {
    setNotice(r.published ? 'Published: the listing is live with these changes.' : 'Sent for review. Another catalogue reviewer must approve it under Approvals.');
    onChanged();
  });
  const simple = (path: 'withdraw' | 'discard-draft', confirm?: string) => () => {
    if (confirm && !window.confirm(confirm)) return;
    void action.run(() => api.post(`/catalogue/items/${item.id}/${path}`, {}), () => { setNotice(null); onChanged(); });
  };
  const status = (next: 'live' | 'paused' | 'retired', confirm?: string) => () => {
    if (confirm && !window.confirm(confirm)) return;
    void action.run(() => api.post(`/catalogue/items/${item.id}/status`, { status: next }), () => { setNotice(null); onChanged(); });
  };

  return (
    <>
      <div className="card">
        <p className="crumbs"><Link href="/items/">Products and services</Link> › {item.categoryName}</p>
        <div className="toolbar">
          <h2 style={{ margin: 0, flex: 1 }}>{item.name} <span className="muted mono">{item.code}</span></h2>
          <Badge value={item.kind} /> <Badge value={item.status} /> {inReview ? <Badge value="in review" /> : item.draft && item.version > 0 ? <Badge value="draft changes" /> : null}
        </div>
        <p className="muted">
          {item.version > 0 ? `Version ${item.version}, published ${when(item.publishedAt)}.` : 'Never published.'}{' '}
          {inReview ? 'The draft is waiting for review; withdraw it to change it.' : item.draft ? 'You are editing a draft; the live version keeps selling until it is published.' : item.version > 0 ? 'Editing starts a draft from the live version.' : ''}
        </p>
        {notice ? <p className="notice">{notice}</p> : null}
        <ErrorNote error={action.error} />
        {canManage ? (
          <div className="actions">
            {editable ? <button disabled={action.busy || !dirty} onClick={() => void save()}>Save draft</button> : null}
            {item.draft ? <button className="secondary" disabled={action.busy || dirty} onClick={() => void runCheck()}>Check</button> : null}
            {item.draft && !inReview ? <button disabled={action.busy || dirty} onClick={() => void submit()}>{item.version > 0 ? 'Publish changes' : 'Publish'}</button> : null}
            {inReview ? <button className="secondary" disabled={action.busy} onClick={simple('withdraw')}>Withdraw from review</button> : null}
            {item.draft && !inReview && item.version > 0 ? <button className="secondary" disabled={action.busy} onClick={simple('discard-draft', 'Throw away the draft changes? The live version stays as it is.')}>Discard draft</button> : null}
            {item.status === 'live' ? <button className="secondary" disabled={action.busy} onClick={status('paused')}>Pause</button> : null}
            {item.status === 'paused' ? <button className="secondary" disabled={action.busy} onClick={status('live')}>Resume</button> : null}
            {item.status !== 'retired' && item.version > 0 ? <button className="danger" disabled={action.busy} onClick={status('retired', `Retire ${item.name}? It stops being offered everywhere.`)}>Retire</button> : null}
          </div>
        ) : null}
        {dirty ? <p className="muted">Unsaved changes. Save the draft before checking or publishing.</p> : null}
        {check ? (check.ready ? <p className="notice">Ready to publish: nothing is missing.</p> : (
          <div className="error"><b>Before it can go live:</b><ul>{check.problems.map((p, i) => <li key={i}><span className="mono">{p.field}</span>: {p.message}</li>)}</ul></div>
        )) : null}
      </div>

      <fieldset disabled={!editable} style={{ border: 0, padding: 0, margin: 0 }}>
        <Section title="Basics">
          <div className="row">
            <Field label="Name"><input value={draft.name} onChange={(e) => change({ ...draft, name: e.target.value })} maxLength={200} /></Field>
            <Field label="Category">
              <select value={categoryId} onChange={(e) => { setCategoryId(e.target.value); setDirty(true); setCheck(null); }}>
                {categories.data?.some((c) => c.id === categoryId) ? null : <option value={categoryId}>{item.categoryName}</option>}
                {categories.data?.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
            </Field>
            {item.kind === 'product' ? (
              <Field label="Brand">
                <select value={draft.brandId ?? ''} onChange={(e) => change({ ...draft, brandId: e.target.value || null })}>
                  <option value="">No brand</option>
                  {brands.data?.filter((b) => b.status === 'active' || b.id === draft.brandId).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </Field>
            ) : null}
          </div>
          <Field label="Description"><textarea rows={3} value={draft.description} onChange={(e) => change({ ...draft, description: e.target.value })} maxLength={5000} /></Field>
          <div className="row">
            <Field label={item.kind === 'service' ? 'SAC code' : 'HSN code'} hint={`Empty uses the category's${category.data?.hsnSac ? ` (${category.data.hsnSac})` : ''}`}>
              <input inputMode="numeric" pattern="[0-9]{4,8}" value={draft.hsnSac ?? ''} onChange={(e) => change({ ...draft, hsnSac: e.target.value || null })} />
            </Field>
            <Field label="GST rate (%)" hint={`Empty uses the category's${category.data?.gstRateBp !== null && category.data?.gstRateBp !== undefined ? ` (${percent(category.data.gstRateBp)}%)` : ''}`}>
              <DecimalInput value={draft.gstRateBp} parse={toBasisPoints} format={percent} onChange={(gstRateBp) => change({ ...draft, gstRateBp })} />
            </Field>
          </div>
          <Field label="Pictures" hint="One https link per line; the first is the main picture">
            <textarea rows={2} value={draft.media.map((m) => m.url).join('\n')} onChange={(e) => change({ ...draft, media: e.target.value.split('\n').map((url) => ({ url: url.trim(), alt: draft.name })).filter((m) => m.url) })} />
          </Field>
        </Section>

        {itemAttributes.length ? (
          <Section title="Attributes">
            <div className="row wrap">{itemAttributes.map((a) => (
              <Field key={a.id} label={`${a.name}${a.unit ? ` (${a.unit})` : ''}${a.required ? ' *' : ''}`}>
                <AttributeInput attribute={a} value={draft.attributes[a.code]} onChange={(v) => change({ ...draft, attributes: setValue(draft.attributes, a.code, v) })} />
              </Field>
            ))}</div>
          </Section>
        ) : null}

        {item.kind === 'product' ? (
          <Section title="Label facts" hint={category.data?.packagedGoods ? 'This category is packaged goods: manufacturer or packer or importer, address, country of origin and customer care are required, and each variant needs MRP and net quantity.' : 'Shown to buyers where the law asks for them.'}>
            <div className="row wrap">
              {(['manufacturer', 'manufacturerAddress', 'packer', 'importer', 'countryOfOrigin', 'customerCare'] as const).map((k) => (
                <Field key={k} label={LEGAL[k]}><input value={draft.legal[k] ?? ''} onChange={(e) => change({ ...draft, legal: { ...draft.legal, [k]: e.target.value || null } })} /></Field>
              ))}
              <Field label="Best before (months)"><IntInput value={draft.legal.bestBeforeMonths} onChange={(bestBeforeMonths) => change({ ...draft, legal: { ...draft.legal, bestBeforeMonths } })} /></Field>
            </div>
          </Section>
        ) : null}

        <Section title={item.kind === 'product' ? 'Variants and packs' : 'Service options'} hint={item.kind === 'product' ? 'Each variant is one thing you stock (for example 500 W, black). Packs say how it is sold: single, box of 6, carton for businesses.' : 'Each option is one way to book the service (for example 1 bathroom, 2 bathrooms), with how long it takes.'}>
          {draft.variants.length === 0 ? <Empty>No {item.kind === 'product' ? 'variants' : 'options'} yet.</Empty> : null}
          {draft.variants.map((v, i) => (
            <VariantEditor key={v.id ?? `new-${i}`} kind={item.kind} variant={v} attributes={variantAttributes} packaged={!!category.data?.packagedGoods}
              onChange={(next) => change({ ...draft, variants: draft.variants.map((x, j) => (j === i ? next : x)) })}
              onRemove={() => change({ ...draft, variants: draft.variants.filter((_, j) => j !== i) })} />
          ))}
          <button type="button" className="secondary" onClick={() => change({ ...draft, variants: [...draft.variants, newVariant(item.kind, draft.variants.length)] })}>
            Add {item.kind === 'product' ? 'variant' : 'option'}
          </button>
        </Section>

        {item.kind === 'service' && draft.service ? (
          <ServiceEditor service={draft.service} skills={skills.data ?? []} onChange={(service) => change({ ...draft, service })} />
        ) : null}

        {item.kind === 'service' ? (
          <Section title="Add-ons" hint="Extras a buyer can add to a booking, for example gas top-up or an extra room.">
            {draft.addons.map((a, i) => (
              <div className="row" key={a.id ?? `new-${i}`}>
                <Field label="Name"><input value={a.name} onChange={(e) => change({ ...draft, addons: replace(draft.addons, i, { ...a, name: e.target.value }) })} /></Field>
                <Field label="Code"><input value={a.code} onChange={(e) => change({ ...draft, addons: replace(draft.addons, i, { ...a, code: e.target.value.toLowerCase() }) })} /></Field>
                <Field label="Extra minutes"><IntInput value={a.durationMinutes} onChange={(durationMinutes) => change({ ...draft, addons: replace(draft.addons, i, { ...a, durationMinutes }) })} /></Field>
                <Field label="Part used (variant id)" hint="Optional"><input value={a.partVariantId ?? ''} onChange={(e) => change({ ...draft, addons: replace(draft.addons, i, { ...a, partVariantId: e.target.value.trim() || null }) })} /></Field>
                <button type="button" className="link" onClick={() => change({ ...draft, addons: draft.addons.filter((_, j) => j !== i) })}>Remove</button>
              </div>
            ))}
            <button type="button" className="secondary" onClick={() => change({ ...draft, addons: [...draft.addons, { code: `addon-${draft.addons.length + 1}`, name: '', durationMinutes: null, partVariantId: null } satisfies Addon] })}>Add add-on</button>
          </Section>
        ) : null}
      </fieldset>

      {item.live ? <LiveView item={item} /> : null}
      <Explain itemId={item.id} />
    </>
  );
}

const LEGAL = { manufacturer: 'Manufacturer', manufacturerAddress: 'Manufacturer address', packer: 'Packer', importer: 'Importer', countryOfOrigin: 'Country of origin', customerCare: 'Customer care' } as const;

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <div className="card"><h2>{title}</h2>{hint ? <p className="muted">{hint}</p> : null}{children}</div>;
}

const replace = <T,>(list: T[], index: number, value: T) => list.map((x, i) => (i === index ? value : x));
const setValue = (values: Record<string, unknown>, code: string, value: unknown) => {
  const next = { ...values };
  if (value === undefined || value === '') delete next[code]; else next[code] = value;
  return next;
};
const singlePack = (): Pack => ({ code: 'single', name: 'Single', units: 1, buyerTypes: [...BUYER_TYPES], minQty: 1, maxQty: null, stepQty: 1 });
const newVariant = (kind: 'product' | 'service', index: number): Variant => ({
  code: `v${index + 1}`, name: '', attributes: {}, barcode: null, mrpPaise: null, netQuantity: null, netUnit: null,
  weightGrams: null, lengthMm: null, widthMm: null, heightMm: null, durationMinutes: kind === 'service' ? 60 : null, packs: kind === 'product' ? [singlePack()] : [],
});

/** A text box for whole paise or basis points: keeps what is typed, reports the value when it parses. */
function DecimalInput({ value, parse, format, onChange }: { value: number | null; parse: (t: string) => number | null; format: (v: number | null) => string; onChange: (v: number | null) => void }) {
  const [text, setText] = useState(format(value));
  const parsed = parse(text);
  useEffect(() => { if (parse(text) !== value) setText(format(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return <input inputMode="decimal" value={text} aria-invalid={Number.isNaN(parsed)} onChange={(e) => { setText(e.target.value); const v = parse(e.target.value); if (!Number.isNaN(v)) onChange(v); }} />;
}

function IntInput({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  return <input inputMode="numeric" value={value ?? ''} onChange={(e) => { const t = e.target.value.replace(/\D/g, ''); onChange(t ? Number(t) : null); }} />;
}

function AttributeInput({ attribute: a, value, onChange }: { attribute: Attribute; value: unknown; onChange: (v: unknown) => void }) {
  switch (a.type) {
    case 'choice':
      return <select value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value || undefined)}><option value="">—</option>{a.options.map((o) => <option key={o}>{o}</option>)}</select>;
    case 'boolean':
      return <select value={value === true ? 'yes' : value === false ? 'no' : ''} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value === 'yes')}><option value="">—</option><option value="yes">Yes</option><option value="no">No</option></select>;
    case 'number':
      return <input inputMode="decimal" value={typeof value === 'number' ? String(value) : ''} onChange={(e) => { const t = e.target.value.trim(); onChange(t === '' ? undefined : Number.isFinite(Number(t)) ? Number(t) : value); }} />;
    case 'date':
      return <input type="date" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value || undefined)} />;
    default:
      return <input value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value || undefined)} maxLength={500} />;
  }
}

function VariantEditor({ kind, variant: v, attributes, packaged, onChange, onRemove }: {
  kind: 'product' | 'service'; variant: Variant; attributes: Attribute[]; packaged: boolean; onChange: (v: Variant) => void; onRemove: () => void;
}) {
  const set = (patch: Partial<Variant>) => onChange({ ...v, ...patch });
  return (
    <div className="card inset">
      <div className="row wrap">
        <Field label="Name"><input value={v.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} /></Field>
        <Field label="Code"><input value={v.code} onChange={(e) => set({ code: e.target.value.toLowerCase() })} maxLength={80} /></Field>
        {attributes.map((a) => (
          <Field key={a.id} label={`${a.name}${a.unit ? ` (${a.unit})` : ''}`}>
            <AttributeInput attribute={a} value={v.attributes[a.code]} onChange={(value) => set({ attributes: setValue(v.attributes, a.code, value) })} />
          </Field>
        ))}
        {kind === 'service' ? <Field label="Takes (minutes)"><IntInput value={v.durationMinutes} onChange={(durationMinutes) => set({ durationMinutes })} /></Field> : null}
      </div>
      {kind === 'product' ? (
        <>
          <div className="row wrap">
            <Field label={`MRP (₹)${packaged ? ' *' : ''}`}><DecimalInput value={v.mrpPaise} parse={toPaise} format={rupees} onChange={(mrpPaise) => set({ mrpPaise })} /></Field>
            <Field label={`Net quantity${packaged ? ' *' : ''}`}><input inputMode="decimal" value={v.netQuantity ?? ''} onChange={(e) => set({ netQuantity: e.target.value.trim() || null })} /></Field>
            <Field label="Unit"><select value={v.netUnit ?? ''} onChange={(e) => set({ netUnit: e.target.value || null })}><option value="">—</option>{UNITS.map((u) => <option key={u}>{u}</option>)}</select></Field>
            <Field label="Barcode (EAN/GTIN)"><input inputMode="numeric" value={v.barcode ?? ''} onChange={(e) => set({ barcode: e.target.value.trim() || null })} maxLength={14} /></Field>
            <Field label="Weight (g)"><IntInput value={v.weightGrams} onChange={(weightGrams) => set({ weightGrams })} /></Field>
            <Field label="L × W × H (mm)">
              <span style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 4 }}><IntInput value={v.lengthMm} onChange={(lengthMm) => set({ lengthMm })} /><IntInput value={v.widthMm} onChange={(widthMm) => set({ widthMm })} /><IntInput value={v.heightMm} onChange={(heightMm) => set({ heightMm })} /></span>
            </Field>
          </div>
          <h3>Packs</h3>
          <div className="table-wrap"><table>
            <thead><tr><th>Pack</th><th>Units</th><th>Buyers</th><th>Min</th><th>Max</th><th>Step</th><th /></tr></thead>
            <tbody>{v.packs.map((p, j) => {
              const setPack = (patch: Partial<Pack>) => set({ packs: replace(v.packs, j, { ...p, ...patch }) });
              return (
                <tr key={p.id ?? `new-${j}`}>
                  <td><input value={p.name} onChange={(e) => setPack({ name: e.target.value })} aria-label="Pack name" /><input className="mono" value={p.code} onChange={(e) => setPack({ code: e.target.value.toLowerCase() })} aria-label="Pack code" /></td>
                  <td><IntInput value={p.units} onChange={(units) => setPack({ units: units ?? 1 })} /></td>
                  <td><span className="checks inline">{BUYER_TYPES.map((t) => (
                    <label key={t}><input type="checkbox" checked={p.buyerTypes.includes(t)} onChange={() => setPack({ buyerTypes: p.buyerTypes.includes(t) ? p.buyerTypes.filter((x) => x !== t) : [...p.buyerTypes, t] })} /> {t}</label>
                  ))}</span></td>
                  <td><IntInput value={p.minQty} onChange={(minQty) => setPack({ minQty: minQty ?? 1 })} /></td>
                  <td><IntInput value={p.maxQty} onChange={(maxQty) => setPack({ maxQty })} /></td>
                  <td><IntInput value={p.stepQty} onChange={(stepQty) => setPack({ stepQty: stepQty ?? 1 })} /></td>
                  <td>{v.packs.length > 1 ? <button type="button" className="link" onClick={() => set({ packs: v.packs.filter((_, k) => k !== j) })}>Remove</button> : null}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
          <button type="button" className="secondary" onClick={() => set({ packs: [...v.packs, { code: `pack-${v.packs.length + 1}`, name: '', units: 6, buyerTypes: ['business', 'institution'], minQty: 1, maxQty: null, stepQty: 1 }] })}>Add pack</button>
        </>
      ) : null}
      <div className="actions" style={{ marginTop: 8 }}><button type="button" className="link" onClick={onRemove}>Remove this {kind === 'product' ? 'variant' : 'option'}</button></div>
    </div>
  );
}

type Service = NonNullable<Draft['service']>;
function ServiceEditor({ service: s, skills, onChange }: { service: Service; skills: Reference[]; onChange: (s: Service) => void }) {
  const set = (patch: Partial<Service>) => onChange({ ...s, ...patch });
  const lines = (list: string[]) => list.join('\n');
  const unlines = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean);
  return (
    <Section title="Service details">
      <div className="row wrap">
        <Field label="Pricing method"><select value={s.pricingMethod ?? ''} onChange={(e) => set({ pricingMethod: e.target.value || null })}><option value="">—</option>{Object.entries(PRICING_METHODS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></Field>
        {s.pricingMethod === 'per_unit' ? <Field label="Unit"><select value={s.unit ?? ''} onChange={(e) => set({ unit: e.target.value || null })}><option value="">—</option>{UNITS.map((u) => <option key={u}>{u}</option>)}</select></Field> : null}
        <Field label="Crew size"><IntInput value={s.crewSize} onChange={(crewSize) => set({ crewSize: crewSize ?? 1 })} /></Field>
        <Field label="Workmanship warranty (days)"><IntInput value={s.warrantyDays} onChange={(warrantyDays) => set({ warrantyDays })} /></Field>
        <Field label="Free cancellation until (hours before)"><IntInput value={s.cancellationHours} onChange={(cancellationHours) => set({ cancellationHours })} /></Field>
      </div>
      <Field label="Skills the technician must hold">
        <span className="checks inline">{skills.filter((k) => k.status === 'active' || s.skills.includes(k.code)).map((k) => (
          <label key={k.id}><input type="checkbox" checked={s.skills.includes(k.code)} onChange={() => set({ skills: s.skills.includes(k.code) ? s.skills.filter((x) => x !== k.code) : [...s.skills, k.code] })} /> {k.name}</label>
        ))}{skills.length === 0 ? <span className="muted">No skills yet: add them under Brands and skills.</span> : null}</span>
      </Field>
      <div className="row wrap">
        <Field label="Included" hint="One per line"><textarea rows={3} value={lines(s.inclusions)} onChange={(e) => set({ inclusions: unlines(e.target.value) })} /></Field>
        <Field label="Not included" hint="One per line"><textarea rows={3} value={lines(s.exclusions)} onChange={(e) => set({ exclusions: unlines(e.target.value) })} /></Field>
        <Field label="Job checklist" hint="Steps the technician confirms, one per line"><textarea rows={3} value={lines(s.checklist)} onChange={(e) => set({ checklist: unlines(e.target.value) })} /></Field>
        <Field label="Equipment" hint="One per line"><textarea rows={3} value={lines(s.equipment)} onChange={(e) => set({ equipment: unlines(e.target.value) })} /></Field>
      </div>
      <h3>Parts always used</h3>
      {s.parts.map((p, i) => (
        <div className="row" key={i}>
          <Field label="Product variant id"><input className="mono" value={p.variantId} onChange={(e) => set({ parts: replace(s.parts, i, { ...p, variantId: e.target.value.trim() }) })} /></Field>
          <Field label="Quantity"><IntInput value={p.quantity} onChange={(quantity) => set({ parts: replace(s.parts, i, { ...p, quantity: quantity ?? 1 }) })} /></Field>
          <button type="button" className="link" onClick={() => set({ parts: s.parts.filter((_, j) => j !== i) })}>Remove</button>
        </div>
      ))}
      <button type="button" className="secondary" onClick={() => set({ parts: [...s.parts, { variantId: '', quantity: 1 }] })}>Add part</button>
    </Section>
  );
}

function LiveView({ item }: { item: Item }) {
  const live = item.live as Draft;
  return (
    <Section title="Live version" hint="What buyers and sellers see now.">
      <div className="table-wrap"><table>
        <thead><tr><th>{item.kind === 'product' ? 'Variant' : 'Option'}</th><th>Details</th>{item.kind === 'product' ? <th>Packs</th> : null}<th>Id</th></tr></thead>
        <tbody>{live.variants.map((v) => (
          <tr key={v.id}>
            <td>{v.name}<div className="muted mono">{v.code}</div></td>
            <td>{[
              ...Object.entries(v.attributes).map(([k, x]) => `${k}: ${String(x)}`),
              v.mrpPaise !== null ? `MRP ₹${rupees(v.mrpPaise)}` : '', v.netQuantity ? `${v.netQuantity} ${v.netUnit ?? ''}` : '', v.durationMinutes ? `${v.durationMinutes} min` : '',
            ].filter(Boolean).join(' · ')}</td>
            {item.kind === 'product' ? <td>{v.packs.map((p) => `${p.name} (${p.units})`).join(', ')}</td> : null}
            <td className="mono muted">{v.id}</td>
          </tr>
        ))}</tbody>
      </table></div>
      {item.retired.variants.length ? <p className="muted">Retired: {item.retired.variants.map((v) => v.name || v.code).join(', ')}</p> : null}
    </Section>
  );
}

interface Explanation { available: boolean; buyerTypes: string[]; reasons: string[]; decisions: Array<{ subjectType: string; name: string; state: string; decidedAt: string | null; buyerTypes: string[] | null }> }
function Explain({ itemId }: { itemId: string }) {
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [buyerType, setBuyerType] = useState('');
  const result = useLoad(() => (nodeId ? api.get<Explanation>(`/catalogue/availability/explain${query({ itemId, nodeId, buyerType: buyerType || null })}`) : Promise.resolve(null)), [itemId, nodeId, buyerType]);
  return (
    <Section title="Where is it offered?" hint="Pick a place to see whether this listing can be offered there, and why.">
      <div className="row">
        <Field label="Place"><PlacePicker value={nodeId} onChange={setNodeId} allowPlatform={false} /></Field>
        <Field label="Buyer"><select value={buyerType} onChange={(e) => setBuyerType(e.target.value)}><option value="">Any</option>{BUYER_TYPES.map((t) => <option key={t}>{t}</option>)}</select></Field>
      </div>
      <ErrorNote error={result.error} />
      {result.data ? (
        <>
          <p>{result.data.available ? <b>Offered here to {result.data.buyerTypes.join(', ')} buyers.</b> : <b>Not offered here.</b>}</p>
          {result.data.reasons.length ? <ul>{result.data.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul> : null}
          <div className="table-wrap"><table>
            <thead><tr><th>Level</th><th>Switch</th><th>Set at</th><th>Buyers</th></tr></thead>
            <tbody>{result.data.decisions.map((d, i) => <tr key={i}><td>{d.subjectType === 'item' ? 'This listing' : `Category ${d.name}`}</td><td><Badge value={d.state} /></td><td>{d.decidedAt ?? '—'}</td><td>{d.buyerTypes?.join(', ') ?? 'all'}</td></tr>)}</tbody>
          </table></div>
          <p className="muted"><Link href={`/availability/?nodeId=${nodeId}`}>Change switches for this place</Link></p>
        </>
      ) : null}
    </Section>
  );
}
