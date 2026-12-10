# Get It All — Gap register

Gap IDs (`G-nn`) are permanent. Work items (`MW-n`) name the release that worked on them. Status: **open**,
**partly closed**, **closed**. Evidence points to tests.

## Gaps

| ID | Gap (found in the 0.8.0 review) | Status | Evidence / next step |
|---|---|---|---|
| G-01 | No categories, variants or SKUs; a product is one listing. | **closed** (0.9.0) | Category tree, product masters, SKUs, city offers, browse filter, variant links. `commerce.test.mjs` › catalogue. Next: attributes for search and filters (G-12). |
| G-02 | Commission hard-coded at 10% in three places. | **closed** (0.9.0) | Governed rules, snapshots per line/booking/sale. `commerce.test.mjs` › commission. |
| G-03 | Order, payment and booking state mixed in one column. | **partly closed** (0.11.0) | 0.9.0 separated payments. 0.11.0 adds fulfilment records (acceptance, packing, promise times, events) and visit records (per visit provider, times, outcome, lateness) that answer the fulfilment and visit questions (DEC-14, DEC-16). The legacy `state` still drives the workflow for rollback compatibility; retire it as writer when 0.10 rollback is no longer needed. `fulfilment.test.mjs`. |
| G-04 | Each service time slot is stored as a listing row. | **closed for customers** (0.11.0) | Providers publish windows; customers browse packages and pick a time; the appointment row is created at booking (DEC-15). The listing row behind an appointment remains internally for bookings and rollback. `fulfilment.test.mjs` › availability. |
| G-05 | No tax (GST), invoices or credit notes. | **partly closed** (0.13.0) | Tax rules per category, tax invoices and bills of supply, credit notes, commission invoices and payout statements (DEC-19–21); three invoice models selectable per city and category (0.16.0, DEC-26). `taxes.test.mjs`, `invoice-models.test.mjs`. Next: CA review of codes, rates and layouts; withhold TCS/TDS/s.9(5) GST from payouts (stage 4); B2B invoices with the buyer's GSTIN; e-invoicing (IRN) above the turnover threshold; GSTR-1/GSTR-8 exports; legacy pre-0.9 sales are not invoiced. |
| G-06 | No seller or professional self-onboarding (KYC, bank details, documents). | **partly closed** (0.12.0) | Partner staff enter business details, PAN, GST, bank account and documents at `/partner`; city operators verify each part against an accepted document at `/partner-review`; first approval waits for verification (DEC-17); payouts hold after a bank change (DEC-18). `partners.test.mjs`. Next: account creation still by a platform admin (invite-only pilot); automated PAN/GSTIN/bank checks; per-person background checks for professionals (after O-4); document retention rules (DPDP); back up `documents/` with the database. |
| G-07 | No real payments or split settlement. | **partly closed** (0.15.0, sandbox) | Every provider behind one contract, routing per city and category, safe failover, signed idempotent webhooks, split instructions, statutory withholding, daily reconciliation (DEC-23–25). `gateways.test.mjs`. Next: certify each adapter in the provider's sandbox; live credentials and mode (owner approval); refunds through the provider; break resolution; public webhook ingress. |
| G-08 | Mixed product + service cart, multi-seller cart. | open | After O-1. Payment model already supports several charges. |
| G-09 | Schema applied by table-existence checks; no record of which file ran. | **closed** (0.9.0) | `migrate.mjs` ledger with SHA-256. `commerce.test.mjs` › migration ledger. |
| G-10 | No engineering rulebook, decision or gap register, release check. | **closed** (0.9.0) | `AGENTS.md`, `docs/DECISIONS.md`, this file, `ops/release-check.mjs` in CI. |
| G-11 | Packaging listed every file by hand; a new module could ship missing. | **closed** (0.9.0) | `ops/package.sh` ships every non-test root module and every migration, and syntax-checks each. |
| G-12 | Search, product attributes and filters beyond category. | **partly closed** (0.10.0) | Word search over name, description, brand and category (DEC-13), `marketplace.test.mjs` › search. Next: attributes and filters; FTS5 when the trigger in DEC-13 fires. |
| G-13 | Inventory is one number per listing (no locations or reservations ledger). | **partly closed** (0.14.0) | Locations per distributor and city, append-only stock ledger, ship from a location, promised vs for sale, unexplained changes surfaced (DEC-22). `inventory.test.mjs`. Next: per-location reservations at checkout, nearest-location routing, batches and expiry, cycle-count schedules. |

## Stages

| Stage | Scope | State |
|---|---|---|
| 1 · Commerce foundation (0.9.0) | Migration ledger; catalogue (categories, products, SKUs, offers); configurable commission; payment aggregate and separated statuses; COREI-style governance and release check. | **delivered** |
| 2a · Suppliers, search, settings (0.10.0) | Supplier role and authorised multi-distributor offers (DEC-10, DEC-11); search (G-12 partly); admin settings screen (DEC-12). | **delivered** |
| 2b · Fulfilment and availability (0.11.0) | Fulfilment and visit records, availability windows, service levels, control tower (G-03 partly, G-04; DEC-14–16). | **delivered** |
| 3a · Partner onboarding (0.12.0) | Business profile, PAN/GSTIN, bank account, documents, verification, payout hold (G-06 partly; DEC-17, DEC-18). | **delivered** |
| 3b · Tax and invoices (0.13.0) | GST rules, invoices, credit notes, commission invoices, payout statements (G-05 partly; DEC-19–21). | **delivered** (O-3 on the recommended default) |
| 3c · Inventory locations (0.14.0) | Stock by location, append-only stock ledger, promised units, ship from a location (G-13 partly; DEC-22). | **delivered** |
| 4 · Real money (0.15.0) | Every provider behind one contract, routing and failover, webhooks, split settlement with withholding, reconciliation (G-07 partly; DEC-23–25). | **delivered in sandbox**; live needs owner approval |

## Owner decisions still open

| ID | Question | Default used now |
|---|---|---|
| O-1 | Mixed product and service cart? Multi-seller cart? | Separate checkouts, one seller per cart (DEC-9). |
| O-8 | Supplier vs distributor model. | **Decided 5 Dec 2026** with the blueprint: DEC-10, DEC-11. |
| O-2 | Payment aggregator with split settlement (Razorpay Route, Cashfree Easy Split, PayU, other)? | **Decided 6 Dec 2026**: all of them, selectable per city and category (DEC-23). |
| O-3 | Which legal entity issues invoices (marketplace or seller), and for services? | **Decided 6 Dec 2026**: all three models, selectable per city and category; default GST law per line (DEC-26). |
| O-4 | How service professionals are classified (employee, contractor, partner business). | Partner organisation per provider, as in 0.8.0. |
| O-5 | Launch city and first categories. | Synthetic Bengaluru/Mysuru and seeded categories; all configurable. |
| O-6 | SQLite or PostgreSQL for production. | SQLite with a practical path to PostgreSQL (DEC-3). |
| O-7 | Repository visibility (public or private). | Unchanged. |

## Work items

| ID | Release | Work |
|---|---|---|
| MW-1 | 0.9.0 | Stage 1 commerce foundation and COREI-style governance (G-01, G-02, G-03 partly, G-09, G-10, G-11). |
| MW-3 | 0.11.0 | Stage 2b: fulfilment records, visit records, availability windows, service levels, control tower. |
| MW-4 | 0.12.0 | Stage 3a: partner onboarding and verification, payout hold after a bank change. |
| MW-5 | 0.13.0 | Stage 3b: GST rules, invoices, credit notes, commission invoices, payout statements. |
| MW-6 | 0.14.0 | Stage 3c: stock locations, stock ledger, ship from a location. |
| MW-8 | 0.16.0 | Invoice models selectable per city and category: GST law per line, platform as agent, platform as reseller. |
| MW-7 | 0.15.0 | Stage 4: every payment provider behind one contract, routing, failover, webhooks, split settlement, reconciliation. |
| MW-9 | 0.17.0 | Rebuild opened: requirements, blueprint, multi-AI build process, CODEOWNERS, templates, release tags (DEC-27). |
| MW-10 | 0.18.0 | Build Phase 0, engineering half: monorepo, API and worker skeleton, migrations, platform CI, deploy and rollback beside the 0.16 build, ADRs D-6 to D-9, data model, API contract, threat model (DEC-28). Design system, wireframes and engine spike remain (`docs/rebuild/PHASE0.md`). |
| MW-11 | 0.19.0 | Build Phase 1 back end: login codes, sessions, staff authenticator, departments, roles, scoped permissions, maker-checker, geography tree, settings engine, feature switches, audit log, messaging adapter, search, server admin commands (DEC-29). Console screens next (`docs/rebuild/PHASE1.md`). |
| MW-12 | 0.20.0 | Build Phase 1 console: login with phone code and authenticator, places, people and access, departments and roles, settings centre, approvals, audit log, global search; cookie session, CSP; browser test of the exit gate; `platform restart` and clearer `platform status` (DEC-30). Phase 1 complete in code (`docs/rebuild/PHASE1.md`). |
| MW-13 | 0.20.1 | Console on a domain: `./getitall platform domain HOST` publishes the platform through Caddy beside the 0.16 sites (DEC-31); pre-migration backups work with any database password. |
| MW-16 | 0.23.0 | Phase 2 pricing and buyers: price lists by buyer and place, volume breaks, rules, history, quotes, "why this price"; business and institution accounts, sites, GSTINs, people, agreements, buyer groups (DEC-34). |
| MW-17 | 0.24.0 | Phase 2 partners: five partner types, verification by part, sealed bank accounts and payout hold, agreements and acceptance, documents with expiry, categories, coverage, offers with seller price lists and ranking, fourth availability switch, partner workspace (DEC-35). |
| MW-19 | 0.26.0 | Phase 3 stock and cart: stock locations, append-only stock ledger and levels, reservations, second-person write-offs, shop search and product pages by place, cart priced by the resolver and split by seller (DEC-37). |
| MW-18 | 0.25.0 | Phase 2 complete: academy (modules, tests, attempts, skill grants) and skill gating of service offers, bulk product import with dry run, all-or-nothing apply and revert, assortments limiting institutional buying, AMC templates, console pages, Phase 2 exit test (DEC-36). |
| MW-27 | 0.33.0 | Console density pass: 16 px text, bold 15 px labels, tighter spacing, labels beside fields in one-column forms, flat bordered cards, phone tables (DEC-45). |
| MW-26 | 0.32.0 | Console second visual pass: 15 px type scale, 4 px spacing grid, one control height, alignment fixes, phone tables, and light, dark and system themes (DEC-44). |
| MW-25 | 0.31.0 | Console redesign after a page-by-page browser audit: grouped navigation, top bar with account menu, home to-do list with deep links, orders default view for staff, invoice and empty-checkout dead ends, cart remove, settings jump links, new visual system, phone layout (DEC-43). |
| MW-24 | 0.30.0 | Support channels page (add, change, test, connect webhook, switch, delete WhatsApp and Telegram; keys encrypted) and sole-administrator decisions on approvals and partner verification (DEC-42). |
| MW-23 | 0.29.0 | WhatsApp and Telegram customer support: channel adapters, signed webhooks stored once, durable job queue, contact linking by phone and one-time code, bot menu for orders and returns, handoff queues with desk hours and grievance clock, support inbox, optional AI agent, consent and retention (DEC-41; `docs/rebuild/SUPPORT.md`). |
| MW-22 | 0.28.0 | Phase 3 complete: seller order flow (accept, reject, pack, dispatch), courier adapter (manual, sandbox) and tracking, GST invoices and credit notes, returns, refunds through the gateway or bank transfer with a second person above a limit, Phase 3 exit test (DEC-40). |
| MW-21 | 0.27.0 | Phase 3 checkout, payments and orders: one order per seller under one payment, stock held while paying and expiry, Razorpay, Cashfree and sandbox behind one adapter with fallback, signed webhooks stored once, COD per place, money ledger, order history, cancellation (DEC-39). |
| MW-20 | 0.25.1 | Second domain: `./getitall alias add|remove|list` serves the public site on more domains (full copies, same server and database) through the existing Caddy block (DEC-38); owner steps in `docs/second-domain.md`. |
| MW-15 | 0.22.0 | Phase 2 catalogue: categories, attributes, brands, skills, products and services with draft and review, variants and packs, availability by place; authenticator optional; `admin setting` (DEC-33). |
| MW-14 | 0.21.0 | User ID and password login as the main method, login methods as settings, password change and administrator reset, `admin set-login` (DEC-32). |
| MW-2 | 0.10.0 | Stage 2a: blueprint in `docs/BLUEPRINT.md`, suppliers and authorised distributors, search (G-12 partly), platform settings. |
