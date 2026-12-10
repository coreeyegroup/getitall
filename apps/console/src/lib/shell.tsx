/**
 * The console frame every signed-in screen sits in: session check, navigation by permission, global search, logout.
 *
 * Why it exists: each screen must only appear after login and the second factor, show only what the person may use,
 *   and offer the same search and navigation (blueprint, "console shell with global search").
 * Purpose: load /auth/me; send people without a session (or without the second factor) to the login screen; share
 *   who I am and the place names in scope with screens through `useConsole()`.
 * Must never: decide access on its own (the API decides; hiding a link is only convenience), or keep data after logout.
 * Dependencies: react, next/link, next/navigation, ./api, ./ui. Consumers: every screen except login.
 */
'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, holds, Problem, query, type Me, type Place } from './api';
import { ThemeSwitch } from './theme';
import { ErrorNote } from './ui';

interface ConsoleState {
  me: Me;
  places: Place[];
  placeName: (id: string | null | undefined) => string;
  reloadPlaces: () => void;
  pendingApprovals: number;
  reloadApprovals: () => void;
}

const ConsoleContext = createContext<ConsoleState | null>(null);

export function useConsole(): ConsoleState {
  const state = useContext(ConsoleContext);
  if (!state) throw new Error('useConsole outside Shell');
  return state;
}

interface NavItem { href: string; label: string; permission?: string; partnerOnly?: boolean; partnerToo?: boolean }

/**
 * Navigation in task groups (the way Shopify admin, Seller Central and Seller Hub group theirs), so a person finds a
 * screen by what they are doing instead of scanning one long list. A group with nothing the person may open is hidden.
 */
export const NAV: Array<{ title: string; items: NavItem[] }> = [
  { title: '', items: [{ href: '/', label: 'Home' }] },
  { title: 'Sell', items: [
    { href: '/orders/', label: 'Orders' },
    { href: '/shop/', label: 'Shop' },
    { href: '/quotes/', label: 'Quotes', permission: 'pricing:read' },
    { href: '/support/', label: 'Support inbox', permission: 'support:conversations:read' },
    { href: '/support/channels/', label: 'Support channels', permission: 'support:channels:manage' },
  ] },
  { title: 'Catalogue', items: [
    { href: '/items/', label: 'Products and services', permission: 'catalogue:read' },
    { href: '/catalogue/', label: 'Categories', permission: 'catalogue:read' },
    { href: '/brands/', label: 'Brands and skills', permission: 'catalogue:read' },
    { href: '/availability/', label: 'Availability by place', permission: 'catalogue:read' },
    { href: '/assortments/', label: 'Assortments', permission: 'catalogue:read' },
    { href: '/amc-templates/', label: 'AMC templates', permission: 'catalogue:read' },
    { href: '/imports/', label: 'Bulk import', permission: 'catalogue:import' },
  ] },
  { title: 'Pricing', items: [
    { href: '/pricing/', label: 'Price lists', permission: 'pricing:read' },
    { href: '/price-check/', label: 'Why this price?', permission: 'pricing:read' },
  ] },
  { title: 'Customers', items: [
    { href: '/accounts/', label: 'Business accounts', permission: 'accounts:read' },
    { href: '/groups/', label: 'Buyer groups', permission: 'accounts:read' },
  ] },
  { title: 'Partners and stock', items: [
    { href: '/partners/', label: 'Partners', permission: 'partners:read' },
    { href: '/partner-documents/', label: 'Expiring documents', permission: 'partners:read' },
    { href: '/partner-agreements/', label: 'Agreements', permission: 'partners:read' },
    { href: '/stock/', label: 'Stock', permission: 'inventory:read', partnerToo: true },
    { href: '/my-partner/', label: 'My partner business', partnerOnly: true },
  ] },
  { title: 'Platform', items: [
    { href: '/approvals/', label: 'Approvals', permission: 'approvals:read' },
    { href: '/people/', label: 'People and access', permission: 'identity:people:read' },
    { href: '/roles/', label: 'Departments and roles', permission: 'identity:roles:read' },
    { href: '/places/', label: 'Places', permission: 'geography:read' },
    { href: '/settings/', label: 'Settings', permission: 'settings:read' },
    { href: '/audit/', label: 'Audit log', permission: 'audit:read' },
    { href: '/academy/', label: 'Academy' },
  ] },
];

/** The navigation entry a path belongs to: the longest matching link, so /support/channels/ does not light up /support/. */
export function activeHref(pathname: string, hrefs: string[]): string | null {
  const path = pathname.endsWith('/') ? pathname : `${pathname}/`;
  let best: string | null = null;
  for (const href of hrefs) {
    const hit = href === '/' ? path === '/' : path.startsWith(href);
    if (hit && (!best || href.length > best.length)) best = href;
  }
  return best;
}

/** Pages reached from another page (not listed in the navigation) light up their parent. */
const PARENT: Record<string, string> = { '/item/': '/items/', '/checkout/': '/shop/', '/invoice/': '/orders/', '/account/': '/' };

export function Shell({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [places, setPlaces] = useState<Place[]>([]);
  const [pendingApprovals, setPending] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => { setMenuOpen(false); }, [pathname]);

  useEffect(() => {
    const toLogin = () => router.replace('/login/');
    window.addEventListener('getitall:logged-out', toLogin);
    window.addEventListener('getitall:mfa-required', toLogin);
    api.get<Me>('/auth/me').then((who) => {
      if ((who.mfa.required && !who.mfa.verified) || who.passwordChangeRequired) toLogin();
      else setMe(who);
    }, (problem) => (problem instanceof Problem && problem.status === 401 ? toLogin() : setError(problem)));
    return () => { window.removeEventListener('getitall:logged-out', toLogin); window.removeEventListener('getitall:mfa-required', toLogin); };
  }, [router]);

  const reloadPlaces = useCallback(() => {
    if (!holds(me, 'geography:read')) return;
    api.get<{ data: Place[] }>('/geography/nodes?limit=500').then((r) => setPlaces(r.data), () => undefined);
  }, [me]);
  const reloadApprovals = useCallback(() => {
    if (!holds(me, 'approvals:read')) return;
    api.get<{ data: unknown[] }>('/approvals?status=pending&limit=200').then((r) => setPending(r.data.length), () => undefined);
  }, [me]);
  useEffect(() => { reloadPlaces(); reloadApprovals(); }, [reloadPlaces, reloadApprovals]);

  const state = useMemo<ConsoleState | null>(() => {
    if (!me) return null;
    const byId = new Map(places.map((p) => [p.id, p]));
    const placeName = (id: string | null | undefined) => {
      if (!id) return 'Whole platform';
      const place = byId.get(id);
      return place ? `${place.name} (${place.level})` : id.slice(0, 8) + '…';
    };
    return { me, places, placeName, reloadPlaces, pendingApprovals, reloadApprovals };
  }, [me, places, pendingApprovals, reloadPlaces, reloadApprovals]);

  async function logout() {
    await api.post('/auth/logout').catch(() => undefined);
    router.replace('/login/');
  }

  if (error) return <main className="centre"><ErrorNote error={error} /></main>;
  if (!state) return <main className="centre"><p className="muted">Loading…</p></main>;

  const may = (item: NavItem) => (item.partnerOnly ? !me?.staff : !item.permission || holds(me, item.permission) || (!!item.partnerToo && !me?.staff));
  const sections = NAV.map((section) => ({ ...section, items: section.items.filter(may) })).filter((section) => section.items.length > 0);
  const flat = sections.flatMap((section) => section.items);
  const current = activeHref(PARENT[pathname.endsWith('/') ? pathname : `${pathname}/`] ?? pathname, flat.map((item) => item.href));
  const group = sections.find((section) => section.items.some((item) => item.href === current))?.title;
  const initials = state.me.person.name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0]!.toUpperCase()).join('');
  return (
    <ConsoleContext.Provider value={state}>
      <div className="frame">
        <header className="top">
          <button type="button" className="icon menu" onClick={() => setMenuOpen(!menuOpen)} aria-label="Menu" aria-expanded={menuOpen}>☰</button>
          <Link href="/" className="brand"><span className="mark">GI</span>GETITALL <small>console</small></Link>
          <Search />
          <UserMenu name={state.me.person.name} initials={initials} onLogout={logout} />
        </header>
        <aside className={menuOpen ? 'nav open' : 'nav'} aria-label="Console sections">
          <nav>
            {sections.map((section) => (
              <div className="section" key={section.title || 'home'}>
                {section.title ? <div className="section-title">{section.title}</div> : null}
                {section.items.map((item) => (
                  <Link key={item.href} href={item.href} className={item.href === current ? 'active' : ''} aria-current={item.href === current ? 'page' : undefined} onClick={() => setMenuOpen(false)}>
                    {item.label}
                    {item.href === '/approvals/' && pendingApprovals > 0 ? <span className="count" aria-label={`${pendingApprovals} waiting`}>{pendingApprovals}</span> : null}
                  </Link>
                ))}
              </div>
            ))}
          </nav>
        </aside>
        <div className={menuOpen ? 'scrim open' : 'scrim'} onClick={() => setMenuOpen(false)} aria-hidden="true" />
        <div className="body">
          <main className="content">
            <div className="page-head">
              <div>{group ? <div className="eyebrow">{group}</div> : null}<h1>{title}</h1></div>
              {actions ? <div className="actions">{actions}</div> : null}
            </div>
            <Suspense fallback={<p className="muted">Loading…</p>}>{children}</Suspense>
          </main>
        </div>
      </div>
    </ConsoleContext.Provider>
  );
}

/** Who is signed in, with the account screen and log out, behind one button (as in every leading admin console). */
function UserMenu({ name, initials, onLogout }: { name: string; initials: string; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', escape); };
  }, [open]);
  return (
    <div className="who" ref={box}>
      <button type="button" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} aria-label={`Account menu for ${name}`}>
        <span className="avatar" aria-hidden="true">{initials || '?'}</span><span className="name">{name}</span>
      </button>
      {open ? (
        <div className="menu-pop" role="menu">
          <div className="head"><b>{name}</b></div>
          <div className="theme-row"><span className="muted">Theme</span><ThemeSwitch /></div>
          <Link href="/account/" role="menuitem" onClick={() => setOpen(false)}>My account</Link>
          <button type="button" role="menuitem" onClick={onLogout}>Log out</button>
        </div>
      ) : null}
    </div>
  );
}

interface SearchResult {
  places: Array<{ id: string; level: string; code: string; name: string; status: string }>;
  people: Array<{ id: string; name: string; phone: string; status: string }>;
  roles: Array<{ id: string; code: string; name: string; departmentName: string }>;
  settings: Array<{ key: string; label: string; group: string }>;
  items?: Array<{ id: string; kind: string; code: string; name: string; status: string }>;
}

function Search() {
  const [q, setQ] = useState('');
  const [result, setResult] = useState<SearchResult | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    clearTimeout(timer.current);
    if (q.trim().length < 2) { setResult(null); return; }
    timer.current = setTimeout(() => {
      api.get<SearchResult>(`/search${query({ q: q.trim() })}`).then(setResult, (problem) => {
        // The search switch (feature.console_global_search) is off: hide the box instead of showing errors.
        if (problem instanceof Problem && problem.status === 404) setDisabled(true);
      });
    }, 250);
  }, [q]);

  if (disabled) return <div className="search" />;
  const total = result ? result.places.length + result.people.length + result.roles.length + result.settings.length + (result.items?.length ?? 0) : 0;
  return (
    <div className="search" onBlur={() => setTimeout(() => setOpen(false), 150)}>
      <input type="search" placeholder="Search places, people, roles, listings, settings" value={q} onFocus={() => setOpen(true)}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }} aria-label="Search" />
      {open && result ? (
        <div className="results">
          {total === 0 ? <p className="muted">Nothing found for “{result && q}”.</p> : null}
          {result.places.map((p) => <Link key={p.id} href={`/places/?id=${p.id}`}><b>{p.name}</b> <span className="muted">{p.level} · {p.code}</span></Link>)}
          {result.people.map((p) => <Link key={p.id} href={`/people/?id=${p.id}`}><b>{p.name}</b> <span className="muted">{p.phone}</span></Link>)}
          {result.roles.map((r) => <Link key={r.id} href={`/roles/?id=${r.id}`}><b>{r.name}</b> <span className="muted">role · {r.departmentName}</span></Link>)}
          {result.items?.map((i) => <Link key={i.id} href={`/item/?id=${i.id}`}><b>{i.name}</b> <span className="muted">{i.kind} · {i.status} · {i.code}</span></Link>)}
          {result.settings.map((s) => <Link key={s.key} href={`/settings/?key=${encodeURIComponent(s.key)}`}><b>{s.label}</b> <span className="muted">setting · {s.group}</span></Link>)}
        </div>
      ) : null}
    </div>
  );
}

/** A select of places in scope (plus "Whole platform" when allowed), for scope pickers. */
export function PlacePicker({ value, onChange, allowPlatform = true, levels, id }: { value: string | null; onChange: (id: string | null) => void; allowPlatform?: boolean; levels?: string[]; id?: string }) {
  const { places } = useConsole();
  const order = ['country', 'state', 'city', 'area', 'centre'];
  const byId = new Map(places.map((p) => [p.id, p]));
  const label = (p: Place) => p.path.map((step) => byId.get(step)?.name ?? '…').slice(-3).join(' › '); // path includes the place itself
  const options = places.filter((p) => !levels || levels.includes(p.level)).sort((a, b) => label(a).localeCompare(label(b)) || order.indexOf(a.level) - order.indexOf(b.level));
  return (
    <select id={id} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      {allowPlatform ? <option value="">Whole platform</option> : <option value="">Choose a place…</option>}
      {options.map((p) => <option key={p.id} value={p.id}>{label(p)} ({p.level})</option>)}
    </select>
  );
}
