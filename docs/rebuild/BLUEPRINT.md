# GETITALL Build Blueprint: Phases, Website, Architecture and Dashboards

6 Dec 2026 · Core Eye Group · Repository copy of the live document: https://claude.ai/artifact/VqL6Zb3uZWm5yX2KHpvwRo

## How the admin can change anything, safely

GETITALL is built configuration-first: business rules live in versioned settings that authorised admins change from the console at any time, while code only enforces them. This blueprint builds on the companion [GETITALL Re-architecture: Master Requirements](https://claude.ai/artifact/FkTzpNJvaKiRjjhxFuabYV), and every open decision is kept as a setting with a recommended default.

### The configuration engine (built in Phase 1, used by everything)

| Building block               | What the admin can change without a developer                                                                                    | How it stays safe                                                            |
|------------------------------|----------------------------------------------------------------------------------------------------------------------------------|------------------------------------------------------------------------------|
| Settings registry            | Every setting (fees, times, limits, policies, providers) is declared once with type, allowed range, default and owner department | Values outside the allowed range are refused                                 |
| Scopes                       | Set any value at platform, state, city, area, centre, category, partner or customer level; the most specific wins                | Console shows the effective value and where it comes from                    |
| Versions and schedule        | Change now or schedule for a date and time (a festival price from 20 Oct); roll back to any earlier version                      | Full history: who, when, old value, new value, reason                        |
| Maker-checker                | Risky settings (money, tax, permissions, payment routing) need a second approver                                                 | Same person cannot approve their own change                                  |
| Feature switches             | Turn any capability on or off per scope (quick delivery only in HSR Layout)                                                      | Switches are audited and have an owner                                       |
| Roles and permissions        | Create departments, roles, levels and approval limits; tick permissions per role                                                 | Least privilege by default; quarterly review                                 |
| Custom fields and attributes | Add fields to products, services, partners, customers, orders (warranty months, AC tonnage)                                      | Typed fields with validation; shown in forms and filters automatically       |
| Workflows                    | Change states and steps for orders, bookings, returns, onboarding (add a quality check step)                                     | Only allowed transitions; core money steps are locked                        |
| Templates                    | Edit notification, invoice, label and contract templates per language                                                            | Preview before publish; DLT IDs for SMS                                      |
| Rules                        | Commission, pricing, coupon, assignment, fraud and cancellation rules as rule tables                                             | Simulation (test a rule on last week's orders) before publish                |
| Content                      | Pages, banners, menus, home page sections per area                                                                               | Draft, preview, publish, schedule                                            |
| Integrations                 | Add or switch payment, SMS, courier, maps, storage providers by entering credentials                                             | Credentials stored in the secrets manager; test connection before activation |

### What deliberately stays in code

Money arithmetic, ledger rules, tax calculation formulas, security checks and the audit log. Admins configure their inputs (rates, accounts, limits) but cannot switch off double-entry, audit or permission checks. This is the one boundary that keeps "change anything" from becoming "break anything".

## System architecture

One modular application serves five front ends through one versioned API; data stores and outside providers plug in underneath, each replaceable. This is the simplest shape that still scales: one deploy to run, with module boundaries clean enough to split a busy module into its own service later if measured load demands it.

_Diagram: system architecture · 5 front ends, 20 modules, data stores, adapters (shown in the live document)._

| Layer               | Responsibility                                                                                           | Scales by                                                    |
|---------------------|----------------------------------------------------------------------------------------------------------|--------------------------------------------------------------|
| Front ends          | Customer web and app, partner workspace, field app, console, partner API (Option)                        | CDN caching; static and server-rendered pages                |
| Edge and gateway    | TLS, firewall, DDoS protection, login check, rate limits                                                 | Cloudflare plan; more gateway instances                      |
| Modular application | All business rules in 20 modules; API and background worker from one code base                           | More application and worker instances behind a load balancer |
| Data stores         | PostgreSQL (truth), cache and job queue, search index, file storage, analytics warehouse at scale        | Read replicas, then partitioning; search cluster             |
| Provider adapters   | Payments, messaging, maps, couriers, KYC and tax, each with two or more providers selectable in settings | Add providers; routing and failover rules                    |

## Code and repository structure

One repository (monorepo) holds every app and shared package, so one change to a rule updates the web shop, the apps and the console together. Shown with the leaning defaults (TypeScript, NestJS, Next.js, React Native); the folder shape stays the same if a different framework is chosen.

    getitall/
      apps/
        shop-web/          Customer website (Next.js)
        customer-mobile/   Customer app (React Native, Expo)
        partner-web/       Supplier, distributor, provider, centre workspace
        field-mobile/      Technician and rider app (offline-capable)
        console-web/       Core Eye console for every department
        api/               Backend modular monolith (NestJS)
        worker/            Background jobs (same code base as api)
      modules/             Business modules, used by api and worker
        identity/  geography/  settings/  partners/  catalogue/
        pricing/  inventory/  cart/  orders/  bookings/  logistics/
        payments/  finance/  support/  trust/  marketing/  content/
        notifications/  analytics/  audit/
      adapters/            One folder per external provider type
        payment/  sms/  email/  whatsapp/  push/  maps/  courier/
        storage/  search/  kyc/  tax-einvoice/
      packages/
        ui/                Design system: tokens, components (web and mobile)
        api-client/        Typed client generated from the API contract
        permissions/       Shared permission definitions and checks
        config-schema/     Settings registry definitions
        i18n/              Translations
      infra/               systemd units, Caddyfile, deploy scripts, monitoring
      docs/                Requirements, decisions (ADR), runbooks, API docs
      tests/               End-to-end (Playwright) and load (k6)

**Module rules.** Each module owns its tables and is the only writer to them; other modules call its public service or listen to its events. Every module exposes the same parts: data model and migrations, service (business rules), API controllers, permissions it declares, settings it declares, events it emits, and tests. This keeps a later split into separate services possible without a rewrite.

## Website blueprint

Five web and app front ends share one design system and one API. Every page, menu, banner and section below is configurable per area from the console; URLs include the city so search engines index each city.

### Customer website and app (getitall.in)

| Page                               | URL                                                                                             | What it holds                                                                                                                                                         |
|------------------------------------|-------------------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Home                               | `/` and `/{city}`                                                                               | Area picker, search bar, product and service tabs, banners, categories, offers, reorder, recommended, recently viewed (sections ordered by admin per area)            |
| Category                           | `/{city}/c/{category}`                                                                          | Sub-categories, filters, sort, product grid or service package list                                                                                                   |
| Search results                     | `/search?q=`                                                                                    | Products and services together, filters, "not available in your area" separated                                                                                       |
| Product page                       | `/{city}/p/{product}`                                                                           | Images, variants, price, offers, delivery promise for this area, seller options ("also sold by"), specs, warranty, linked services (installation), reviews, questions |
| Service category                   | `/{city}/s/{category}`                                                                          | Packages, add-ons, prices, what is included, professionals' standards, reviews, FAQs                                                                                  |
| Service package                    | `/{city}/s/{category}/{package}`                                                                | Details, customisation, slot picker, price breakdown                                                                                                                  |
| Cart                               | `/cart`                                                                                         | Products by seller and shipment, services by slot, coupons, delivery fee, taxes, savings                                                                              |
| Checkout                           | `/checkout`                                                                                     | Address (area check), slot and delivery speed, payment method, order summary                                                                                          |
| Order and booking confirmation     | `/order/{id}/placed`                                                                            | Summary, next steps, add more                                                                                                                                         |
| My orders and bookings             | `/account/orders`, `/account/bookings`                                                          | Status, track, invoice, cancel, return, reschedule, rate, reorder, help                                                                                               |
| Tracking                           | `/track/{id}`                                                                                   | Live map for rider or professional, timeline                                                                                                                          |
| Account                            | `/account`                                                                                      | Profile, addresses, payments, wallet, membership, referrals, notifications, language, privacy (download or delete data)                                               |
| Help                               | `/help`                                                                                         | Help topics, chat, call back, ticket status, grievance officer                                                                                                        |
| Membership                         | `/plus`                                                                                         | Plans, benefits, subscribe                                                                                                                                            |
| Offers                             | `/offers`                                                                                       | Current coupons and deals for the area                                                                                                                                |
| Store or professional profile      | `/{city}/store/{seller}`, `/{city}/pro/{id}`                                                    | Seller catalogue, ratings; professional profile (Option, if customer choice is switched on)                                                                           |
| Sell on GETITALL, Become a partner | `/partners`, `/partners/apply`                                                                  | Benefits, requirements, application form per partner type                                                                                                             |
| Company pages                      | `/about`, `/careers`, `/blog`, `/contact`                                                       | CMS-managed                                                                                                                                                           |
| Legal                              | `/terms`, `/privacy`, `/returns-policy`, `/cancellation-policy`, `/grievance`, `/seller-policy` | Required by Consumer Protection (E-Commerce) Rules and DPDP Act                                                                                                       |
| Sign in and sign up                | `/login`                                                                                        | Mobile OTP, email, Google, Apple                                                                                                                                      |

### Partner workspace (partners.getitall.in)

One login; menus appear according to the organisation's capabilities (supplier, distributor, service, centre) and the staff member's permissions.

| Menu           | Pages                                                                                               |
|----------------|-----------------------------------------------------------------------------------------------------|
| Home           | Today's tasks, alerts, performance summary                                                          |
| Orders         | New, to pack, ready, shipped, delivered, returns, cancelled                                         |
| Jobs (service) | Unassigned, scheduled, in progress, completed, rework, calendar                                     |
| Catalogue      | Products, SKUs, offers, service packages, bulk upload, approvals status                             |
| Inventory      | Stock by location, movements, receive, counts, transfers, purchase orders, low-stock                |
| Team           | Staff, roles, technicians, schedules, attendance                                                    |
| Finance        | Earnings, payouts, statements, invoices, credit notes, commissions, tax certificates (TDS, TCS)     |
| Performance    | Ratings, on-time rate, cancellations, penalties, incentives                                         |
| Learning       | Courses, certificates, policies                                                                     |
| Support        | Tickets with Core Eye, disputes                                                                     |
| Settings       | Business profile, KYC, bank, locations, service areas, hours, holiday mode, notifications, API keys |

### Field app (technician and rider)

Today's jobs or trips, job detail with map, start with OTP, checklist and photos, add extras, collect payment, complete; earnings, availability, kit and parts, training, SOS, offline sync.

### Core Eye console (console.getitall.in)

One console; each department sees only its menus and scope. Global search (order, booking, customer, partner, SKU) is on every page, results filtered by permission.

| Menu group            | Pages                                                                                        |
|-----------------------|----------------------------------------------------------------------------------------------|
| Overview              | Owner and leadership dashboard, city scorecards                                              |
| Operations            | Control tower, areas and availability, capacity and slots, dispatch and assignment, launches |
| Catalogue             | Categories, attributes, products, service packages, approvals, content quality               |
| Partners              | Applications, verification, organisations, performance, academy                              |
| Supply chain          | Locations, stock, receiving, counts, transfers, purchase orders, returns grading             |
| Logistics             | Shipments, riders, couriers, cash on delivery                                                |
| Customers and support | Customers, tickets, conversations, refunds, grievances                                       |
| Trust and risk        | Risk flags, holds, suspensions, incidents, review moderation                                 |
| Finance               | Payments, refunds, ledgers, payouts, invoices, tax, reconciliation, commission rules         |
| Marketing             | Campaigns, coupons, banners, membership, referrals, notifications                            |
| Content               | Pages, menus, home page layout, help articles, policies                                      |
| Reports               | Department reports, exports, scheduled reports                                               |
| Admin                 | Settings centre, people and roles, geography, feature switches, integrations, audit log      |
| Developer             | API keys, webhooks, logs, jobs, system health (technical roles only)                         |

## Admin settings centre

The settings centre is one console area with 20 groups; each item below is editable at the scopes shown, versioned, and marked MC where a second approver is required. Defaults are starting values only.

| Group                        | Settings (examples, all editable)                                                                                                                                                                                                                                              | Scopes                       | Default                            | MC                       |
|------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|------------------------------|------------------------------------|--------------------------|
| 1\. Company and brand        | Legal entities, GSTIN per state, brand name, logo, colours, fonts, support phone and email, grievance officer                                                                                                                                                                  | Platform, state              | Core Eye entity per state          | Yes (legal)              |
| 2\. Geography                | Countries, states, cities, areas (pincodes or map polygon), centres; launch status per level (planned, pre-launch, pilot, live, paused, closed); served areas per centre                                                                                                       | All levels                   | Planned                            | Yes (go-live)            |
| 3\. Availability             | Category, service package and product on or off per area; delivery speeds per area; hours per area and centre                                                                                                                                                                  | Area, centre                 | Off until switched on              | No                       |
| 4\. Business model           | Marketplace, own inventory or hybrid per category; who issues invoices (seller, platform as agent, platform as reseller)                                                                                                                                                       | Category, city               | Marketplace; seller invoices goods | Yes                      |
| 5\. Catalogue                | Category tree, attributes and filters per category, units, variant options, product approval needed (yes or no), image rules, duplicate checks                                                                                                                                 | Platform, category           | Approval on                        | No                       |
| 6\. Pricing and fees         | Price levels allowed (platform to centre), price guardrails (max change %), delivery fee table, small-order fee, surge and night charges, convenience fee, membership prices                                                                                                   | Platform to centre, category | No surge                           | Yes above guardrail      |
| 7\. Commission and payouts   | Commission % by category, partner, city; fixed fees; payout cycle (daily, weekly); minimum payout; hold rules (new partner, bank change); penalties and incentives                                                                                                             | Category, partner, city      | Weekly payout                      | Yes                      |
| 8\. Tax                      | HSN or SAC and rate per category, place of supply rules, TCS and TDS rates, s.9(5) categories, invoice numbering series, e-invoice switch                                                                                                                                      | Platform, state, category    | CA-confirmed values                | Yes                      |
| 9\. Payments                 | Gateways and credentials, routing order per city and category, methods on or off (UPI, cards, COD, pay after service, EMI, BNPL), COD limits, refund mode (source or wallet), wallet rules                                                                                     | Platform, city, category     | Two gateways; COD on with limit    | Yes                      |
| 10\. Orders and returns      | Cart hold time, multi-seller cart, mixed product and service cart, cancellation windows and fees, return windows per category, replacement allowed, auto-refund rules, order acceptance time limit                                                                             | Category, city               | Mixed cart on; 10 min hold         | No                       |
| 11\. Services and scheduling | Slot grid (30 or 60 min), lead time, booking horizon (days ahead), capacity per area per slot, assignment mode (auto, manual, customer picks professional), assignment rules (skill, rating, distance, load, fairness), late and no-show rules, rework window, extras approval | Area, service category       | Auto assign; 30 min grid           | No                       |
| 12\. Logistics               | Own riders or couriers per area, courier priority, weight and size slabs, pickup times, proof of delivery type (OTP, photo), failed-delivery attempts, return pickup                                                                                                           | Area, centre, category       | Courier plus partner self-ship     | No                       |
| 13\. Inventory               | Reservation hold, reorder levels, count frequency, write-off limits, batch and expiry required, serial numbers required, FEFO picking                                                                                                                                          | Category, location           | Expiry on for food                 | Yes for write-off limits |
| 14\. Partners                | Required documents per partner type, verification steps, training required before first job, performance thresholds, auto-suspend rules, contract templates                                                                                                                    | Partner type, category, city | Manual verification                | Yes (suspension rules)   |
| 15\. Customers               | Sign-up methods, KYC for high-value orders, membership plans, referral rewards, loyalty points, blocked customers                                                                                                                                                              | Platform, city               | OTP sign-up                        | No                       |
| 16\. Marketing and content   | Coupons and budgets, campaigns, banners and home sections per area, push and email limits per day, SEO titles, menus, legal pages                                                                                                                                              | Area, city, platform         | None                               | Yes (coupon budget)      |
| 17\. Notifications           | Event to template mapping per channel (SMS, WhatsApp, email, push, in-app), languages, quiet hours, DLT template IDs, sender IDs                                                                                                                                               | Platform, city               | Order events on                    | No                       |
| 18\. Security and access     | Departments, roles, levels, approval limits, permission matrix, password and session rules, two-factor, IP allow lists for console, data masking, data retention periods, break-glass access                                                                                   | Platform, department         | Two-factor for staff               | Yes                      |
| 19\. Integrations            | Providers per adapter (payment, SMS, email, WhatsApp, maps, courier, storage, search, KYC, e-invoice, accounting), credentials, webhooks, partner API keys                                                                                                                     | Platform, city               | One per type                       | Yes                      |
| 20\. System                  | Languages and currencies, time zone, maintenance mode per app, app minimum versions, feature switches, rate limits                                                                                                                                                             | Platform                     | English and Hindi plus Kannada     | Yes (maintenance)        |

**Every settings page has the same controls:** search; effective value with source scope; edit with reason; schedule; preview or simulate; submit for approval; version history with compare and roll back; export and import (for bulk changes across areas).

## Customer and partner dashboards

Every dashboard follows one layout: an action queue at the top (what needs doing now), key numbers with a date and area filter, then detail lists. Admins can add, remove and reorder widgets per role, and set alert thresholds per scope.

### Customer account

| Aspect   | Detail                                                                                                                                        |
|----------|-----------------------------------------------------------------------------------------------------------------------------------------------|
| Shows    | Active orders and bookings with live status, upcoming service visits, wallet and membership balance, offers for the area, reorder suggestions |
| Features | Track, cancel, return, reschedule, rate, download invoice, chat with support, reorder, share referral, manage family members (Option)         |
| Options  | Filter orders by type (product, service), status, date; language; dark mode                                                                   |
| Controls | Approve or reject extra service charges; choose refund to source or wallet; block a professional from future jobs                             |
| Settings | Addresses, payment methods, notifications per channel, privacy (consents, download data, delete account)                                      |

### Supplier (brand or manufacturer)

| Aspect   | Detail                                                                                                                                                                              |
|----------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Shows    | Products pending approval, sell-through by area and distributor, stock cover days across distributors, price compliance alerts (sold below minimum), ratings and returns by product |
| Features | Create and edit product master and SKUs, bulk upload, authorise or revoke distributors per area, send purchase orders or accept distributor POs, run trade schemes, recall a batch  |
| Options  | Filter by brand, category, state, city, area, distributor, date                                                                                                                     |
| Controls | MRP and minimum selling price, authorised areas, product visibility, warranty terms                                                                                                 |
| Settings | Brand profile, team and permissions, notification rules, integration with their ERP                                                                                                 |

### Distributor (seller)

| Aspect   | Detail                                                                                                                                                                                                        |
|----------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Shows    | New orders with acceptance countdown, orders to pack and hand over, returns to receive, low and out-of-stock items, today's sales, payout due, performance score (on-time, cancellation, rating)              |
| Features | Accept or decline, pack and print labels and invoices, hand over to rider or courier, receive stock, counts, transfers, purchase orders to supplier, manage offers and prices, view statements, raise tickets |
| Options  | Filter by location, status, delivery speed, date; bulk actions; export                                                                                                                                        |
| Controls | Pause store or a location, holiday mode, delivery radius, order cut-off times, which delivery modes to use                                                                                                    |
| Settings | Business profile and KYC, bank, locations and hours, staff and permissions, invoice details, notification rules                                                                                               |

### Service provider (individual)

| Aspect   | Detail                                                                                                                                                                                                           |
|----------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Shows    | Today's jobs in order with route, next job countdown, earnings today and this week, rating and quality score, pending training, kit stock                                                                        |
| Features | Accept or decline job, navigate, call or chat customer (masked number), start with OTP, checklist and photos, add extras for approval, record parts used, collect payment, complete, request leave, buy kit, SOS |
| Options  | Calendar or list view, language, offline mode                                                                                                                                                                    |
| Controls | Go online or offline, block days, set working areas and hours within allowed limits                                                                                                                              |
| Settings | KYC, bank, skills and certificates, vehicle, notifications                                                                                                                                                       |

### Service company (agency)

| Aspect   | Detail                                                                                                                                 |
|----------|----------------------------------------------------------------------------------------------------------------------------------------|
| Shows    | Unassigned jobs, technicians on duty and their location, late jobs, ratings by technician, revenue and payouts                         |
| Features | Assign and reassign own technicians, add technicians (they then complete KYC and training), manage shifts, view each technician's jobs |
| Options  | Filter by area, service category, technician, date                                                                                     |
| Controls | Suspend own technician, set capacity per area, accept or decline job types                                                             |
| Settings | Company KYC, bank, service areas, team roles                                                                                           |

### Centre partner (store, salon, dark store, hub)

| Aspect   | Detail                                                                                            |
|----------|---------------------------------------------------------------------------------------------------|
| Shows    | Today's appointments by chair or bay, walk-ins, quick orders to pick, stock alerts, staff present |
| Features | Appointment calendar, walk-in billing, pick and pack, receive stock, staff attendance             |
| Options  | Day or week view, filter by staff or service                                                      |
| Controls | Open or close the centre, capacity per hour, pause quick delivery                                 |
| Settings | Hours, services offered at the centre, staff, printers and scanners                               |

### Delivery rider

| Aspect   | Detail                                                                                                  |
|----------|---------------------------------------------------------------------------------------------------------|
| Shows    | Next pickup and drop, route, cash in hand, trips and earnings today                                     |
| Features | Accept trip, scan at pickup, proof of delivery (OTP, photo), failed-delivery reasons, deposit cash, SOS |
| Controls | Go online or offline, break                                                                             |
| Settings | KYC, vehicle, bank, language                                                                            |

## Core Eye department dashboards

Each department has its own dashboard in the console, limited to its geography scope. All share the same filters (date range, state, city, area, centre, category, partner, channel), saved views, export to CSV or Excel, scheduled email reports, and alert thresholds that the department head sets.

| Dashboard                         | Shows (queues and key numbers)                                                                                                                                                             | Actions                                                                                                         | Controls                                                                                | Settings it owns                                           |
|-----------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------|------------------------------------------------------------|
| Owner and leadership              | Gross order value, orders and bookings, revenue, contribution margin per order, cash position, new and repeat customers, ratings, incidents, city scorecards, pending high-value approvals | Drill into any city or department, approve above-limit items                                                    | Open, pause or close a state or city; break-glass access (logged)                       | Company targets, approval limits for heads                 |
| Platform admin                    | Pending access requests, settings awaiting approval, integration health, failed jobs, recent configuration changes                                                                         | Manage people, roles, departments, geography, feature switches, integrations                                    | Activate or deactivate any user, setting or feature                                     | Settings centre groups 1, 2, 18, 19, 20                    |
| City operations and control tower | Live map of orders, riders and professionals; late and at-risk orders and visits, worst first, with next action; slot fill rate by area; unassigned jobs; partner availability now         | Reassign job, call partner or customer, extend promise, trigger compensation, bulk message an area              | Pause an area, category or service; change capacity; turn surge on or off within limits | Availability, capacity, service levels (groups 3, 11)      |
| Category management               | Sales, margin, stock cover and search misses by category and area; products pending approval; price alerts                                                                                 | Approve products, set prices and guardrails, plan promotions, add categories and attributes                     | Hide or delist a product; block a seller from a category                                | Catalogue and pricing (groups 5, 6)                        |
| Service category and quality      | Rating, rework rate, complaint rate, on-time arrival by service and area; audit results; top and bottom professionals                                                                      | Create packages and checklists, schedule audits, assign retraining                                              | Remove a package from an area, require recertification                                  | Service packages, checklists, quality thresholds           |
| Partner onboarding and accounts   | Applications by stage and age, documents to verify, partners near activation, partner health scores                                                                                        | Verify KYC and bank, sign contracts, activate (by a different person than the onboarder), schedule training     | Reject or put on hold an application                                                    | Required documents, verification steps (group 14)          |
| Partner academy                   | Trainees by course and stage, pass rates, certificates expiring, kit issue                                                                                                                 | Create courses and tests, record attendance, issue certificates and kits                                        | Block job access until certified                                                        | Course catalogue, certificate validity                     |
| Supply chain and warehouse        | Inbound due, receipts pending, pick and pack queue, stock accuracy, expiring stock, write-offs pending, location capacity                                                                  | Receive, put away, pick, pack, count, transfer, grade returns                                                   | Approve adjustments within limit, freeze a location                                     | Inventory settings (group 13)                              |
| Procurement                       | Open POs, supplier fill rate, lead times, spend                                                                                                                                            | Raise and approve POs within limit, compare quotes                                                              | Hold a supplier                                                                         | Supplier terms, PO approval limits                         |
| Logistics                         | Shipments by state, courier performance, failed deliveries, return-to-origin rate, rider utilisation, cash on delivery outstanding                                                         | Allocate courier, plan rider shifts, reattempt, verify cash deposits                                            | Switch courier per area, block a rider                                                  | Logistics settings (group 12)                              |
| Customer experience               | Open tickets by priority and SLA age, first response and resolution time, CSAT, top contact reasons, grievances with legal deadlines                                                       | Reply, call, refund or credit within level limit, escalate, merge tickets                                       | Close, reopen, assign; mark customer as VIP or abusive                                  | Canned replies, SLA targets, refund limits per level       |
| Trust, safety and risk            | Risk alerts (payment, promo abuse, fake reviews, collusion), holds, safety incidents and SOS live, suspended partners                                                                      | Investigate, hold or release orders and payouts, suspend partner or customer, moderate reviews                  | Add rules and blocklists, set auto-hold thresholds                                      | Fraud rules, safety protocols                              |
| Finance                           | Collections, refunds, payouts due and paid, reconciliation breaks (gateway, bank, COD), ledger balances, tax payable (GST, TCS, TDS), commission earned                                    | Prepare payouts (maker), approve payouts (checker), resolve breaks, issue credit notes, export to Tally or Zoho | Hold a partner's payouts, change gateway routing (with approval)                        | Commission, payouts, tax, payments (groups 7, 8, 9)        |
| Legal and compliance              | Data requests (access, correction, deletion) with deadlines, law-enforcement requests, policy versions, licence expiries                                                                   | Fulfil data requests, publish policy versions, record consents                                                  | Legal hold on accounts or records                                                       | Legal pages, retention periods, consent texts              |
| Marketing and growth              | Traffic, conversion funnel, coupon spend versus budget, campaign results, membership and referral growth                                                                                   | Create campaigns, coupons, banners, push and email; A/B tests                                                   | Pause a campaign or coupon                                                              | Marketing and content, notification limits (groups 16, 17) |
| Catalogue content                 | Listings with missing attributes or poor images, duplicates, translation gaps                                                                                                              | Edit content, merge duplicates, request partner fixes                                                           | Unpublish a listing                                                                     | Content quality rules                                      |
| B2B sales (Option)                | Corporate accounts, pipeline, credit used, contract renewals                                                                                                                               | Create accounts, contract prices, quotes                                                                        | Credit limit (with finance approval)                                                    | Contract templates                                         |
| HR                                | Staff joiners, movers, leavers; access pending; training compliance                                                                                                                        | Start onboarding or exit, request access changes                                                                | Trigger account deactivation                                                            | Staff departments and positions                            |
| Data and analytics                | KPI catalogue, data freshness, report usage                                                                                                                                                | Build dashboards and reports, define KPIs                                                                       | Approve KPI definition changes                                                          | KPI dictionary                                             |
| Internal audit                    | Sample lists (refunds, write-offs, payouts, access changes), exceptions                                                                                                                    | Read, comment, raise findings                                                                                   | None (read only)                                                                        | Audit plans                                                |
| Engineering, DevOps and security  | Uptime, errors, latency, deploys, queue depth, cost, vulnerabilities, access reviews                                                                                                       | Deploy, roll back, rotate secrets, run jobs                                                                     | Maintenance mode, rate limits, emergency feature switch                                 | System and integration technical settings                  |

## Build phases

Nine phases take GETITALL from design to a scaled platform; each phase ends in a working, demonstrable slice and a gate that must pass before the next begins. Durations are estimates for a core team of 10 to 14 with AI coding support: about 9 to 11 months to a live pilot, with Phases 3 and 4 able to run in parallel as two squads.

_Diagram: build phases · 9 phases, 9 gates (shown in the live document)._

| Phase                      | Estimate     | Deliverables                                                                                                                                                                                                                                                                  | Exit gate (acceptance)                                                                                                                          |
|----------------------------|--------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------|
| 0 Foundations and design   | 4 weeks      | Decision records D-6 to D-9, commerce-engine spike, full data model, API contract, design system in Figma, wireframes of every page in the website blueprint, monorepo, CI/CD, dev, staging and production environments, threat model                                         | Owner signs design; a hello-world release deploys to all three environments and rolls back                                                      |
| 1 Platform core            | 6 weeks      | Identity (OTP, staff SSO, two-factor), departments, roles, levels and permission matrix, geography tree with area polygons, settings engine (scopes, versions, schedule, maker-checker), feature switches, audit log, notification adapters, console shell with global search | An admin creates a state, city, areas, departments and users and changes settings with approval, all without a developer; permission tests pass |
| 2 Catalogue and partners   | 6 weeks      | Category tree, attributes, products, SKUs, service packages and add-ons, bulk upload, approvals, prices by scope, area availability switches, partner application, KYC and bank verification, contracts, partner workspace (profile, team, catalogue), academy basics         | Partners onboarded and verified in two test areas; customers in Area A see different products and services from Area B                          |
| 3 Product commerce         | 8 weeks      | Search, product pages, unified cart, checkout, two payment gateways behind one adapter, order split by seller, stock locations and ledger, reservations, distributor order flow, courier adapter, tracking, returns and refunds, GST invoices and credit notes                | A real-money test order goes from search to delivered to returned to refunded, with correct stock, invoice and credit note                      |
| 4 Service commerce         | 8 weeks      | Slot grid and capacity, booking, auto and manual assignment rules, field app (offline, OTP start, checklist, photos, extras, parts), rework, quotes after inspection, ratings, SOS                                                                                            | A booking goes from slot choice to assigned, completed with extras, rated, and reworked, in two areas with different services                   |
| 5 Money, support and trust | 6 weeks      | Commission and fee rules, payouts with maker-checker, TCS, TDS and s.9(5) withholding, daily reconciliation with gateways and bank, COD remittance, helpdesk with SLAs, refunds within limits, grievance flow, fraud rules, holds, suspensions                                | A week of test orders and bookings reconciles to the rupee; every payout traces to its lines; support SLAs measured                             |
| 6 Apps, growth and insight | 6 weeks      | Customer and partner mobile apps (Android first), coupons, offers, membership, referrals, campaigns, CMS and home page per area, every department dashboard, scheduled reports                                                                                                | Full pilot-day drill: 200 simulated orders and bookings, every dashboard shows correct numbers                                                  |
| 7 Pilot launch             | 4 to 6 weeks | Penetration test and fixes, load test, CA and lawyer sign-off, DPDP and consumer-law checks, runbooks, staff training, 3 to 5 areas live with invited customers                                                                                                               | 4 weeks with 95% on-time delivery and visits, zero unreconciled payouts, support first response within 15 minutes                               |
| 8 Scale                    | Ongoing      | More areas and cities via the launch checklist, centres and dark stores, quick delivery, own warehouse and riders, B2B accounts, partner API and webhooks, ONDC adapter, data warehouse, personalisation                                                                      | Each new city passes the launch checklist; cost per order falls as volume grows                                                                 |

**How each phase is built.** Two-week sprints; each sprint ends with a demo on staging. Work is cut as thin end-to-end slices (one screen, its API, its data, its permission, its tests), never as a layer at a time. Nothing goes to production without the quality gates in the last section.

## Open decisions as settings, and quality gates

The 14 decisions in the requirements document do not block the build: each is either a setting with a default (changeable later by the admin) or a technical choice the build starts on with a reversible default.

| Decision                                 | Handled as                          | Default the build starts with                                                                   | Can change later by           |
|------------------------------------------|-------------------------------------|-------------------------------------------------------------------------------------------------|-------------------------------|
| D-1 Business model per category          | Setting (group 4)                   | Marketplace for all categories                                                                  | Admin, with approval          |
| D-2 First state, city, areas, categories | Setting (groups 2, 3)               | Karnataka, Bengaluru, 3 to 5 areas, 1 to 2 product and 2 to 3 service categories (placeholders) | Admin                         |
| D-3 Delivery promises                    | Setting (groups 3, 12)              | Scheduled and same day; quick delivery switched off                                             | Admin per area                |
| D-4 Unified and multi-seller cart        | Setting (group 10)                  | On                                                                                              | Admin                         |
| D-5 Professional model                   | Setting (group 14)                  | Individuals and agencies both allowed                                                           | Admin                         |
| D-6 Commerce engine                      | Technical, decided in Phase 0 spike | Two-week trial of Medusa or Vendure versus own modules; pick by result                          | Architect, owner signs        |
| D-7 Languages and frameworks             | Technical                           | TypeScript, NestJS, Next.js, React Native                                                       | Architect, owner signs        |
| D-8 Cloud and database                   | Technical, portable                 | Indian region of a major cloud, managed PostgreSQL                                              | Architect; portable by design |
| D-9 Identity and permissions             | Technical                           | Keycloak or Zitadel, permission library with roles as data                                      | Architect                     |
| D-10 Payment gateways                    | Setting (groups 9, 19)              | Two gateways behind one adapter                                                                 | Admin, with approval          |
| D-11 Logistics                           | Setting (groups 12, 19)             | One courier aggregator plus partner self-delivery; own riders later                             | Admin                         |
| D-12 Departments, levels, limits         | Setting (group 18)                  | As in the requirements document                                                                 | Admin, with approval          |
| D-13 Carry-over from 0.16                | Phase 0 review                      | Rules carried as specifications and tests, not code                                             | Owner                         |
| D-14 Team and budget                     | Owner decision                      | Core team of 10 to 14 (requirements document)                                                   | Owner                         |

### Quality gates for every phase

- All acceptance tests for the phase pass in CI, plus end-to-end tests of every earlier phase

- Permission tests: each role can do only what the matrix allows

- Every new setting has a default, range, owner, history and (if risky) maker-checker

- Security scan clean (dependencies, containers, OWASP checks)

- Load test at 3 times the phase's expected volume

- Backup restore drill done

- Accessibility check (WCAG 2.2 AA) on new screens

- Runbook and user guide updated for new screens

- Owner demo and sign-off
