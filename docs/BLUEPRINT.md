# Get It All — Project blueprint (approved 5 Dec 2026)

This is the repository copy of the approved blueprint. The living, editable version (with the full benchmark table,
compliance flags and roadmap diagram) is the Claude Doc "Get It All — Complete project blueprint". When the two
differ, record the change as a decision in `docs/DECISIONS.md` and update both.

## Summary

Get It All is one marketplace where city customers buy products from local distributors and book home services from
verified professionals. Core Eye runs the platform: discovery, checkout, dispatch, money, support and trust. Launch is
one city with about 3–5 distributors, 5–10 service professionals and 50–200 invited customers; the same design grows to
many cities and thousands of partners without a rewrite.

Every capability is in one of four states: **Exists** (shipped), **Pilot** (needed before real customers), **Scale**
(needed beyond one city), **Option** (kept open, built when demand proves it). Nothing is removed to make the first
release simpler; the first release turns fewer things on.

**The unseen core.** The platform wins or loses on four things customers never see: whether a promised delivery or
visit happens; whether money reaches the right party, including after refunds and reversals; whether the next person
to act is always clear when something goes wrong; and whether a bad partner can be stopped before harm repeats.

## Roles

| Role | Who | What they do | Pilot size | Since |
|---|---|---|---|---|
| Customer | Households and small businesses | Browse, search, buy, book, pay, track, return, raise issues | 50–200 invited | 0.1.0 |
| Supplier | Brands, manufacturers, importers, wholesalers | Product master (product, SKUs, brand, category), authorise distributors, see sell-through | 2–5 | **0.10.0** |
| Distributor | Local stockist, the seller of record (code role `seller`) | City offers (price, stock), packing, delivery, returns, payouts | 3–5 | 0.1.0 (as seller) |
| Service provider | Individual professional or service company | Profile, availability, accept jobs, arrive, complete with evidence, extras | 5–10 | 0.1.0 |
| City operations | Core Eye staff for one city | Approve partners, assign jobs, handle exceptions, open or pause the city | 1–2 | 0.1.0 |
| Finance | Core Eye finance (maker plus checker) | Commission rules, refunds, payouts, reconciliation; later invoices and tax | 2 | 0.1.0 |
| Trust and safety | Core Eye reviewer | Safety holds, suspensions, disputes | 1 | 0.6.0 |
| Platform admin | Core Eye owner / admin | People and roles, organisations, categories, cities, settings, audit | 1–2 | **0.10.0** (`/settings`) |
| Developer | Engineers and AI agents | Build, test, release, operate; no marketplace access in production | — | `AGENTS.md` |

**Supplier vs distributor (O-8, approved).** A supplier owns the product: brand, specification, SKUs. A distributor is
the local business that holds stock in the city and sells to the customer at its own price. One supplier product can
be offered by several distributors in one city (one offer per distributor per SKU), but only by distributors the
supplier has authorised. An organisation may hold both capabilities.

## Journeys

- **Product order** (customer → distributor): browse or search → variant → cart and 10-minute hold → payment
  (simulated) → pack, ship, deliver with proof → return or case → maker-checker payout and reconciliation. Exists.
- **Service booking** (customer → provider): package and slot → payment hold → operations assigns → arrive, complete
  with evidence, extras with consent → no-show, rework, safety hold, refund → payout. Exists.
- **Supply** (supplier → distributor): supplier publishes product and SKUs → authorises distributors → distributor
  offers a SKU in its city with price and stock → supplier sees offers, stock and units sold. **Exists from 0.10.0.**
  Purchase orders and goods received between supplier and distributor are a Scale item.
- **Partner onboarding**: admin creates the organisation and person and gives the role (0.10.0) → partner submits the
  application → city operator approves → partner goes live. Self-signup, KYC and bank verification are Pilot items.

Every permission is scoped by role, city and organisation (`grant_scope`, `supplier_member`, `platform_admin`), so a
new city or partner is data, not code.

## Front ends and dashboards

Four front ends on one backend and one versioned JSON API (`/api/v1`): customer web, customer mobile app (Expo),
partner workspace (supplier, distributor, provider) and the Core Eye console (operations, finance, trust, admin).
Server-rendered HTML stays for console and partner web; the customer web adds progressive enhancement and only takes a
framework if search-engine pages demand it. All front ends target WCAG 2.2 AA. Each dashboard opens on what needs
action now.

## Backend

One modular application (DEC-2): one deployable, separate domain modules, one writing module per table. Background
work uses a durable job table in the same database instead of a broker. Module map and owners: `docs/ARCHITECTURE.md`.
Rules for every module: integer minor units and basis points; idempotent commands keyed by a client UUID; a state
change and its audit row in one transaction; additive, rollback-safe migrations (DEC-4).

## Infrastructure and tools

Pilot: one Ubuntu server, systemd, Caddy, Node.js 24 (`node:http`, `node:sqlite`), SQLite in WAL mode with online
backups, immutable releases with automatic rollback, Cloudflare in front and Cloudflare Access for staff. Scale
replaces parts in place: PostgreSQL (DEC-3 triggers), two application servers plus a worker, S3-compatible object
storage, metrics and log search. Excluded by rule: Docker, Kubernetes, Kafka, Redis.

## Money, tax and compliance

Core Eye should never hold customer money itself: a licensed aggregator with split settlement pays partners directly
(O-2, decided: every provider stays selectable, DEC-23; a self-managed escrow needs RBI authorisation). Flags to confirm with a chartered accountant and a lawyer before launch: GST on goods (distributor as seller of
record), GST TCS as e-commerce operator, section 194-O TDS, GST on certain marketplace services, Consumer Protection
(E-Commerce) Rules 2020, DPDP Act 2023, RBI payment aggregator rules, gig-worker social security, category licences.

## Scale path

| Level | Footprint | Trigger to move up |
|---|---|---|
| 1 · Pilot | 1 city, 3–5 distributors, 5–10 providers, 50–200 customers | 4 weeks ≥95% on time, zero unreconciled payouts, support ≤15 min |
| 2 · City launch | 20–50 distributors, 50–150 providers, thousands of customers | Load near single-server limit, or a second city approved |
| 3 · Multi-city | 3–10 cities, hundreds of partners; PostgreSQL, two app servers | Ops cost per order rising faster than volume |
| 4 · Platform | 10+ cities, B2B buyers, supplier purchase orders, partner APIs | Board decision |

## Roadmap

| Stage | Release | Scope | Status |
|---|---|---|---|
| 1 · Commerce foundation | 0.9.0 | Catalogue, commission, payments, migration ledger, governance | done |
| 2a · Suppliers, search, settings | 0.10.0 | Supplier role, multi-distributor offers, search, admin settings | done |
| 2b · Fulfilment and availability | 0.11.0 | Fulfilment and visit records (G-03); availability windows replace browsing slot listings (G-04); service levels and control tower | done |
| 3a · Partner onboarding | 0.12.0 | Self-onboarding with KYC, bank account and documents; operator verification; payout hold after a bank change | done |
| 3b · Tax and invoices | 0.13.0 | GST rules, invoices, credit notes, commission invoices, payout statements (O-3 on the recommended default) | done |
| 3c · Inventory locations | 0.14.0 | Stock by location, append-only stock ledger, promised units, ship from a location (G-13 partly) | done |
| 4 · Real payments | 0.15.0 | Every provider behind one contract (DEC-23), routing and safe failover, signed idempotent webhooks, split settlement with withholding, daily reconciliation | done in sandbox |
| 4b · Invoice models | 0.16.0 | GST law per line, platform as agent, platform as reseller; selectable per city and category (O-3, DEC-26) | done |
| Pilot gate | — | Full pilot-day drills; CA and lawyer sign-off | owner |

Stage 2 acceptance: two distributors offer the same supplier SKU in one city (0.10.0); search finds a product by name,
brand or category (0.10.0); order and booking status come from fulfilment and visit records, and a slot is no longer a
listing (0.11.0); rolling back to the previous release still works (every release).

Owner decisions still open: `docs/GAP_REGISTER.md` › Owner decisions.
