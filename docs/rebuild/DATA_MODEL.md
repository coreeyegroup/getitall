# GETITALL data model (Phase 0 draft)

The logical model for every module in the blueprint, built from the twelve data domains in the requirements
("How department data connects"). It fixes the **shape** (entities, keys, ownership, relations and rules); exact
columns are finalised in each module's migration, phase by phase, through review. Status: draft for owner and
architect review; nothing here is a migration yet.

## Conventions (apply to every table)

| Rule | Why |
|---|---|
| One PostgreSQL schema per module (`identity`, `geography`, `settings`, `catalogue`, ...); only that module's database role may write it | Enforces "each module is the only writer of its own tables" in the database, not just in code; makes a later split into services possible |
| Primary key `id uuid` generated as UUID version 7 (time-ordered); human references (`ORD-2026-000123`) are separate columns | No guessable sequential IDs in URLs; sorting by time stays cheap |
| Money `bigint` in paise with a `currency char(3)` column; rates in basis points `integer` | No floating point in money (AGENTS.md) |
| Every row has `created_at`, `created_by`, `updated_at`, `updated_by`, `version integer` (optimistic locking) | Who changed what; no lost updates when two admins edit |
| Business-configurable rows carry a **scope**: `scope_level` (platform, state, city, area, centre) and `scope_id`; plus `category_id` or `partner_id` where relevant; the most specific scope wins | One model for prices, settings, availability and limits (blueprint "configuration engine") |
| Rules and prices are **versioned**: `valid_from`, `valid_to`, `status` (draft, pending approval, active, retired), `approved_by` | History kept; scheduled changes; maker-checker |
| Money and stock change only by **append-only ledger rows**; balances are computed or kept in summary tables updated in the same transaction | Traceability to the rupee and unit |
| Every write produces an **audit row** in the same transaction (`audit.entries`, append-only by trigger) | Required by every department and by law |
| Personal data (phone, email, address, KYC numbers) in dedicated columns marked in a data catalogue; KYC numbers encrypted at application level; masked by default | DPDP, least privilege, "reveal logged" |
| Status fields are enumerations owned by the module's state machine; transitions recorded in a `*_events` table | Explains every order, booking and payout history |
| No foreign keys **across** module schemas; cross-module references are IDs checked by the owning module's service | Keeps modules independent; foreign keys inside a module are mandatory |
| Additive migrations only; the previous release must run on the new schema | Automatic rollback stays safe (deploy) |

## Modules and their main entities

### identity (Platform administration)
- `person` (one human), `account` (login identity: phone, email, staff SSO subject), `session`, `device`, `consent`
  (purpose, version, given/withdrawn at).
- `department`, `role` (department + name + level L1 to L4 or viewer), `permission` (resource + action, declared by
  modules), `role_permission`.
- `role_assignment` = person + role + **scope** (geography node) + optional `organisation_id` + valid dates; the
  basis of every access check.
- `approval_limit` (department, level, action, scope, amount in paise) as a versioned setting.
- `approval_request` (maker, checker, subject, payload hash, decision) used by every maker-checker flow.

### geography (Platform administration; city operations for own areas)
- `country` → `state` (GST state code) → `city` → `area` (pincodes list, PostGIS polygon, lifecycle status: planned,
  pre-launch, pilot, live, paused, closed) → `centre` (type: warehouse, dark store, partner shop, service hub,
  salon, training centre).
- `centre_service_area` (centre serves area, with distance and time limits).
- `area_availability` (area + category / service package / product + on/off + delivery speeds + slot capacity
  reference), versioned and scoped.
- `launch_checklist` and items per area or city.

### settings (Platform administration)
- `setting_definition` (key, type, default, allowed range, owner department, risky flag needs maker-checker; declared
  by modules in code).
- `setting_value` (definition + scope + category/partner + value + valid dates + status + approver).
- `feature_switch` (same shape as a boolean setting with rollout percentage).

### partners (Partner onboarding; academy for certificates)
- `organisation` with capabilities (supplier, distributor, service company, centre partner, logistics), legal name,
  GSTIN, PAN (encrypted), status.
- `partner_member` (person in organisation with partner role), `kyc_document`, `bank_account` (verified flag,
  penny-drop result), `contract` (version, signed at), `coverage` (areas served), `skill`, `certificate`,
  `performance_score`.

### catalogue (Category management; service category)
Built in 0.22.0 (migration 004): `categories` (one tree, `path uuid[]`, kind product, service or both, HSN/SAC, GST
rate in basis points, packaged-goods flag, return days, buyer types, seller documents), `attributes`, `brands`,
`skills`, `items` (status draft, live, paused, retired; live `content` plus a `draft` working copy and review state),
`variants` (MRP in paise, net quantity, barcode, dimensions, duration for service options), `packs` (units, buyer
types, minimum, maximum and step quantities), `addons`, and `availability` (append-only switches by subject and
place: on, off, inherit, buyer types, dates). The earlier plan below remains the direction for offers (0.24.0).

### fulfilment, invoicing and refunds (built in 0.28.0, migration 010)
- `fulfilment.shipments` (SH-…, one per dispatched order: courier adapter, courier name, AWB unique per courier,
  tracking link, the locations the stock left, status, cash to collect, delivered time), `fulfilment.tracking`
  (append-only), `fulfilment.returns` (RT-…: status requested, approved, rejected, received; reason, restocked, totals)
  and `fulfilment.return_lines` (append-only: order line, quantity, units, amounts).
- `invoicing.counters` (next number per series: seller prefix `GI` or `P<partner number>`, financial year, `C` for
  credit notes), `invoicing.documents` (tax invoice or credit note, never edited: number of at most 16 characters,
  financial year, order, return, invoice it credits, seller and buyer names, GSTINs and addresses, seller state, place
  of supply, intra- or inter-state, taxable, CGST, SGST, IGST, total), `invoicing.lines` (per order line, never edited).
- `payments.refunds` (RF-…: payment, order, return, cause rejected, cancelled, returned or late payment, amount, route
  gateway or bank transfer, status, gateway refund id, bank reference, approval); refunds also write negative
  `payments.entries`.

### orders and payments (built in 0.27.0, migration 009)
- `orders.checkouts` (CO-…, buyer and account, cart, delivery area, address and phone, online or cash on delivery,
  totals, status, idempotency key, expiry), `orders.orders` (OD-…, one per seller, status, totals), `orders.lines`
  (variant, pack, quantity, units, frozen names, HSN, GST rate, prices with and without GST, price list, offer, return
  days), `orders.events` (append-only history).
- `payments.payments` (one per checkout: method, gateway, gateway order and payment ids, amount, captured, status),
  `payments.events` (each gateway message once, with its outcome), `payments.entries` (append-only money ledger).

### inventory and cart (built in 0.26.0, migration 008)
- `inventory.locations` (code, kind, partner or GETITALL, place it serves with everything below it, extra places,
  pincode, priority, status), `inventory.movements` (append-only: kind, change of on hand and reserved, the level after,
  reason, reference, actor, approval), `inventory.levels` (on hand, reserved, reorder level; never negative, reserved
  never above on hand), `inventory.reservations` (location, variant, units, reference, held, released or dispatched,
  expiry).
- `cart.carts` (one open cart per person and account; delivery area and pincode), `cart.lines` (variant, pack,
  quantity; no prices: every view re-prices).

### academy, assortments, AMC templates, imports (built in 0.25.0, migration 007)
- `academy.modules` and `academy.tests` (per skill; questions with options and the right answer, pass mark),
  `attempts` (answers, score, passed; per test version), `skill_grants` (person, skill, from a test or a trainer, note,
  expiry, revoked with a reason; one current grant per person and skill).
- `catalogue.assortments`, `assortment_items`, `assortment_targets` (an account or buyer group; limiting or listing),
  `catalogue.amc_templates` (covered services, visits, response hours, parts, prices a year and month in paise, per
  site, buyer types; draft, active, retired).
- `imports.batches` (IMP-…, category, columns, mode, status checked, applied or reverted, counts, approval),
  `imports.rows` (each row as uploaded with its errors), `imports.items` (what each item was before and after, to
  revert, and the version the import left).

### partners (built in 0.24.0, migration 006)
- `partners.partners` (number PT-…, legal and trade name, constitution, types, the place that looks after it,
  contacts; status applicant, active, suspended, closed; business details verification; activation by a second
  person; payout hold and its reason), `tax_ids` (PAN, GSTIN, Udyam), `bank_accounts` (holder, IFSC, last four,
  the number sealed with AES-256-GCM, current or replaced), `documents` (type code, optional category or brand,
  number, issue and expiry dates, file link). Each part carries its own check status, reason, who entered it and
  who checked it; `verifications` keeps every decision (append-only).
- `agreement_versions` (per partner type: text, commission, fees; draft, published, retired; one published per
  type) and `acceptances` (version, person, on behalf or not, IP, browser, time).
- `staff` (person and role at the partner), `categories` (requested, approved, rejected, removed), `coverage`
  (place and optional pincodes), `offers` (item, optional place, the partner's price list or none, minimum order,
  lead time; active, paused, retired).
- Foreign keys added: `pricing.price_lists.seller_id` and `catalogue.brands.owner_partner_id` → `partners.partners`.

### accounts and pricing (built in 0.23.0, migration 005)
- `accounts.organisations` (business or institution; type; legal name; PAN; the place that looks after it; status
  pending, active, suspended, closed; verification by a second person; payment terms and buying rules as JSON,
  recorded only), `sites` (address, pincode and area, GSTIN, billing or delivery), `members` (person, role, sites),
  `agreements`, `buyer_groups` and `group_members` (people or accounts).
- `pricing.price_lists` (target everyone, a buyer type, a group or one account; place; seller: GETITALL now,
  partners from 0.24.0; GST included or not; validity; draft, active, retired), `price_lines` (variant, optional
  pack, price and struck-through price in paise, volume breaks, quantity rules, set by hand or by a rule),
  `price_rules`, `price_history` (append-only), `quotes` and `quote_lines` (options single or good, better, best).
- `category` (tree; type product or service), `attribute`, `category_attribute`.
- `product` → `sku` (variant, GTIN, HSN code, tax class, dimensions); `service_package` (duration, checklist, skill
  required, SAC code) → `add_on`; `bundle`; `media`.
- `offer` = seller organisation + SKU + stock location + condition; the thing a customer actually buys.
- `listing_review` (moderation and quality flags).

### pricing (Category management; finance; marketing)
- `price` (offer or service package + scope + amount + valid dates + status), `price_guardrail`.
- `commission_rule`, `fee_rule` (finance; scope, category, partner, basis points or fixed paise).
- `coupon`, `offer_campaign`, `membership_plan`, `membership`.

### inventory (Supply chain and warehouse; city operations for capacity)
- `stock_location` (in a centre; bins later), `stock_movement` (append-only: opening, receipt, reservation, release,
  pick, dispatch, return, damage, write-off, transfer, count adjustment; quantity, reason, actor), `stock_balance`
  (summary per SKU and location, updated in the same transaction).
- `reservation` (cart or order line, expiry), `batch` (expiry), `serial`.
- `purchase_order`, `goods_receipt`, `cycle_count`.
- `provider_availability`, `slot_capacity` (area + service + time window + capacity), `slot_hold`.

### cart and orders (system, with operations and support actions)
- `cart`, `cart_line` (offer or service package, price snapshot).
- `order` (customer, address snapshot with resolved area, invoice model fixed at checkout), `order_line`,
  `fulfilment_group` (seller + location), `shipment`, `cancellation`, `return_request`, `order_event`.

### bookings (system, with operations actions)
- `booking` (service package, area, slot), `visit` (provider assignment, OTP start, checklist results, photos,
  extras, parts used), `assignment_attempt`, `quote` (after inspection), `rework`, `booking_event`.

### logistics (Logistics)
- `trip`, `rider`, `shipment_event`, `proof_of_delivery`, `cash_collection`, `courier_booking` (adapter reference).

### payments and finance (Finance; the payments module writes payment events)
- `payment` (gateway adapter, amount, status), `payment_event` (webhooks, idempotency key), `refund`.
- `ledger_account` (chart of accounts per party), `ledger_entry` (journal: lines must balance to zero; append-only).
- `invoice`, `credit_note`, `tax_line` (GST, TCS, TDS, s.9(5)), `payout` (maker-checker), `settlement`,
  `reconciliation_item`.

### support, trust and risk (Customer experience; trust and safety)
- `ticket`, `conversation_message`, `sla_policy`, `goodwill_credit`, `grievance`.
- `rating`, `review`, `risk_rule`, `risk_flag`, `hold`, `suspension`, `safety_incident`.

### marketing and content (Marketing)
- `campaign`, `audience`, `banner` (scope), `cms_page`, `referral`, `notification_template`.

### notifications (system)
- `notification` (channel, template, recipient, status), `delivery_attempt` (adapter, provider response).

### analytics and audit (Data and analytics; audit written by all, changed by none)
- `audit.entries` (actor, action, subject, before and after hash, request ID, IP, time; append-only by trigger).
- `outbox_event` per module (transactional outbox, published to the worker and later to the warehouse).

### platform (Phase 0, exists now)
- `schema_migrations` (applied migrations with SHA-256 checksums) and `platform_release_log` (which release ran
  against the database, when, in which environment) from `db/migrations/001_platform_foundation.sql`.

## Key relationships

- A **person** acts only through **role assignments**; every API call resolves the caller's assignments for the
  geography and organisation of the record touched.
- A **customer address** resolves to exactly one **area**; the area decides availability, price scope and delivery
  promise; availability is checked at view, cart and payment with a short **reservation** or **slot hold**.
- An **order** splits into **fulfilment groups** per seller and location; a **booking** into **visits**.
- Every **payment, refund, commission, tax and payout** is a balanced **ledger entry** traceable to an order line or
  visit.
- Modules talk through services and **outbox events**, never through each other's tables.

## Open points for review

1. Customer and partner personal data in one `identity.person` or split per role (privacy vs. simplicity).
2. UUID version 7 generated in the application or the database (PostgreSQL 18 has `uuidv7()`).
3. Whether `analytics` reads a logical replica (later) or outbox events only (Phase 6 decision).
4. Carry-over of 0.16 rules (D-13): see `PHASE0.md` for the list turned into specifications and tests.
