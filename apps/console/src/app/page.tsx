/**
 * Console home: what needs me now, where I can go next, and who I am.
 *
 * Why it exists: the first screen after login should answer "what needs me now" (approvals, orders to accept, chats
 *   waiting, partners and listings to check) the way the Shopify admin home and Seller Central dashboard do, and offer
 *   the next step without scanning the menu.
 * Purpose: a to-do list of counts that each open the filtered screen; shortcuts to the common tasks; my roles and places
 *   (permissions folded away, still one click to see).
 * Must never: show data outside the person's access (every number comes from the API in scope), or block the page when
 *   one count fails (each count loads on its own and is left out if it fails).
 * Dependencies: ../lib/api, ../lib/shell, ../lib/ui, next/link. Consumers: signed-in staff and partners.
 */
'use client';
import Link from 'next/link';
import { api, holds } from '../lib/api';
import { Shell, useConsole } from '../lib/shell';
import { Badge, useLoad } from '../lib/ui';

export default function HomePage() {
  return <Shell title="Home"><Overview /></Shell>;
}

interface Todo { label: string; href: string; count: number | null }

const count = (path: string, pick: (body: never) => number) => api.get<never>(path).then(pick, () => null);
const listLength = (body: { data: unknown[] }) => body.data.length;

function Overview() {
  const { me, places, pendingApprovals, placeName } = useConsole();
  const may = (permission: string) => holds(me, permission);
  const todos = useLoad(async () => {
    const wanted: Array<Promise<Todo>> = [];
    const add = (permission: string | null, label: string, href: string, path: string, pick: (body: never) => number = listLength as never) => {
      if (!permission || may(permission)) wanted.push(count(path, pick).then((n) => ({ label, href, count: n })));
    };
    add('orders:read', 'Orders to accept', '/orders/?view=staff&status=placed', '/orders?status=placed');
    add('support:conversations:read', 'Chats waiting for a person', '/support/?status=waiting_agent', '/conversations?status=waiting_agent&limit=200', ((b: { data: unknown[] }) => b.data.length) as never);
    add('partners:read', 'Partner applications to check', '/partners/?status=applicant', '/partners?status=applicant');
    add('partners:read', 'Partner documents expiring soon', '/partner-documents/', '/partners/documents/expiring');
    add('catalogue:review', 'Listings waiting for review', '/items/?review=true', '/catalogue/items?review=true&limit=500');
    return Promise.all(wanted);
  }, [me]);
  const levels = ['state', 'city', 'area', 'centre'];
  const items: Todo[] = [
    ...(may('approvals:read') ? [{ label: 'Requests waiting for approval', href: '/approvals/', count: pendingApprovals }] : []),
    ...(todos.data ?? []).filter((t) => t.count !== null),
  ];
  const open = items.reduce((sum, t) => sum + (t.count ?? 0), 0);
  const shortcuts = [
    { href: '/orders/', label: 'Orders', hint: 'Accept, pack, ship and return', ok: true },
    { href: '/items/', label: 'Add a product or service', hint: 'Listings, variants and packs', ok: may('catalogue:manage') },
    { href: '/pricing/', label: 'Price lists', hint: 'Prices by place and buyer', ok: may('pricing:read') },
    { href: '/partners/', label: 'Partners', hint: 'Sellers, technicians and centres', ok: may('partners:read') },
    { href: '/stock/', label: 'Stock', hint: 'Locations and quantities', ok: may('inventory:read') || !me.staff },
    { href: '/people/', label: 'Add staff', hint: 'People, user IDs and roles', ok: may('identity:people:manage') },
    { href: '/places/', label: 'Places', hint: 'States, cities, areas, centres', ok: may('geography:read') },
    { href: '/settings/', label: 'Settings', hint: 'Business rules and switches', ok: may('settings:read') },
  ].filter((s) => s.ok);
  return (
    <>
      <div className="grid">
        <div className={open ? 'card stat attention' : 'card stat'}><span className="label">Things waiting for you</span><b>{todos.loading ? '…' : open}</b><span className="hint">{open ? 'See the to-do list below' : 'All clear'}</span></div>
        {may('geography:read') ? (
          <Link className="card stat" href="/places/"><span className="label">Places in your scope</span>
            <b>{places.filter((p) => levels.includes(p.level)).length}</b>
            <span className="hint">{levels.map((l) => `${places.filter((p) => p.level === l).length} ${l === 'city' ? 'cities' : l + 's'}`).join(' · ')}</span>
          </Link>
        ) : null}
        <Link className="card stat" href="/account/"><span className="label">Signed in as</span><b style={{ fontSize: '1.2rem' }}>{me.person.name}</b>
          <span className="hint">{me.assignments.length ? `${me.assignments.length} role${me.assignments.length > 1 ? 's' : ''}` : me.staff ? 'No staff role yet' : 'Partner or customer account'}{me.mfa.verified ? ' · authenticator on' : ''}</span>
        </Link>
      </div>
      <div className="split">
        <div className="card">
          <h2>To do</h2>
          {items.length === 0 ? <p className="empty">Nothing is waiting for you.</p> : (
            <div className="todo">{items.map((t) => (
              <Link key={t.label} href={t.href}><span>{t.label}</span><span className={t.count ? 'n' : 'n zero'}>{t.count ?? '—'}</span></Link>
            ))}</div>
          )}
        </div>
        <div className="card">
          <h2>Go to</h2>
          <div className="shortcuts">{shortcuts.map((s) => <Link key={s.href + s.label} href={s.href}><b>{s.label}</b><span>{s.hint}</span></Link>)}</div>
        </div>
      </div>
      <div className="card">
        <h2>Your access</h2>
        {me.assignments.length === 0 ? <p className="empty">You hold no staff roles. An administrator gives roles under People and access.</p> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Role</th><th>Level</th><th>Where</th><th>What it allows</th></tr></thead>
            <tbody>{me.assignments.map((a, i) => (
              <tr key={i}><td><b>{a.roleCode.replace(/_/g, ' ')}</b></td><td><Badge value={a.level} /></td><td>{placeName(a.scopeNodeId)}</td>
                <td><details><summary>{a.permissions.length} permissions</summary><div className="chips">{a.permissions.map((p) => <span className="chip" key={p}>{p}</span>)}</div></details></td></tr>
            ))}</tbody>
          </table></div>
        )}
        {may('geography:manage') && places.length <= 1 ? (
          <div className="notice">
            <b>Getting started.</b> Add your states, cities and areas under <Link href="/places/">Places</Link>, add staff under <Link href="/people/">People and access</Link>, then review the defaults under <Link href="/settings/">Settings</Link>.
          </div>
        ) : null}
      </div>
    </>
  );
}
