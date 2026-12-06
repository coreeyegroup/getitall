# GETITALL Re-architecture: Master Requirements & Instruction Prompt

6 Dec 2026 · Core Eye Group · Repository copy of the live document: https://claude.ai/artifact/FkTzpNJvaKiRjjhxFuabYV

## How to use this document

GETITALL will be rebuilt from scratch as one institutional-grade commerce platform that sells products (like Amazon and Flipkart) and books home and local services (like Urban Company), across many states, cities, areas and centres. This document is the requirement set only. No stack, vendor or architecture is decided here; every choice is listed as options with a recommended default, and the owner decides in Stage 2.

Three stages, in order:

1. **Requirements (this document).** Complete, reviewed, signed off by the owner.
2. **Decisions.** One decision record per open choice in section "Decisions to make before building", each with the options kept open and why.
3. **Build.** Only after 1 and 2, in thin vertical slices that each work end to end.

Capability states used throughout: **Core** (needed for the first real city), **Scale** (needed for multi-city growth), **Option** (designed for, switched on later by a setting, never removed).

### Master instruction prompt

Give this prompt, together with this document, to any architect, engineering team or AI coding agent that works on GETITALL.

> You are building GETITALL, an institutional, professional-grade commerce management system owned by Core Eye Group. It runs two businesses on one platform: (1) product commerce, where customers buy goods from suppliers and local distributors, and (2) service commerce, where customers book verified service professionals at home or at a centre.
>
> Rules you must follow:
>
> 1. Read the whole requirements document before designing anything. Every section is a requirement unless marked Option.
> 2. Geography is data, not code. The hierarchy is Country > State > City > Area (zone/pincode cluster) > Centre (store, dark store, warehouse, service hub). Every product, service, price, partner, stock unit, staff member and setting can be scoped to any level, and the most specific scope wins.
> 3. Each area switches each category, service and product on or off independently. Nothing assumes that every area offers everything.
> 4. Access is role-based and scope-based: a person holds one or more roles, each limited to a department, a geography scope and, for partners, an organisation. No screen, API or report bypasses this.
> 5. Every department owns its data. Other departments read it through defined interfaces; only the owner writes it. Follow the entity map.
> 6. Money is integer minor units, every money and stock change is an append-only ledger entry, and every sensitive action is audited with who, what, when, where and why. Money movements and permission changes need a maker and a different checker.
> 7. Keep options open. Payment gateways, logistics partners, SMS/email/WhatsApp providers, maps, search and storage sit behind adapters, so a provider can be added or swapped without changing business logic. Never remove a capability to simplify; switch it off by setting.
> 8. Keep it simple. Prefer one well-structured modular application, managed open-source components and boring proven technology. Add infrastructure only when a measured trigger is reached.
> 9. Build in thin vertical slices that work end to end, with automated tests, before widening. Each slice is deployable and reversible.
> 10. Security, privacy (India DPDP Act 2023), accessibility (WCAG 2.2 AA) and Indian commerce law (Consumer Protection E-Commerce Rules 2020, GST, TCS/TDS) are acceptance criteria, not afterthoughts.
> 11. When a requirement is unclear, record the assumption, choose the reversible option, and flag it for the owner. Never silently narrow scope.
>
> Your first output is a design that maps every requirement in this document to a module, a data owner and an acceptance test, plus a list of decisions you need from the owner.

## Core concept

GETITALL is one customer app and one operating system for Core Eye: customers buy products and book services in the same account, while suppliers, distributors, service providers and Core Eye departments each run their part from their own workspace.

| Business line | Customer promise | Who fulfils | Comparable |
| --- | --- | --- | --- |
| Product commerce (scheduled) | Wide range, delivered in 1 to 5 days | Distributor or Core Eye warehouse, courier or own riders | Amazon, Flipkart |
| Product commerce (quick) | Daily essentials in 10 to 60 minutes | Dark store or local shop in the customer's area | Flipkart Minutes, Amazon Now, Blinkit, Zepto |
| Home services | Verified professional at home, fixed price, at a chosen slot | Individual professional or service company | Urban Company |
| Centre services | Visit a centre (salon, repair counter, clinic, service hub) | Centre staff | Urban Company salons, service centres |
| Product plus service | Buy a product and book its installation or repair | Distributor plus provider | Amazon and Flipkart installation, Urban Company Native |
| B2B supply (Option) | Bulk and repeat orders for shops and businesses | Supplier or distributor | Flipkart Wholesale, Udaan |

**The unseen core.** Customers judge GETITALL on the visible app, but the business succeeds or fails on four things underneath: whether the promise shown (price, stock, slot, delivery time) is true for that exact area at that moment; whether every rupee reaches the right party after refunds, cancellations and taxes; whether every exception has one named owner with a deadline; and whether a bad partner can be stopped before harm repeats.

### Lessons from GETITALL 0.9 to 0.16

The current build (repository `coreeyegroup/getitall`) has useful business rules worth keeping as requirements: maker-checker finance, commission rules per city and category, supplier-authorised distributors, stock ledger, partner KYC with a payout hold after a bank change, GST invoice models and payment gateway routing. Its weaknesses come from how it was built, not from what it knows.

| What made it weak | Requirement for the rebuild |
| --- | --- |
| Built in small stages on top of a pilot; every change had to stay rollback-compatible with older releases, so old columns and workflows still drive behaviour | Design the full domain model first, then build. No legacy compatibility debt on day one |
| Geography stops at city; no state, area or centre level, and no per-area service switches | Five-level geography with per-area availability (section on operations) |
| Roles are a short fixed list; no departments, no permission matrix | Department-based roles with a configurable permission matrix |
| About 50 flat files, server-rendered HTML without a component system | Clear module boundaries and a real design system for web and mobile |
| Zero-dependency rule (no framework, SQLite, no Docker) kept it small but pushed hand-built infrastructure | Use proven managed components where they save effort; keep the count small |
| Separate checkouts; single-seller cart | Unified cart across products, services and sellers (Core) |

Source: `docs/BLUEPRINT.md`, `docs/DECISIONS.md` and `docs/GAP_REGISTER.md` in the repository, read on 6 Dec 2026.

## Benchmark of leading platforms

The leaders win on operating discipline more than on features: Urban Company on partner quality and area density, Amazon on fulfilment choice and seller tooling, quick-commerce players on area-level dark stores. GETITALL should copy those disciplines and leave out what needs their scale.

| Reference | What it does exceptionally well | How it achieves it | Evidence | Adopt, adapt or leave out for GETITALL |
| --- | --- | --- | --- | --- |
| [Urban Company](https://nsearchives.nseindia.com/corporate/URBANCO_23012026153501_UC_Shareholders_Letter_23012026.pdf) | Consistent quality of home services at scale (average rating 4.79/5) | Background checks, 300+ trainers and training centres, standard tools and kits, partner insurance, fixed prices per package; densifies each micro-market so the service radius shrinks from 3 to 6 km to 1 to 2 km | Company shareholder letter, Jan 2026 (company claim); 60+ categories, 51 cities, 500+ micro-geographies, about 59,000 monthly active partners | **Adopt**: partner training and certification records, package-based fixed pricing, micro-market (area) operations, partner ratings and quality scores. **Adapt**: training can be partner-led at first. **Leave out**: own product brand until scale |
| [Amazon India](https://sell.amazon.in/shipping-and-fulfillment) | Seller choice of fulfilment and deep seller tooling | Three fulfilment modes: Amazon warehouse (FBA), seller-packed with Amazon pickup (Easy Ship), seller ships itself (Self-Ship); seller central with fees, ads, reports, performance scores | Amazon seller site (observed) | **Adopt**: fulfilment mode per offer (platform warehouse, platform pickup, self-ship), seller performance scores, A-to-z style guarantee and claims. **Leave out**: own ad network until scale (Option) |
| Flipkart and [Flipkart Minutes](https://techcrunch.com/2026/08/22/two-years-after-launch-walmarts-flipkart-is-closing-in-on-indias-quick-commerce-leaders/) | Running scheduled and 10-minute commerce from one customer base | About 1,020 to 1,050 micro-fulfilment centres by Aug 2026, average delivery about 11 minutes, reuses the main app's customers | TechCrunch, Aug 2026 (reported) | **Adopt**: one app with two delivery promises chosen by the customer's area. **Adapt**: start quick delivery from partner shops, not owned dark stores |
| [Amazon Now](https://techcrunch.com/2026/08/22/two-years-after-launch-walmarts-flipkart-is-closing-in-on-indias-quick-commerce-leaders/) | Fast expansion of quick commerce on an existing marketplace | Plans 300+ cities and 1,000+ micro-fulfilment centres | Reported, Aug 2026 | **Adopt**: centre as a first-class entity that can be switched on per area |
| Blinkit, Zepto, Swiggy Instamart | Area-level assortment and dispatch in minutes | Each dark store serves a small polygon; assortment, price and stock are set per store; riders batched per store | Public reporting (inference on internals) | **Adopt**: service area as a polygon or pincode list mapped to a centre; per-centre assortment |
| [ONDC](https://ondc.org/pages/ecosystem-participants.html) | Open network for Indian digital commerce | Buyer apps, seller apps, gateways and technology providers interoperate on open protocols | ONDC site (observed) | **Option**: keep the catalogue and order model ONDC-compatible so GETITALL can list on or buy from the network later |
| Shopify (admin) | Simple merchant admin with fine-grained staff permissions | Permission checkboxes per staff member, app ecosystem, clean settings structure | Public product (observed by many; not re-verified here) | **Adopt**: settings structure and per-staff permission toggles. **Leave out**: third-party app store until partners ask |
| Meesho | Low-cost commerce for smaller towns and first-time sellers | Zero-commission model, simple seller onboarding, value pricing | Public reporting | **Adapt**: very simple partner onboarding and vernacular support for tier-2 and tier-3 partners |

**Where even the leaders leave a gap (hypotheses to test).**

- **One account for products and services.** Amazon and Flipkart treat services as an add-on; Urban Company sells few products. A combined cart (buy an AC, book its installation in the same checkout) is underserved. Test: share of orders that attach a service in the first city.
- **Area-level truth.** Customers often see an item or slot that is not actually available in their pincode. Showing only what the exact area can fulfil, before the cart, is a measurable difference (cart-to-order conversion, cancellation rate).
- **Local distributor partnership.** Big marketplaces squeeze local distributors; GETITALL can give them a fair, transparent workspace (stock, payouts, statements) and win supply loyalty. Test: distributor retention and on-time rate.

As of 6 Dec 2026. Company figures are company claims or press reports, labelled above.

## Roles, dashboards, features and settings

GETITALL has five front doors on one backend: the customer app (web and mobile), the partner workspace (supplier, distributor, service provider, centre), the field app (technician and rider), the Core Eye console (every internal department) and the developer and operations tools. Every dashboard opens on what needs action now, then shows performance.

### External roles

| Role | Who | Dashboard opens on | Main features | Controls they hold | Settings they own | State |
| --- | --- | --- | --- | --- | --- | --- |
| Guest | Anyone not signed in | Home for detected area | Browse, search, see prices and slots for their area, sign up | None | Language, area | Core |
| Customer | Individual or household | Active orders and bookings, reorder, offers | Address book with area detection, search and filters, cart for products and services together, checkout, wallet, coupons, track order and professional, reschedule, cancel, return, refund status, ratings and reviews, help and chat, invoices, saved payment methods, membership | Cancel or reschedule within policy, choose slot and delivery speed, approve extra service charges, raise disputes | Profile, addresses, notifications, privacy and data download or deletion (DPDP), language | Core |
| Business customer | Shop, office, society | Open purchase orders, credit balance | GST invoice with buyer GSTIN, bulk order, credit terms, multiple users and approvers, recurring orders, annual maintenance contracts | Approve orders, set spending limits | Company profile, GSTIN, users | Option |
| Supplier | Brand, manufacturer, importer | Products awaiting approval, low stock across distributors, sell-through | Product master (title, specs, images, HSN, MRP, warranty), variants and SKUs, authorise distributors by area, purchase orders to distributors, schemes and trade offers, sales and stock reports by area | Authorise or revoke distributors, set MRP and minimum price, recall a product | Brand pages, authorised areas, return and warranty terms | Core |
| Distributor (seller) | Local stockist; seller of record | New orders to accept, items to pack, low stock, payouts | Offers (price, stock per location, delivery speed), order accept, pack, label, hand over, returns and refunds, stock receive and count, purchase orders to supplier, invoices, payout statements, performance score | Accept or decline orders within time limit, pause store, set holiday, set delivery radius per location | Business profile and KYC, bank account, locations, staff and their permissions, delivery modes (self, platform pickup, platform warehouse) | Core |
| Service provider (individual) | Electrician, cleaner, beautician and others | Today's jobs, next job route, earnings | Profile, skills and certificates, working areas and hours, accept or decline job, navigate, start with OTP, checklist and photos, add extra work with customer approval, collect payment (if allowed), complete, earnings and payouts, training, insurance, material and kit purchase | Go online or offline, block days, accept or decline within limit | KYC, bank account, skills, areas, notification preferences | Core |
| Service company | Agency with many technicians | Unassigned jobs, technician status, ratings | Everything above, plus technician roster, assign jobs to own technicians, company invoices | Assign and reassign own technicians, suspend own technician | Company KYC, team, service areas, price overrides if allowed | Core |
| Centre partner | Franchise store, salon, dark store, service hub | Today's walk-ins and appointments, orders to pick | Appointment calendar and chairs or bays, walk-in billing (point of sale), pick and pack for quick delivery, stock of the centre | Open or close centre, set capacity per hour | Centre hours, staff, capacity | Scale |
| Delivery partner (rider) | Own or contracted rider | Next pickup, route, cash in hand | Accept trips, pickup scan, proof of delivery (OTP, photo, signature), cash on delivery deposit, earnings | Go online or offline | KYC, vehicle, bank | Scale |
| Logistics partner (3PL) | Courier company via API | (system integration) | Pickup booking, tracking events, return pickup, cash remittance file | Through API only | API keys, serviceable pincodes | Core (adapter) |
| Affiliate or referrer | Influencer, resident welfare association | Clicks, orders, earnings | Referral links, commission statements | None | Bank, profile | Option |

### Internal and technical roles

| Role | Who | Dashboard opens on | Controls | State |
| --- | --- | --- | --- | --- |
| Owner (super admin) | Core Eye founders | Business health: gross value, orders, cancellations, cash, incidents | Everything, but money and permission changes still need a second approver; break-glass actions logged | Core |
| Platform admin | Core Eye system administrator | Pending access requests, configuration changes awaiting approval | People, roles, departments, geography, categories, global settings, feature switches | Core |
| Department roles | Every Core Eye team (see Departments section) | Their department queue | Only their department's actions, inside their geography scope | Core |
| Developer | Engineers and AI agents | Build, test and deploy pipeline, errors | Code, test data, staging. No access to production customer data; production access is time-limited, approved and logged | Core |
| DevOps / site reliability | Platform engineers | Uptime, latency, errors, cost, backups | Deploys, rollbacks, scaling, backups, secrets rotation | Core |
| Auditor (read-only) | Internal or external auditor | Audit log search, financial reports | Read only, time-limited | Core |
| Support agent of a partner | Partner's own staff | Same as partner, limited by partner admin | Whatever the partner admin grants | Core |

### Settings and configuration

Every setting has a scope, a version history, an owner department and, for risky settings, a maker-checker approval. The most specific scope wins.

| Scope (broad to narrow) | Examples of settings |
| --- | --- |
| Platform | Brand, languages, currencies, tax profile, payment gateways and routing, SMS, email and WhatsApp providers, feature switches, password and session policy, data retention |
| State | GST state code, state holidays, state-specific licences and restricted categories, state warehouses |
| City | City launch status (planned, pilot, live, paused), service levels (accept, dispatch, arrive times), surge and night charges, city managers, cash on delivery allowed |
| Area (zone or pincode cluster) | Which categories, services and products are on, delivery speeds offered, minimum order, delivery fee, slot grid and capacity, serving centres |
| Centre | Hours, capacity, assortment, staff, stock locations, delivery radius |
| Category | Commission, tax code (HSN or SAC), return window, cancellation policy, required partner certificates, attributes and filters |
| Partner | Price overrides, commission deals, payout cycle, delivery modes, holiday mode |
| Customer | Notification and privacy choices, membership |

Feature switches turn a capability on per scope without a release (for example quick delivery in one area only). Every switch change is audited.

## Multi-state, city, area and centre operations

Geography is a five-level tree, and what a customer can buy or book is decided at the area level: each area keeps its own list of switched-on categories, services and products, served by one or more centres and partners.

| Level | Meaning | Examples | Typical owner |
| --- | --- | --- | --- |
| Country | Legal and currency boundary | India (UAE later is an Option) | Owner |
| State | Tax and licence boundary (GST state code) | Karnataka, Tamil Nadu | State head |
| City | Operating and launch unit | Bengaluru, Mysuru | City manager |
| Area (zone) | Micro-market defined by pincodes or a map polygon; decides availability, price and delivery promise | Koramangala, HSR Layout | Area manager |
| Centre | Physical point: warehouse, dark store, partner shop, service hub, salon, training centre | HSR dark store, Koramangala service hub | Centre manager |

### Service and product availability rules

1. A customer's address resolves to exactly one area (pincode first, map polygon when drawn; ties resolved by the most specific polygon).
2. Each area holds an availability list: category on or off; within a category, each service package or product on or off; each with its own delivery speeds and slot capacity. Example: Area A offers all services, Area B offers only cleaning and AC repair, Area C offers products only.
3. A service is bookable in an area only if it is switched on there **and** at least one verified provider who holds that skill covers that area at that time.
4. A product is orderable in an area only if it is switched on there **and** a centre or distributor serving that area has stock for it.
5. Prices can be set at platform, city, area or centre level; the most specific wins, with an audit trail.
6. An area or city can be in states: planned, pre-launch (staff only), pilot (invited customers), live, paused, closed. Pausing stops new orders but keeps existing ones running.
7. Staff permissions follow the same tree: a city manager sees all areas in their city; an area manager only their areas.
8. Cross-area fulfilment (a centre in Area A serving Area B) is allowed and configured per centre as a list of served areas with distance and time limits.
9. Launching a new area, city or state is a checklist workflow (partners verified, prices set, staff assigned, test orders passed), not a code change.

**Unseen risk.** Availability must be checked when the customer sees an item, again at cart, and again at payment, because stock and provider schedules change in minutes. The system must reserve the unit or slot for a short hold time and release it automatically.

## Product and service categories

Categories are an unlimited-depth tree managed in settings, not in code; the lists below are the starting catalogue, and each area switches each branch on or off. Each leaf category carries its own attributes, filters, tax code, commission, return or cancellation policy and required licences.

### Product categories

| Department | Example sub-categories | Notes |
| --- | --- | --- |
| Grocery and staples | Atta, rice, dal, oils, spices, dry fruits, breakfast | Quick delivery; batch and expiry tracking |
| Fresh | Fruits, vegetables, dairy, eggs, meat and fish, bakery | Weight-based pricing, cold chain, short shelf life; FSSAI licence |
| Beverages and snacks | Tea, coffee, juices, soft drinks, biscuits, chips, sweets | Quick delivery |
| Personal care and beauty | Skin, hair, oral care, cosmetics, fragrances, grooming | Expiry tracking |
| Health and wellness | Over-the-counter, supplements, devices, ayurveda | Prescription medicines need a licensed pharmacy partner (Option, regulated) |
| Baby and kids | Diapers, baby food, toys, school supplies |  |
| Home and cleaning | Detergents, cleaners, fresheners, pest control products |  |
| Kitchen and dining | Cookware, appliances (small), storage, tableware | Warranty |
| Home and furniture | Furniture, furnishing, decor, lighting, mattresses | Large items: special delivery and installation service |
| Large appliances | AC, refrigerator, washing machine, TV, water purifier, chimney | Serial number tracking, installation service attached |
| Electronics | Mobiles, laptops, accessories, audio, cameras, smart home | Serial or IMEI tracking, warranty |
| Fashion | Men, women, kids clothing, footwear, bags, watches, jewellery | Size and colour variants, easy returns |
| Sports, fitness and outdoors | Equipment, cycles, apparel |  |
| Books, stationery and office | Books, stationery, printers and supplies |  |
| Hardware, tools and electricals | Hand and power tools, wires, switches, plumbing, paint | Links to repair services |
| Automotive | Car and bike accessories, oils, helmets |  |
| Pet supplies | Food, accessories, grooming |  |
| Pooja and festive | Pooja items, decorations, gifts | Seasonal switch per area |
| Gift cards and digital | Gift cards, vouchers, subscriptions | No shipping; fraud controls |

### Service categories

| Department | Example services (sold as fixed-price packages) | Notes |
| --- | --- | --- |
| Cleaning | Full home deep clean, bathroom, kitchen, sofa and carpet, move-in or move-out, daily help | Some housekeeping services fall under GST s.9(5) |
| Pest control | General, termite, bed bugs, rodents | Licensed chemicals |
| Appliance repair | AC service and repair, refrigerator, washing machine, water purifier, microwave, TV, chimney, geyser | Spare parts as sold items, warranty on repair |
| Electrician, plumber, carpenter | Repairs, installation, fittings, furniture assembly | Material bought by provider or customer |
| Painting and home improvement | Wall painting, waterproofing, wallpaper, renovation, modular kitchen | Site visit and quote before price |
| Beauty and salon (women) | Waxing, facials, manicure, pedicure, hair, bridal makeup | Hygiene kit, same-gender professional option |
| Grooming and salon (men) | Haircut, shave, massage |  |
| Spa and massage | Massage, therapies | Strict safety and verification |
| Health at home | Physiotherapy, nursing, elder care, lab sample collection | Licensed professionals only (Option, regulated) |
| Fitness and wellness | Yoga, personal training, diet consultation | Recurring sessions |
| Moving and logistics | Packers and movers, local shifting, courier pickup | Quote-based |
| Vehicle services | Car wash, bike service, car repair at home |  |
| Security and smart home | CCTV, door locks, smart device installation | Links to product sales |
| Laundry and dry cleaning | Pickup, wash, iron, dry clean | Two-way pickup |
| Tutoring and lessons | Academic tutoring, music, dance | Child safety checks |
| Events and occasions | Decoration, photography, catering, priests (pooja services) | Quote-based, advance payment |
| Business services (B2B) | Office cleaning, annual maintenance contracts, facility management | Option |

### What every category needs

- Attributes and filters (size, brand, capacity, material), required and optional.
- Pricing model: fixed, per unit, per weight, per hour, quote after inspection, subscription.
- Policies: return or rework window, cancellation fee, warranty, refund rules.
- Compliance: tax code (HSN or SAC) and rate, licence needed, age restriction, restricted states.
- Partner requirements: skill certificate, training course, kit, insurance.
- Linked items: services that a product needs (installation) and parts that a service uses.

## Inventory management

Inventory is an append-only ledger per item, per stock location; the number a customer sees for their area is always computed from it as on hand minus reserved minus damaged, never typed in by hand.

### Capabilities

| Capability | Requirement | State |
| --- | --- | --- |
| Stock locations | Warehouse, dark store, distributor shop, provider van, centre; each tied to a centre and the areas it serves; bins and shelves inside a location | Core (bins: Scale) |
| Stock ledger | Every movement is a row: opening, purchase receipt, sale reservation, release, pick, dispatch, return, damage, write-off, transfer, count adjustment; who, when, why | Core |
| Reservations | Unit held at checkout for a set time, released on timeout or cancel | Core |
| Purchase orders | Distributor or Core Eye raises PO to supplier; goods received note against PO; short, excess and damaged receipt | Core |
| Transfers | Between locations, with in-transit stock | Scale |
| Batches, expiry and serials | Batch and expiry date (food, medicine, cosmetics); first-expiry-first-out picking; serial or IMEI for electronics and appliances | Core |
| Cycle counts | Scheduled counts by location and category; differences need approval above a threshold | Core |
| Reorder | Minimum and maximum levels per location; reorder suggestions from sales velocity | Core (forecast: Scale) |
| Returns and reverse logistics | Inspect, grade (resell, refurbish, return to supplier, scrap), restock | Core |
| Spare parts and service kits | Parts used by service providers consumed against a booking; kits issued to providers and tracked | Core |
| Consignment and ownership | Track whether stock belongs to Core Eye, distributor or supplier (consignment) | Scale |
| Valuation | Cost per unit (weighted average or FIFO), stock value reports for finance | Core |
| Barcode and labels | Barcode or QR scan at receive, pick, pack, dispatch | Core |
| Integrations | Import from partner's existing billing or ERP (Tally, Busy, Zoho, Marg) by file or API | Option |

### Inventory roles and responsibilities

| Role | Responsibilities | Cannot |
| --- | --- | --- |
| Inventory head | Policy (reorder levels, count frequency, write-off limits), approves large adjustments and write-offs, stock health reports across cities | Change prices or payouts |
| Warehouse or centre manager | Runs one location: receiving, put-away, picking, packing, counts, staff shifts | Approve their own write-offs above limit |
| Receiving clerk | Checks goods against PO, records quantities, batches, damages | Edit PO |
| Picker and packer | Picks to order, scans, packs, labels | Adjust stock |
| Stock auditor | Independent cycle counts and surprise audits | Run the location they audit |
| Purchase (procurement) officer | Raises POs, negotiates with suppliers, tracks inbound | Receive goods |
| Distributor stock staff | Same as manager, for the distributor's own locations | See other distributors' stock |
| Supplier viewer | Sees stock and sell-through of their products across authorised distributors | Change distributor stock |
| Finance (inventory accountant) | Valuation, write-off accounting, reconciliation with ledger | Move stock |

The separation (receiver is not approver, auditor is not manager) prevents the most common stock fraud: unrecorded shrinkage hidden by adjustments.

## Everything needed to run commerce at this level

These are the capabilities a marketplace like Amazon, Flipkart or Urban Company runs on, grouped by journey; each becomes a module with one owning department.

| Area | Capabilities | State |
| --- | --- | --- |
| Identity and access | Sign up and login by mobile OTP, email, Google or Apple; staff single sign-on with two-factor; roles, departments, geography scope; sessions and devices; account recovery; partner staff sub-accounts | Core |
| Catalogue | Category tree, product master, variants, SKUs, images and video, specifications, service packages and add-ons, bundles (product plus installation), approval workflow, duplicate detection, bulk upload | Core |
| Pricing | Price per scope (platform to centre), MRP and selling price, tiered and bulk prices, time-of-day and surge for services, membership prices, price-change approval and history | Core |
| Search and discovery | Search with typo tolerance and synonyms (including Indian languages and transliteration), filters, sort, recently viewed, recommendations, area-aware results | Core (personalisation: Scale) |
| Cart and checkout | One cart for products and services from several sellers; split into shipments and bookings; address and slot; coupons, wallet, gift card; delivery fee and taxes shown before pay | Core |
| Payments | UPI, cards, net banking, wallets, cash on delivery, pay after service, EMI, BNPL (Option); several gateways behind one adapter with routing and failover; split settlement; refunds to source or wallet | Core |
| Order management | Order split per seller and location, state machine (placed, accepted, packed, shipped, delivered, returned), cancellation rules, partial fulfilment, promise times | Core |
| Service booking | Slot grid and capacity per area, provider matching (skill, area, rating, distance, load), auto and manual assignment, OTP start, checklist, photos, extras with approval, rework visit, recurring bookings, quotes after inspection | Core |
| Logistics | Own riders, 3PL couriers, partner self-delivery; rate shopping; label and manifest; live tracking; proof of delivery; failed delivery and return-to-origin; reverse pickup | Core |
| Returns, refunds, warranty | Return window per category, reason codes, pickup, inspection, refund or replace, service rework, warranty claims, guarantee (A-to-z style) | Core |
| Customer support | Help centre, chat, call centre, WhatsApp, tickets with SLA, escalation levels, canned replies, call recording, refunds within agent limits | Core |
| Partner management | Onboarding, KYC (PAN, GSTIN, Aadhaar via approved methods), bank verification, contracts, training and certification, performance scores, penalties and incentives, suspension | Core |
| Finance | Commission rules, fees, payouts, TCS and TDS withholding, invoices and credit notes (GST, e-invoice above threshold), reconciliation with gateways and bank, ledgers, cash on delivery remittance | Core |
| Marketing and growth | Coupons, offers, referral, membership, push, SMS, email, WhatsApp campaigns, banners per area, abandoned-cart reminders, SEO pages, sponsored listings (Option) | Core (ads: Option) |
| Reviews and trust | Ratings for products, sellers, professionals and customers; moderation; fraud detection (fake reviews, promo abuse, payment fraud); safety SOS for at-home services | Core |
| Notifications | One notification service with templates per language and channel, user preferences, DLT-registered SMS templates (India) | Core |
| Content | CMS for home page, banners, help articles, policies per language and area | Core |
| Analytics and reports | Operational dashboards per role, finance reports, data warehouse for analysis, KPI definitions owned by one team | Core (warehouse: Scale) |
| Compliance | Consumer Protection (E-Commerce) Rules 2020 (seller details, grievance officer, country of origin), DPDP Act 2023 consent and data rights, GST, Legal Metrology labelling, FSSAI for food, RBI rules for payments and wallets | Core |
| Integration | Public partner API, webhooks, ERP and accounting export (Tally, Zoho), ONDC adapter (Option) | Scale |
| Languages and accessibility | English plus Indian languages, right fonts, WCAG 2.2 AA | Core |

## Departments, roles and access

Login access is built from three parts: a person's **department role** (what they may do), their **scope** (which states, cities, areas or centres, and for partners which organisation) and their **level** (how much they may approve). A person may hold several role assignments; every permission check uses all three parts, and the most restrictive rule wins.

### Levels inside every department

| Level | Can do | Approval limit |
| --- | --- | --- |
| L1 Executive or agent | Work items in their queue, create requests | Small, set per department (for example refund up to Rs 500) |
| L2 Lead or supervisor | Reassign work, handle escalations, approve L1 requests | Medium |
| L3 Manager (area or city) | Configure within their scope, approve L2 requests | Large |
| L4 Head (state or national) | Department policy, approve L3 requests, see all scopes | Full department limit |
| Viewer | Read only, for audit or reporting | None |

Limits are settings per department and scope, not code. Anything over the head's limit goes to the owner with maker-checker.

### Department catalogue

| Department | Purpose | Roles | Key responsibilities | Data it owns (only writer) | Approves |
| --- | --- | --- | --- | --- | --- |
| Leadership | Direction and final authority | Owner, CEO, COO, CFO, CTO | Strategy, budgets, city and state launches, break-glass access | Company targets, launch decisions | City or state launch, policies above department limits |
| Platform administration | Runs the configuration of the system | Platform admin, configuration analyst | People, roles, departments, geography tree, global settings, feature switches | Users, role assignments, geography, settings | Access requests, setting changes (with second approver) |
| Regional and city operations | Makes each city and area work daily | State head, city manager, area manager, centre manager, operations executive, dispatcher | Area availability, slot capacity, service levels, control tower for late orders and visits, assignment of jobs, launch checklists | Area availability, capacity, service levels, assignments | Area go-live, pausing an area, manual reassignment |
| Category management (products) | Range, price and supplier relationships per category | Category head, category manager, buyer | Which products are sold where, price guidelines, supplier negotiations, promotions with suppliers | Category tree, product approval, price guidelines | New products, price changes beyond guardrails |
| Service category and quality | Range and quality of services | Service category head, service manager, quality auditor | Packages and prices, checklists, standards, mystery audits, rework rules | Service packages, checklists, quality scores | New packages, provider standards |
| Partner onboarding and account management | Brings in and grows partners | Onboarding executive, KYC verifier, account manager | Applications, KYC and bank checks, contracts, partner performance reviews, training enrolment | Partner organisations, KYC records, contracts | Partner activation (verifier is never the onboarding executive) |
| Training and certification (Partner academy) | Skills and standards of professionals | Trainer, assessor, academy head | Courses, assessments, certificates, kit issue | Courses, certificates | Skill certification needed to receive jobs |
| Supply chain and warehouse | Physical stock | Inventory head, warehouse manager, receiver, picker, packer, stock auditor | Receive, store, pick, pack, count, transfer, return grading | Stock ledger, locations, counts | Adjustments and write-offs within limit |
| Procurement | Buying for Core Eye-owned stock, kits and supplies | Procurement head, purchase officer | POs, vendor terms, inbound tracking | Purchase orders, vendor terms | POs within limit |
| Logistics and last mile | Moves goods to customers and back | Logistics head, hub manager, rider supervisor, rider | Rider shifts, 3PL allocation, delivery and return pickups, cash on delivery remittance | Shipments, trips, rider records | Courier selection rules, cash deposit verification |
| Customer experience (support) | Solves customer and partner issues | Support agent, senior agent, team lead, CX manager, escalation desk, grievance officer | Tickets, chat, calls, refunds and goodwill within limits, statutory grievance handling | Tickets, conversations, goodwill credits | Refunds and credits within level limits |
| Trust, safety and risk | Protects customers, partners and money | Risk analyst, fraud investigator, safety responder, risk head | Fraud rules, account holds, partner suspension, safety incidents and SOS, review moderation | Risk flags, holds, incidents, blocklists | Suspensions, releasing holds |
| Finance and accounts | Money in and out | Finance head, accountant, payouts officer, reconciliation analyst, tax specialist, AR/AP clerk | Commission rules, payouts, reconciliation, invoices, GST, TCS, TDS, ledgers, cash management | Ledgers, payouts, invoices, commission rules, tax settings | Payouts and money movements (maker and checker are always different people) |
| Legal and compliance | Keeps the company lawful | Legal counsel, compliance officer, data protection officer | Terms, partner contracts, consumer law, DPDP requests, regulatory filings, law enforcement requests | Policies, consent records, data requests log | Policy texts, data deletion and disclosure |
| Marketing and growth | Brings and keeps customers | Growth head, campaign manager, CRM manager, content writer, designer, SEO specialist | Campaigns, coupons, banners per area, referral and membership, notifications | Campaigns, coupons, banners, CMS content | Coupon budgets, campaign launch |
| Catalogue content and quality | Accurate listings | Catalogue executive, content QC, image editor | Listing quality, attributes, duplicates, images | Listing content quality flags | Listing publication when moderation is on |
| B2B and enterprise sales (Option) | Business customers and contracts | Key account manager, sales executive | Corporate accounts, contracts, credit limits | Corporate accounts, contract prices | Credit limits (with finance) |
| Human resources | Core Eye's own employees | HR manager, HR executive | Hiring, staff records, joiner and leaver triggers | Employee records | Staff joiner and leaver (triggers access grant and removal) |
| Engineering and product | Builds and runs the platform | CTO, product manager, designer, developer, QA engineer, DevOps or SRE, data engineer | Product roadmap, code, releases, infrastructure, data pipelines | Code, infrastructure, feature switch defaults | Releases (with QA sign-off) |
| Information security | Protects systems and data | Security lead, security analyst | Access reviews, vulnerability management, incident response, secrets | Security policies, access review records | Production access, emergency access |
| Data and analytics | Single source of numbers | Analytics head, data analyst, BI developer | KPI definitions, dashboards, reports, experiments | Metrics definitions, warehouse models | KPI definition changes |
| Internal audit | Independent check | Internal auditor | Audits of money, stock, access; reports to leadership | Audit findings | None (read only) |

### Access matrix (default, configurable)

O = owns and edits, A = approves, E = edits within scope, R = reads, M = reads masked personal data, blank = no access. Partners see only their own organisation's rows.

| Department | Catalogue | Prices | Orders and bookings | Inventory | Partners and KYC | Customer data | Refunds | Payouts and ledgers | Geography and settings | Users and roles | Audit log |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Platform administration | R | R | R | R | R | M |  |  | O | O | R |
| City operations | R | E | E | R | R | M | E |  | E (own areas) |  |  |
| Category management | O | O | R | R | R |  |  |  |  |  |  |
| Service category and quality | O (services) | O (services) | R |  | R | M |  |  |  |  |  |
| Partner onboarding |  |  |  |  | O |  |  |  |  |  |  |
| Supply chain and warehouse | R |  | E (pick, pack) | O |  | M (address) |  |  |  |  |  |
| Logistics |  |  | E (shipments) | R |  | M (address, phone) |  |  |  |  |  |
| Customer experience | R | R | E | R | R | M | E (within limit) | R |  |  |  |
| Trust, safety and risk | R | R | R | R | A (suspend) | R | A | R (holds) |  |  | R |
| Finance and accounts | R | R | R | R | R (bank) | M | A | O | E (tax, commission) |  | R |
| Legal and compliance | R |  | R |  | R | R (on request) |  | R |  |  | R |
| Marketing and growth | R | E (offers) | R |  |  | M (consented) |  |  | E (banners, campaigns) |  |  |
| Engineering |  |  |  |  |  |  |  |  | E (feature defaults) |  |  |
| Information security |  |  |  |  |  |  |  |  | R | A | R |
| Data and analytics | R | R | R | R | R | M | R | R | R |  |  |
| Internal audit | R | R | R | R | R | M | R | R | R | R | R |

**Rules the access design must enforce.**

- Same person can never make and approve the same money, stock write-off, partner activation or permission change.
- Personal data (phone, address, KYC numbers) is masked by default and revealed only for a task, with the reveal logged.
- Joiner, mover and leaver changes from HR update access within one working day; a quarterly access review is signed by each department head.
- Partner admins manage their own staff inside their organisation, never beyond it.
- Every role and permission is data in the system, so a new department or role needs no code change.

## How department data connects

Twelve data domains, each written by exactly one owning department and read by others through defined interfaces; foundation data (who, where, which rules) feeds what is offered, which feeds transactions, which feed money, care and insight.

_Diagram: data domains · 4 layers, 12 domains (shown in the live document)._

| Domain | Key entities | Owner (only writer) | Main readers |
| --- | --- | --- | --- |
| Identity and access | Person, account, role, role assignment (role + scope + level), session, device, consent | Platform administration | All |
| Geography and settings | Country, state, city, area (pincodes, polygon), centre, area availability, setting, feature switch | Platform administration; city operations for their areas | All |
| Partners | Organisation (capabilities: supplier, distributor, service, centre, logistics), partner staff, KYC document, bank account, contract, skill, certificate, performance score | Partner onboarding; academy for certificates | Operations, finance, risk, catalogue |
| Catalogue | Category, attribute, product, variant or SKU, service package, add-on, bundle, media | Category management; service category | All customer-facing modules |
| Pricing and promotions | Price (with scope), commission rule, fee rule, coupon, offer, membership plan | Category management (prices), finance (commission), marketing (coupons) | Cart, finance |
| Inventory and capacity | Stock location, stock movement (ledger), reservation, batch, serial, PO, goods receipt; provider availability, slot capacity | Supply chain; city operations (capacity) | Cart, orders, bookings |
| Cart and orders | Cart, order, order line, shipment, cancellation, return | Order service (system), with CX and operations actions | Finance, logistics, support |
| Service bookings | Booking, visit, assignment, checklist result, extra, quote, rework | Booking service (system), with operations actions | Finance, support, quality |
| Logistics | Trip, rider, shipment event, proof of delivery, cash collection | Logistics | Orders, finance |
| Payments and finance | Payment, payment event, refund, ledger entry, invoice, credit note, payout, settlement, tax withholding | Finance (payments service writes events) | Leadership, audit |
| Support, trust and risk | Ticket, conversation, dispute, rating, review, risk flag, hold, safety incident | Customer experience; trust and safety | Operations, partners, finance |
| Analytics and audit | Event copy, KPI model, audit log entry | Data and analytics; audit log is written by every module, changed by none | Leadership, audit |

**Key relationships.**

- A **person** gets access only through **role assignments**, each tied to a department role, a geography scope and, for partners, an **organisation**.
- An **area** links customers (by address) to what they can buy (**area availability** of categories, packages, products) and who can serve them (**centres** and **partners** covering that area).
- A **SKU** is sold through **offers** (distributor + SKU + location + price + scope); stock for an offer comes from **stock movements** at a **location** inside a **centre**.
- An **order** splits into **order lines** and **shipments** per seller and location; a **booking** splits into **visits** assigned to a **provider**.
- Every **payment** is linked to orders or bookings; every refund, invoice, commission and payout is a **ledger entry** traceable back to that line.
- Every write anywhere produces an **audit log entry**; analytics reads copies and never writes back.

## Tool stack options

Every layer below lists the options kept open and a leaning default to confirm in the decision stage; nothing here is final. The leaning defaults favour mainstream open-source tools with large hiring pools in India, so Core Eye is not locked to one vendor or one cloud.

| Layer | Need | Options kept open | Leaning default (to confirm) | Why |
| --- | --- | --- | --- | --- |
| Server OS | Stable, long support | Ubuntu Server LTS, Debian, Rocky or Alma Linux | [Ubuntu 26.04 LTS](https://ubuntu.com/blog/canonical-releases-ubuntu-26-04-lts-resolute-raccoon) (released Apr 2026) | Owner preference, long support, largest community |
| Hosting | Run servers in India for data residency and latency | AWS Mumbai or Hyderabad, Azure India, Google Cloud Mumbai, DigitalOcean or Hetzner, Indian clouds (E2E, Yotta), own servers | One Indian cloud region using portable building blocks (virtual machines, managed PostgreSQL, S3-compatible storage) | Avoid services that only exist on one cloud |
| Containers and deploy | Repeatable deploys | Plain systemd services, Docker with Compose, Kubernetes later | systemd services on Ubuntu with a deploy script, as in corei-os-mini; Docker Compose and Kubernetes kept as options | Same proven update process the owner already runs; fewer moving parts |
| Backend language and framework | Business logic, APIs | TypeScript (NestJS, Fastify), Java or Kotlin (Spring Boot), Go, Python (Django) | TypeScript with NestJS, one modular monolith | One language across web, mobile and backend; strong module structure; big talent pool |
| Commerce engine | Avoid rebuilding standard parts | Build own; open-source headless engines (Medusa, Vendure, Saleor); commercial (commercetools) | Evaluate Medusa or Vendure as a base for catalogue, cart and orders; build services, geography, departments ourselves | Saves months on standard commerce; services commerce is not covered by any engine |
| Database | Transactions, money, stock | PostgreSQL, MySQL | PostgreSQL (managed), with PostGIS for area polygons | Strong transactions, JSON, geography support, portable across clouds |
| Cache and queues | Speed, background jobs | Redis or Valkey, RabbitMQ, database job table, Kafka later | Redis-compatible (Valkey) for cache and jobs (BullMQ) | Simple; Kafka only at high event volume |
| Search | Fast, typo-tolerant, multilingual | PostgreSQL full-text, Meilisearch, Typesense, OpenSearch | Meilisearch or Typesense first, OpenSearch at scale | Easy to run, good typo tolerance |
| File and image storage | Images, documents, invoices | AWS S3, Cloudflare R2, MinIO (self-hosted), any S3-compatible | S3-compatible API only; image CDN (Cloudflare or imgproxy) | Swap provider without code change |
| Customer web | Fast, SEO-friendly shop | Next.js (React), Nuxt (Vue), Remix, Astro | Next.js with React and TypeScript | Server rendering for SEO, huge ecosystem |
| Consoles and partner web | Many forms, tables, dashboards | React with a component library (shadcn/ui, Ant Design, MUI), refine or React-admin | React with shadcn/ui and TanStack Table | One design system shared with the shop |
| Mobile apps | Customer, partner, field apps on Android and iOS | React Native with Expo, Flutter, native | React Native with Expo | Shares TypeScript and logic with web; Android first |
| Design | UI design and design system | Figma, Penpot (open source) | Figma with a documented design system and tokens | Industry standard for handover |
| Authentication | Customer OTP, staff SSO, two-factor | Keycloak, Ory, Zitadel, Auth0, AWS Cognito, built-in | Keycloak or Zitadel (self-hosted) plus our own permission model | Keeps identity portable, no per-user fees |
| Authorisation | Department, scope, level checks | Hand-written, CASL, Casbin, OpenFGA, Cerbos | Policy library (CASL or Cerbos) with roles stored as data | Matches the department matrix without code changes |
| Payments | UPI, cards, split settlement | Razorpay, Cashfree, PayU, Juspay, PhonePe PG | Two gateways behind one adapter from day one | No single point of failure; negotiate rates |
| Messaging | OTP, order updates | SMS (MSG91, Gupshup, Kaleyra), WhatsApp Business API, email (Amazon SES, SendGrid), push (Firebase) | One notification service with adapters | Swap provider by setting |
| Maps and location | Address, area detection, routing | Google Maps, Mappls (MapmyIndia), OpenStreetMap with OSRM | Google Maps or Mappls behind an adapter, PostGIS for areas | Cost control and India accuracy |
| Logistics | Courier booking, tracking | Shiprocket, Delhivery, Shadowfax, Porter, own riders | Aggregator adapter plus own rider module | Several couriers per area |
| Security | Protect data and access | Cloudflare (WAF, DDoS), Vault or cloud secret manager, OWASP ZAP, Trivy, Snyk, CrowdSec | Cloudflare in front, secrets manager, dependency and container scanning in CI, encryption at rest and in transit | Covers OWASP top risks at low cost |
| Monitoring | See errors and slowness | Grafana stack (Prometheus, Loki, Tempo), OpenTelemetry, Sentry, Datadog | OpenTelemetry with Grafana stack, Sentry for errors | Open standard, vendor-neutral |
| Analytics and BI | Reports, KPIs | Metabase, Apache Superset, PostHog (product analytics), ClickHouse or BigQuery (warehouse) | Metabase on a read replica first; warehouse at Scale | Simple start |
| Source and CI/CD | Code, review, release | GitHub with Actions, GitLab | GitHub with Actions | Already in use |
| Testing | Quality gate | Vitest or Jest, Playwright, k6 (load), Pact (contracts) | Vitest, Playwright, k6 | Unit, end-to-end and load covered |
| Work management and docs | Plan and record | Jira, Linear, GitHub Projects; Confluence, Notion, Claude Docs | GitHub Projects plus Claude Docs | Close to the code |
| Accounting | Books of account | Tally, Zoho Books | Export to Tally or Zoho; the platform ledger is the source for partner money | Accountants already use them |

**Lock-in watch list.** Payment tokens (keep a gateway-neutral customer reference), maps (store coordinates, not provider place IDs only), identity provider (own the user table), cloud-only services (prefer portable equivalents), commerce engine (keep services, geography and departments in our own modules).

## Experts needed

A core team of about 10 to 14 people can build the first city; specialist advisers join for specific decisions instead of being hired full time. Counts are suggestions for the build phase and assume AI coding agents support the engineers.

| Expert | Why GETITALL needs them | When | Suggested count |
| --- | --- | --- | --- |
| Product owner (commerce) | Owns requirements, priorities and acceptance; ideally ex-marketplace | Now | 1 |
| Solution architect | Turns this document into the design, data model and decision records | Now | 1 |
| Domain consultant, marketplace operations | Has run seller or category operations at a large marketplace | Requirements and launch | Adviser |
| Domain consultant, home services operations | Has run provider supply, quality and dispatch at a services platform | Requirements and launch | Adviser |
| UX researcher and UI designer | Customer, partner, field and console experiences; design system | Now | 1 to 2 |
| Backend engineers | Modules, APIs, integrations | Build | 3 to 4 |
| Frontend engineers (web) | Shop and consoles | Build | 2 |
| Mobile engineer | Customer, partner and field apps | Build | 1 to 2 |
| QA and test automation engineer | Test plans, automation, release gate | Build | 1 |
| DevOps or site reliability engineer | Servers, deploys, backups, monitoring, cost | Build | 1 |
| Security engineer | Threat model, access design, reviews, penetration test | Design and before launch | Part time or firm |
| Data engineer or analyst | KPI definitions, dashboards, warehouse | From first pilot | 1 |
| Payments and fintech specialist | Split settlement, reconciliation, RBI rules | Design | Adviser |
| Chartered accountant (indirect tax) | GST, TCS, TDS, e-invoicing, invoice models | Design and before launch | Adviser |
| Lawyer (e-commerce, data protection, labour) | Consumer Protection E-Commerce Rules, DPDP Act, partner contracts, gig-worker law | Design and before launch | Adviser |
| Supply chain and warehouse specialist | Stock processes, dark stores, reverse logistics | Before quick commerce | Adviser |
| Logistics specialist | Courier mix, rider model, cash on delivery | Before launch | Adviser |
| Training and quality specialist | Partner academy, checklists, audits | Before services launch | 1 |
| Customer support lead | Support processes, SLAs, tools | Before pilot | 1 |
| Growth marketer | Launch, retention, local marketing | Before pilot | 1 |
| Accessibility and localisation specialist | WCAG 2.2 AA, Indian languages | Design | Adviser |

What to avoid: hiring a large team before the design is approved, and letting one engineer own payments, security and infrastructure alone.

## Gaps to fill, quality targets and decisions

### Gaps not in the original brief

| Gap | Why it matters | Proposed requirement |
| --- | --- | --- |
| Business model and unit economics | Commission, delivery fee and discounts decide whether each order makes money | A contribution-margin model per order and per booking, by area, visible to leadership |
| Legal entity and licences | Marketplace vs inventory model changes tax, FDI and licence rules | Decide with lawyer and CA before build: marketplace, own inventory or both by category |
| Safety for at-home services | Professionals enter homes; customers and partners both need protection | Verified identity, OTP start, live location during visit, SOS button, incident response team, partner insurance |
| Cash handling | Cash on delivery and cash for services create leakage risk | Cash limits per rider or provider, daily deposit, reconciliation, block on unpaid cash |
| Peak events | Festival sales and monsoon repair spikes multiply load | Load test to 10 times normal; area-level capacity caps; queue at checkout |
| Offline and low network | Field staff work in basements and lifts | Field app works offline and syncs; OTP fallback by call |
| Disaster recovery | A lost database means lost money records | Daily full backup, continuous log backup, restore drill every month, second region copy |
| Data migration | Current build has partner, catalogue and test data | Decide what moves from 0.16 (likely categories, partner KYC rules, tax and commission logic as specifications, not code) |
| Customer identity and fraud | Fake accounts abuse coupons and cash on delivery | Device fingerprint, phone verification, velocity rules, cash-on-delivery limits per customer |
| Partner earnings transparency | Partners leave when payouts are unclear | Per-job earnings statement, payout calendar, dispute flow |
| Environments | Testing on live data is unsafe | Development, staging with synthetic data, production; seeded demo city |
| Documentation and handover | Team changes must not stop the business | Decision records, runbooks per department, API documentation, onboarding guides |
| KPIs | Teams need one shared definition of success | KPI dictionary owned by analytics (on-time rate, cancellation rate, repeat rate, rating, cost per order, payout accuracy) |
| Customer grievance law | Indian e-commerce rules require a grievance officer and timelines | Grievance officer named in app, acknowledgement in 48 hours, resolution in one month, tracked in support |
| Accessibility and languages | Tier-2 and tier-3 users, older users | Kannada, Hindi, Tamil, Telugu and others; large text; voice search (Option) |

### Quality targets (non-functional)

| Area | Target for first city | Target at multi-city scale |
| --- | --- | --- |
| Availability | 99.5% per month | 99.9% per month |
| API speed | 95% of requests under 300 ms | Same |
| Page speed on 4G | Largest content shown within 2.5 s | Same |
| Data loss on failure (RPO) | Under 15 minutes | Under 5 minutes |
| Recovery time (RTO) | Under 4 hours | Under 1 hour |
| Capacity | 1,000 orders and bookings a day | 100,000 a day without redesign |
| Security | OWASP ASVS level 2, penetration test before launch, two-factor for all staff | Plus yearly external audit |
| Privacy | DPDP Act consent, data rights within statutory time, data stored in India | Same |
| Accessibility | WCAG 2.2 AA on customer and partner apps | Same |

### Decisions to make before building

- [ ] D-1 Business model per category: marketplace, own inventory, or both
- [ ] D-2 First state, city, areas and launch categories
- [ ] D-3 Delivery promises to offer at launch: scheduled, same day, quick (minutes)
- [ ] D-4 Unified cart for products and services, and multi-seller cart (recommended yes)
- [ ] D-5 Service professional model: individual partners, agencies, employees, or a mix
- [ ] D-6 Build commerce core ourselves or on an open-source engine (Medusa or Vendure)
- [ ] D-7 Backend language and framework, web framework, mobile framework
- [ ] D-8 Cloud provider and region; managed or self-run database
- [ ] D-9 Identity provider and permission library
- [ ] D-10 Payment gateways (at least two) and settlement model
- [ ] D-11 Logistics partners and own-rider model
- [ ] D-12 Final department list, levels and approval limits
- [ ] D-13 What, if anything, carries over from GETITALL 0.16
- [ ] D-14 Team: hire, outsource, or partner with an agency, and budget

### Next steps

1. Owner reviews this document, adds comments and missing items.
2. Architect writes one decision record per item above, with options and a recommendation.
3. Owner decides; the design (modules, data model, API, screens) is written and reviewed.
4. Build starts with the first vertical slice: one area, one product category and one service category, end to end from browsing to payout.

### Sources

- [Urban Company shareholder letter, Jan 2026](https://nsearchives.nseindia.com/corporate/URBANCO_23012026153501_UC_Shareholders_Letter_23012026.pdf)
- [TechCrunch on Flipkart Minutes and Amazon Now, Aug 2026](https://techcrunch.com/2026/08/22/two-years-after-launch-walmarts-flipkart-is-closing-in-on-indias-quick-commerce-leaders/)
- [Amazon India shipping and fulfilment for sellers](https://sell.amazon.in/shipping-and-fulfillment)
- [ONDC ecosystem participants](https://ondc.org/pages/ecosystem-participants.html)
- [Ubuntu 26.04 LTS release](https://ubuntu.com/blog/canonical-releases-ubuntu-26-04-lts-resolute-raccoon)
- GETITALL repository documents `docs/BLUEPRINT.md`, `docs/DECISIONS.md`, `docs/GAP_REGISTER.md` (read 6 Dec 2026)
