/**
 * Catalogue categories: one tree for products and services, each category with its tax defaults, buyer types and
 * the attributes its listings must fill in.
 *
 * Why it exists: the catalogue team shapes what can be sold (categories, fields, tax codes, which buyers may buy)
 *   without a developer (Phase 2 specification, "Catalogue for products" and "for services").
 * Purpose: browse the tree; add top-level and sub-categories; edit or retire a category; add, edit and retire
 *   attributes (inherited ones are shown and edited on their own category).
 * Must never: decide permissions (the API does); show money or rates as floating-point values.
 * Dependencies: ../../lib/*. Consumers: catalogue managers and readers.
 */
'use client';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { api, holds } from '../../lib/api';
import { BUYER_TYPES, labelled, percent, toBasisPoints, type Attribute, type Category, type CategoryDetail } from '../../lib/catalogue';
import { Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam } from '../../lib/ui';

export default function CataloguePage() {
  return <Shell title="Catalogue categories"><Categories /></Shell>;
}

function Categories() {
  const { me } = useConsole();
  const canManage = holds(me, 'catalogue:manage');
  const categories = useLoad(() => api.get<{ data: Category[] }>('/catalogue/categories').then((r) => labelled(r.data)), []);
  const [selectedId, select] = useQueryParam('id');
  const detail = useLoad(() => (selectedId ? api.get<CategoryDetail>(`/catalogue/categories/${selectedId}`) : Promise.resolve(null)), [selectedId]);
  const [dialog, setDialog] = useState<null | { kind: 'category'; parent: Category | null } | { kind: 'edit' } | { kind: 'attribute'; attribute?: Attribute }>(null);
  const refresh = () => { categories.reload(); detail.reload(); };

  return (
    <>
      <div className="split">
        <div className="card">
          <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>Categories</h2>{canManage ? <button onClick={() => setDialog({ kind: 'category', parent: null })}>Add category</button> : null}</div>
          <ErrorNote error={categories.error} />
          {categories.data ? (categories.data.length === 0 ? <Empty>No categories yet. Add the first one, for example Home appliances.</Empty> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Category</th><th>For</th><th>Items</th><th>Status</th></tr></thead>
              <tbody>{categories.data.map((c) => (
                <tr key={c.id} className={c.id === selectedId ? 'clickable selected' : 'clickable'} onClick={() => select(c.id)}>
                  <td style={{ paddingLeft: 12 + c.depth * 18 }}>{c.name}<div className="muted mono">{c.code}</div></td>
                  <td>{c.kind}</td><td>{c.itemCount ?? 0}</td><td><Badge value={c.status} /></td>
                </tr>
              ))}</tbody>
            </table></div>
          )) : <p className="muted">Loading…</p>}
        </div>
        <div>
          <ErrorNote error={detail.error} />
          {detail.data ? <CategoryCard category={detail.data} canManage={canManage}
            onAddChild={() => setDialog({ kind: 'category', parent: detail.data })} onEdit={() => setDialog({ kind: 'edit' })}
            onAttribute={(attribute) => setDialog({ kind: 'attribute', attribute })} onChanged={refresh} /> : <div className="card"><p className="muted">Choose a category to see its details and attributes.</p></div>}
        </div>
      </div>
      <Dialog title={dialog?.kind === 'category' && dialog.parent ? `Add a category under ${dialog.parent.name}` : 'Add category'} open={dialog?.kind === 'category'} onClose={() => setDialog(null)}>
        {dialog?.kind === 'category' ? <CategoryForm parent={dialog.parent} onDone={(c) => { setDialog(null); categories.reload(); select(c.id); }} /> : null}
      </Dialog>
      <Dialog title={`Edit ${detail.data?.name ?? ''}`} open={dialog?.kind === 'edit'} onClose={() => setDialog(null)}>
        {dialog?.kind === 'edit' && detail.data ? <CategoryForm category={detail.data} parent={null} onDone={() => { setDialog(null); refresh(); }} /> : null}
      </Dialog>
      <Dialog title={dialog?.kind === 'attribute' && dialog.attribute ? `Edit ${dialog.attribute.name}` : 'Add attribute'} open={dialog?.kind === 'attribute'} onClose={() => setDialog(null)}>
        {dialog?.kind === 'attribute' && detail.data ? <AttributeForm categoryId={detail.data.id} attribute={dialog.attribute} onDone={() => { setDialog(null); detail.reload(); }} /> : null}
      </Dialog>
    </>
  );
}

function CategoryCard({ category: c, canManage, onAddChild, onEdit, onAttribute, onChanged }: {
  category: CategoryDetail; canManage: boolean; onAddChild: () => void; onEdit: () => void; onAttribute: (a?: Attribute) => void; onChanged: () => void;
}) {
  const action = useAction();
  const retire = () => {
    if (!window.confirm(`Retire ${c.name}? It must have no active sub-categories or items.`)) return;
    void action.run(() => api.patch(`/catalogue/categories/${c.id}`, { version: c.version, status: 'retired' }), onChanged);
  };
  const retireAttribute = (a: Attribute) => {
    if (!window.confirm(`Retire the attribute ${a.name}? Listings keep their values but no longer need it.`)) return;
    void action.run(() => api.patch(`/catalogue/attributes/${a.id}`, { version: a.version, status: 'retired' }), onChanged);
  };
  return (
    <div className="card">
      <p className="crumbs">{c.ancestors.map((a, i) => <span key={a.id}>{i ? ' › ' : ''}{a.name}</span>)}</p>
      <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>{c.name}</h2><Badge value={c.status} /></div>
      {c.description ? <p>{c.description}</p> : null}
      <dl className="facts">
        <dt>Code</dt><dd className="mono">{c.code}</dd>
        <dt>For</dt><dd>{c.kind === 'both' ? 'products and services' : `${c.kind}s`}</dd>
        <dt>{c.kind === 'service' ? 'SAC code' : 'HSN code'}</dt><dd>{c.hsnSac ?? 'from the category above'}</dd>
        <dt>GST rate</dt><dd>{c.gstRateBp === null ? 'from the category above' : `${percent(c.gstRateBp)}%`}</dd>
        <dt>Packaged goods</dt><dd>{c.packagedGoods ? 'yes: MRP, net quantity, maker and country of origin required' : 'no (unless a category above says yes)'}</dd>
        <dt>Return window</dt><dd>{c.returnDays === null ? '—' : `${c.returnDays} days`}</dd>
        <dt>Buyers</dt><dd>{c.buyerTypes.join(', ')}</dd>
        <dt>Seller documents</dt><dd>{c.requiredDocuments.length ? c.requiredDocuments.join(', ') : '—'}</dd>
      </dl>
      {canManage && c.status === 'active' ? (
        <div className="actions" style={{ margin: '12px 0' }}>
          <button className="secondary" onClick={onEdit}>Edit</button>
          <button className="secondary" onClick={onAddChild}>Add sub-category</button>
          <Link className="button secondary" href={`/items/?categoryId=${c.id}`}>See its items</Link>
          <button className="danger" disabled={action.busy} onClick={retire}>Retire</button>
        </div>
      ) : null}
      <ErrorNote error={action.error} />
      <div className="toolbar" style={{ marginTop: 18 }}><h2 style={{ margin: 0, flex: 1 }}>Attributes</h2>{canManage && c.status === 'active' ? <button className="secondary" onClick={() => onAttribute()}>Add attribute</button> : null}</div>
      {c.attributes.length === 0 ? <Empty>No attributes. Add fields such as wattage, colour or size.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Attribute</th><th>Type</th><th>Use</th><th /></tr></thead>
          <tbody>{c.attributes.map((a) => (
            <tr key={a.id}>
              <td>{a.name}{a.unit ? ` (${a.unit})` : ''}<div className="muted mono">{a.code}{a.inherited ? ' · inherited' : ''}</div></td>
              <td>{a.type}{a.options.length ? <div className="muted">{a.options.join(', ')}</div> : null}</td>
              <td>{[a.required && 'required', a.variant && 'makes variants', a.filter && 'filter', !a.shown && 'internal'].filter(Boolean).join(', ') || '—'} {a.status !== 'active' ? <Badge value={a.status} /> : null}</td>
              <td>{canManage && !a.inherited && a.status === 'active' ? <span className="actions"><button className="link" onClick={() => onAttribute(a)}>Edit</button><button className="link" onClick={() => retireAttribute(a)}>Retire</button></span> : null}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </div>
  );
}

function CategoryForm({ parent, category, onDone }: { parent: Category | null; category?: Category; onDone: (c: Category) => void }) {
  const [form, setForm] = useState({
    code: category?.code ?? '', name: category?.name ?? '', kind: category?.kind ?? (parent?.kind === 'both' ? 'product' : parent?.kind ?? 'product'),
    description: category?.description ?? '', hsnSac: category?.hsnSac ?? '', gst: percent(category?.gstRateBp), packagedGoods: category?.packagedGoods ?? false,
    returnDays: category?.returnDays?.toString() ?? '', buyerTypes: category?.buyerTypes ?? [...BUYER_TYPES], documents: category?.requiredDocuments.join(', ') ?? '',
  });
  const { busy, error, run, setError } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const gstRateBp = toBasisPoints(form.gst);
    if (Number.isNaN(gstRateBp)) { setError(new Error('GST rate must be a percentage such as 18 or 0.25.')); return; }
    const body = {
      name: form.name, description: form.description, hsnSac: form.hsnSac || null, gstRateBp, packagedGoods: form.packagedGoods,
      returnDays: form.returnDays ? Number(form.returnDays) : null, buyerTypes: form.buyerTypes,
      requiredDocuments: form.documents.split(',').map((d) => d.trim()).filter(Boolean),
    };
    void run(() => category
      ? api.patch<Category>(`/catalogue/categories/${category.id}`, { ...body, version: category.version })
      : api.post<Category>('/catalogue/categories', { ...body, hsnSac: body.hsnSac ?? undefined, gstRateBp: gstRateBp ?? undefined, returnDays: body.returnDays ?? undefined, code: form.code, kind: form.kind, parentId: parent?.id }), onDone);
  };
  const toggleBuyer = (t: string) => setForm({ ...form, buyerTypes: form.buyerTypes.includes(t) ? form.buyerTypes.filter((x) => x !== t) : [...form.buyerTypes, t] });
  return (
    <form onSubmit={submit}>
      <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={120} /></Field>
      {category ? null : <Field label="Code" hint="Lower-case letters, digits and dashes; cannot change later"><input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toLowerCase() })} required pattern="[a-z0-9][a-z0-9\-]{1,59}" /></Field>}
      {category ? null : (
        <Field label="For">
          <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as Category['kind'] })} disabled={!!parent && parent.kind !== 'both'}>
            <option value="product">Products</option><option value="service">Services</option><option value="both">Both</option>
          </select>
        </Field>
      )}
      <Field label="Description"><textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={2000} rows={2} /></Field>
      <div className="row">
        <Field label={form.kind === 'service' ? 'SAC code' : 'HSN code'} hint="4 to 8 digits; empty uses the category above"><input inputMode="numeric" value={form.hsnSac} onChange={(e) => setForm({ ...form, hsnSac: e.target.value })} pattern="[0-9]{4,8}" /></Field>
        <Field label="GST rate (%)" hint="Empty uses the category above"><input inputMode="decimal" value={form.gst} onChange={(e) => setForm({ ...form, gst: e.target.value })} /></Field>
        <Field label="Return window (days)"><input inputMode="numeric" value={form.returnDays} onChange={(e) => setForm({ ...form, returnDays: e.target.value })} pattern="[0-9]{1,3}" /></Field>
      </div>
      {form.kind !== 'service' ? <label className="checks"><input type="checkbox" checked={form.packagedGoods} onChange={(e) => setForm({ ...form, packagedGoods: e.target.checked })} /> Packaged goods (MRP, net quantity, maker and country of origin become required)</label> : null}
      <Field label="Who may buy">
        <span className="checks">{BUYER_TYPES.map((t) => <label key={t}><input type="checkbox" checked={form.buyerTypes.includes(t)} onChange={() => toggleBuyer(t)} /> {t}</label>)}</span>
      </Field>
      <Field label="Documents a seller must hold" hint="Comma separated, for example FSSAI licence, BIS certificate"><input value={form.documents} onChange={(e) => setForm({ ...form, documents: e.target.value })} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>{category ? 'Save' : 'Add category'}</button>
    </form>
  );
}

function AttributeForm({ categoryId, attribute, onDone }: { categoryId: string; attribute?: Attribute; onDone: () => void }) {
  const [form, setForm] = useState({
    code: attribute?.code ?? '', name: attribute?.name ?? '', type: attribute?.type ?? 'text', unit: attribute?.unit ?? '', options: attribute?.options.join(', ') ?? '',
    required: attribute?.required ?? false, shown: attribute?.shown ?? true, filter: attribute?.filter ?? false, variant: attribute?.variant ?? false,
  });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const options = form.type === 'choice' ? form.options.split(',').map((o) => o.trim()).filter(Boolean) : [];
    const body = { name: form.name, unit: form.unit || null, options, required: form.required, shown: form.shown, filter: form.filter, variant: form.variant };
    void run(() => attribute
      ? api.patch(`/catalogue/attributes/${attribute.id}`, { ...body, version: attribute.version })
      : api.post(`/catalogue/categories/${categoryId}/attributes`, { ...body, unit: form.unit || undefined, code: form.code, type: form.type }), onDone);
  };
  return (
    <form onSubmit={submit}>
      <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={80} /></Field>
      {attribute ? null : <Field label="Code" hint="Lower-case letters, digits and underscores, for example wattage"><input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toLowerCase() })} required pattern="[a-z][a-z0-9_]{0,39}" /></Field>}
      {attribute ? null : (
        <Field label="Type">
          <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as Attribute['type'] })}>
            <option value="text">Text</option><option value="number">Number</option><option value="choice">Choice from a list</option><option value="boolean">Yes or no</option><option value="date">Date</option>
          </select>
        </Field>
      )}
      <Field label="Unit" hint="For numbers, for example W, kg, years"><input value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} maxLength={20} /></Field>
      {form.type === 'choice' ? <Field label="Options" hint="Comma separated"><input value={form.options} onChange={(e) => setForm({ ...form, options: e.target.value })} required /></Field> : null}
      <span className="checks">
        <label><input type="checkbox" checked={form.required} onChange={(e) => setForm({ ...form, required: e.target.checked })} /> Required</label>
        <label><input type="checkbox" checked={form.variant} onChange={(e) => setForm({ ...form, variant: e.target.checked })} /> Makes variants (size, colour, tonnage)</label>
        <label><input type="checkbox" checked={form.filter} onChange={(e) => setForm({ ...form, filter: e.target.checked })} /> Filter in search</label>
        <label><input type="checkbox" checked={form.shown} onChange={(e) => setForm({ ...form, shown: e.target.checked })} /> Shown to buyers</label>
      </span>
      <ErrorNote error={error} />
      <button disabled={busy}>{attribute ? 'Save' : 'Add attribute'}</button>
    </form>
  );
}
