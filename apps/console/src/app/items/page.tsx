/**
 * Products and services: every catalogue listing, with filters, a review queue and a way to start a new one.
 *
 * Why it exists: catalogue managers add and maintain listings; reviewers need the queue of drafts waiting for them
 *   (Phase 2 specification, "Catalogue for products" and "for services").
 * Purpose: list items by kind, status, category, text or "waiting for review"; create a product or service in a
 *   category, then open its editor.
 * Must never: decide permissions (the API does).
 * Dependencies: ../../lib/*. Consumers: catalogue managers, reviewers and readers.
 */
'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api, holds, query } from '../../lib/api';
import { labelled, type Category, type ItemSummary } from '../../lib/catalogue';
import { Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

export default function ItemsPage() {
  return <Shell title="Products and services"><Items /></Shell>;
}

function Items() {
  const { me } = useConsole();
  const canManage = holds(me, 'catalogue:manage');
  const [categoryId, setCategoryId] = useQueryParam('categoryId');
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  const params = useSearchParams();
  const [review, setReview] = useState(params.get('review') === 'true');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const categories = useLoad(() => api.get<{ data: Category[] }>('/catalogue/categories').then((r) => labelled(r.data)), []);
  const items = useLoad(
    () => api.get<{ data: ItemSummary[] }>(`/catalogue/items${query({ kind: kind || null, status: status || null, categoryId, q: q.trim() || null, review: review ? 'true' : null, limit: 500 })}`).then((r) => r.data),
    [kind, status, categoryId, q, review],
  );
  return (
    <>
      <div className="card">
        <div className="toolbar">
          <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)}><option value="">Products and services</option><option value="product">Products</option><option value="service">Services</option></select>
          <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any status</option><option value="draft">Draft (never published)</option><option value="live">Live</option><option value="paused">Paused</option><option value="retired">Retired</option></select>
          <select aria-label="Category" value={categoryId ?? ''} onChange={(e) => setCategoryId(e.target.value || null)}>
            <option value="">All categories</option>
            {categories.data?.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
          <input type="search" placeholder="Name or code" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find" />
          <label className="checks"><input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} /> Waiting for review</label>
          <span style={{ flex: 1 }} />
          {canManage ? <button onClick={() => setCreating(true)}>Add product or service</button> : null}
        </div>
        <ErrorNote error={items.error ?? categories.error} />
        {items.data ? (items.data.length === 0 ? <Empty>No listings match. {canManage ? 'Add one with the button above.' : ''}</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Listing</th><th>Kind</th><th>Category</th><th>Options</th><th>Status</th><th>Changed</th></tr></thead>
            <tbody>{items.data.map((i) => (
              <tr key={i.id}>
                <td><Link href={`/item/?id=${i.id}`}><b>{i.name}</b></Link><div className="muted mono">{i.code}{i.brandName ? ` · ${i.brandName}` : ''}</div></td>
                <td>{i.kind}</td><td>{i.categoryName}</td><td>{i.variantCount ?? 0}</td>
                <td><Badge value={i.status} /> {i.draftState === 'in_review' ? <Badge value="in review" /> : i.draftState === 'editing' && i.version > 0 ? <Badge value="draft changes" /> : null}</td>
                <td>{when(i.updatedAt)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )) : <p className="muted">Loading…</p>}
      </div>
      <Dialog title="Add a product or service" open={creating} onClose={() => setCreating(false)}>
        {creating && categories.data ? <CreateItem categories={categories.data.filter((c) => c.status === 'active')} categoryId={categoryId} /> : null}
      </Dialog>
    </>
  );
}

function CreateItem({ categories, categoryId }: { categories: Array<Category & { label: string }>; categoryId: string | null }) {
  const router = useRouter();
  const [form, setForm] = useState({ kind: 'product' as 'product' | 'service', categoryId: categoryId ?? '', name: '', code: '' });
  const { busy, error, run } = useAction();
  const fits = categories.filter((c) => c.kind === 'both' || c.kind === form.kind);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post<{ id: string }>('/catalogue/items', form), (item) => router.push(`/item/?id=${item.id}`));
  };
  const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  return (
    <form onSubmit={submit}>
      <Field label="Kind">
        <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as 'product' | 'service' })}><option value="product">Product</option><option value="service">Service</option></select>
      </Field>
      <Field label="Category">
        <select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })} required>
          <option value="">Choose…</option>
          {fits.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
      </Field>
      {fits.length === 0 ? <p className="notice">No active category takes {form.kind}s yet. Add one under Catalogue categories first.</p> : null}
      <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value, code: form.code && form.code !== slug(form.name) ? form.code : slug(e.target.value) })} required maxLength={200} /></Field>
      <Field label="Code" hint="Unique; lower-case letters, digits and dashes"><input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toLowerCase() })} required pattern="[a-z0-9][a-z0-9\-]{1,79}" /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Create and open the editor</button>
    </form>
  );
}
