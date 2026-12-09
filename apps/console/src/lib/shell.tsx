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

const NAV: Array<{ href: string; label: string; permission?: string; partnerOnly?: boolean; partnerToo?: boolean }> = [
  { href: '/', label: 'Home' },
  { href: '/shop/', label: 'Shop' },
  { href: '/orders/', label: 'Orders' },
  { href: '/places/', label: 'Places', permission: 'geography:read' },
  { href: '/people/', label: 'People and access', permission: 'identity:people:read' },
  { href: '/roles/', label: 'Departments and roles', permission: 'identity:roles:read' },
  { href: '/catalogue/', label: 'Catalogue categories', permission: 'catalogue:read' },
  { href: '/items/', label: 'Products and services', permission: 'catalogue:read' },
  { href: '/availability/', label: 'Availability by place', permission: 'catalogue:read' },
  { href: '/brands/', label: 'Brands and skills', permission: 'catalogue:read' },
  { href: '/assortments/', label: 'Assortments', permission: 'catalogue:read' },
  { href: '/amc-templates/', label: 'AMC templates', permission: 'catalogue:read' },
  { href: '/imports/', label: 'Bulk import', permission: 'catalogue:import' },
  { href: '/pricing/', label: 'Price lists', permission: 'pricing:read' },
  { href: '/price-check/', label: 'Why this price?', permission: 'pricing:read' },
  { href: '/quotes/', label: 'Quotes', permission: 'pricing:read' },
  { href: '/accounts/', label: 'Business and institution accounts', permission: 'accounts:read' },
  { href: '/groups/', label: 'Buyer groups', permission: 'accounts:read' },
  { href: '/stock/', label: 'Stock', permission: 'inventory:read', partnerToo: true },
  { href: '/partners/', label: 'Partners', permission: 'partners:read' },
  { href: '/partner-documents/', label: 'Expiring partner documents', permission: 'partners:read' },
  { href: '/partner-agreements/', label: 'Partner agreements', permission: 'partners:read' },
  { href: '/my-partner/', label: 'My partner business', partnerOnly: true },
  { href: '/support/', label: 'Support inbox', permission: 'support:conversations:read' },
  { href: '/support/channels/', label: 'Support channels', permission: 'support:channels:manage' },
  { href: '/academy/', label: 'Academy' },
  { href: '/settings/', label: 'Settings', permission: 'settings:read' },
  { href: '/approvals/', label: 'Approvals', permission: 'approvals:read' },
  { href: '/audit/', label: 'Audit log', permission: 'audit:read' },
];

export function Shell({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [places, setPlaces] = useState<Place[]>([]);
  const [pendingApprovals, setPending] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);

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

  const visible = NAV.filter((item) => (item.partnerOnly ? !me?.staff : !item.permission || holds(me, item.permission) || (!!item.partnerToo && !me?.staff)));
  return (
    <ConsoleContext.Provider value={state}>
      <div className="frame">
        <aside className={menuOpen ? 'nav open' : 'nav'}>
          <div className="brand">GETITALL <span>console</span></div>
          <nav>
            {visible.map((item) => (
              <Link key={item.href} href={item.href} className={pathname === item.href || (item.href !== '/' && pathname.startsWith(item.href)) ? 'active' : ''} onClick={() => setMenuOpen(false)}>
                {item.label}
                {item.href === '/approvals/' && pendingApprovals > 0 ? <span className="count">{pendingApprovals}</span> : null}
              </Link>
            ))}
          </nav>
        </aside>
        <div className="body">
          <header className="top">
            <button type="button" className="ghost menu" onClick={() => setMenuOpen(!menuOpen)} aria-label="Menu">☰</button>
            <Search />
            <div className="who">
              <span>{state.me.person.name}</span>
              <Link href="/account/">Change password</Link>
              <button type="button" className="ghost" onClick={logout}>Log out</button>
            </div>
          </header>
          <main className="content">
            <div className="page-head"><h1>{title}</h1>{actions ? <div className="actions">{actions}</div> : null}</div>
            <Suspense fallback={<p className="muted">Loading…</p>}>{children}</Suspense>
          </main>
        </div>
      </div>
    </ConsoleContext.Provider>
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
