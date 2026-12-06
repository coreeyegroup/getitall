# Get It All — Architecture

One Node.js 24 process (`app.mjs`) on `127.0.0.1:18981` under systemd, one SQLite database in the service's private
state directory, server-rendered HTML plus a JSON API (`/api/v1/…`, mobile under `/api/v1/mobile/…`). No containers,
brokers or caches (DEC-2). Releases are immutable directories under `/opt/getitall/releases/<git revision>`.

## Modules and table ownership

Each table has one writing module. Other modules read it or call the owner.

| Module | File | Owns (writes) | Notes |
|---|---|---|---|
| HTTP and pages | `app.mjs`, `*-pages.mjs` | nothing | Origin, CSRF, sessions, rendering. Never writes SQL directly. |
| Store and startup | `store.mjs`, `migrate.mjs` | `schema_migration`, legacy `sale`, `audit`, `journal`, `session` | Opens the database, runs migrations and backfills in one transaction, wires modules. |
| Identity and access | `accounts.mjs`, `account-control.mjs`, `access-gateway.mjs` | `named_*`, `identity_*` | Demo or named accounts; Cloudflare Access for the admin host. |
| Catalogue | `catalogue.mjs` | `category` (reads; settings adds), `catalogue_product`, `sku`, `sku_offer`, `distributor_offer`, `service_category` | DEC-7, DEC-11 (distributor `offer_sku`), search words (DEC-13). |
| Suppliers | `suppliers.mjs`, `settings-pages.mjs` | `supplier_authorisation`, `supplier_event`, `supplier_command`; supplier `catalogue_product` and `sku` rows through catalogue helpers | DEC-10, DEC-11. Workspace `/supplier`. |
| Fulfilment | `fulfilment.mjs` | `product_fulfilment`, `fulfilment_event`, `service_visit`, `city_service_level` | DEC-14, DEC-16. Called by the pilots inside their transactions; control tower `/operations`. |
| Partners | `partners.mjs` | `partner_profile`, `partner_bank_account`, `partner_document` (files in `documents/`), `partner_check`, `partner_event` | DEC-17, DEC-18. `/partner`, `/partner-review`, `/partner-document/:id`. The pilots call `requireVerified` and `payoutHold`. |
| Taxes | `taxes.mjs` | `tax_rule`, `city_tax_state`, `platform_tax_profile`, `tax_series`, `tax_document`, `tax_document_line`, `payout_statement`, `tax_event`, `invoice_model_rule`, `tax_subject_model`, `reseller_purchase` | DEC-19–21, DEC-25 (`withholding`, `posted`), DEC-26 (invoice models). The pilots call `sync` inside their transactions; `backfill` at start. `/tax`, `/tax-document/:id`, `/payout-statement/:id`; GST section in `/settings`. |
| Inventory | `inventory.mjs`, `inventory-pages.mjs` | `stock_location`, `stock_location_event`, `stock_movement`, `stock_applied`, `shipment_location`, `inventory_command`; `listing.units` | DEC-22. The product pilot calls `shipFrom`, `syncOrder` and `sync` inside its transactions; the legacy sale flow calls `sync`; `backfill` at start. `/inventory`. |
| Payment gateways | `gateways.mjs`, `payment-providers.mjs`, `gateway-pages.mjs` | `payment_route`, `gateway_health`, `payment_attempt`, `payment_webhook`, `settlement_instruction`, `provider_report`, `provider_report_line`, `recon_break`, `gateway_event`, `gateway_command`; `payment.provider` through payments.mjs | DEC-23–25. The pilots call `start`, `afterCapture`, `instruct` and `sync` inside their transactions; webhooks call the pilots' `providerCapture`. `/payments-setup`, `POST /api/v1/payment-webhook/<provider>`. |
| Availability | `availability.mjs` | `service_availability`; appointment `service_slot`/`listing` rows created at booking | DEC-15. Package page `/service-package/:id`. |
| Platform settings | `settings.mjs`, `settings-pages.mjs` | `settings_event`, `settings_command`, `platform_admin`, `organization_capability`, `supplier_member`; new `actor`, `organization`, `category` rows; `grant_scope` grants and revokes; draft `seller_review` / `service_provider_review` | DEC-12. Screen `/settings`. |
| Commission | `commission.mjs` | `commission_rule`, `commission_event`, `commission_command`, `commission_snapshot` | DEC-5. |
| Payments | `payments.mjs`, `lifecycle.mjs` | `payment`, `payment_event` | DEC-6. Pure projections in `lifecycle.mjs`. |
| Product orders | `product-pilot.mjs` | `product_*`, `seller_review`, product `listing` rows (price, stock) | Calls catalogue, commission, payments in its own transaction. |
| Service bookings | `service-pilot.mjs` | `service_*` (except `service_category`), service `listing` rows | Calls catalogue, commission, payments. |
| City rollout | `rollout.mjs` | `city_rollout*`, `city_invite`, `city_launch_reviewer` | Intake gates are also database triggers. |
| Dashboards | `dashboard-data.mjs`, `dashboard-pages.mjs` | nothing | Read models per role. |
| Operations | `backup.mjs`, `ops/*` | — | Snapshot/restore with integrity checks; install, update, rollback. |

## Transaction and idempotency pattern

Every command (`/product-action`, `/service-action`, `/commission-action`, `/rollout-action`) carries a client UUID
`commandId`. The owning module hashes the fields, runs `BEGIN IMMEDIATE`, replays the stored result for a repeated
UUID with the same fields, rejects it with different fields, and otherwise performs the change, its events, journal
lines, payment transitions and commission snapshot in the same transaction.

## Separate statuses (DEC-6)

| Question | Product order | Service booking | Owner in Stage 1 |
|---|---|---|---|
| Is the commitment alive? | order: awaiting_payment, confirmed, completed, expired, cancelled | booking: tentative, confirmed, completed, missed, expired, cancelled, closed | legacy `state` column, projected by `lifecycle.mjs` |
| Where is delivery / the visit? | fulfilment: awaiting_shipment … delivered | visit: unassigned, assigned, accepted, in_progress, done, no_show | shipments / legacy `state` |
| Where is the money? | payment state per charge | payment state per charge and per extra | `payments.mjs` |

## Migrations and rollback (DEC-4)

`db/001`–`006` keep their 0.8.0 existence checks; `migrate.mjs` records them as the baseline and applies `007+` in
order with a SHA-256 in `schema_migration`. A failed health check makes `ops/deploy.sh` switch back to the previous
release, which reopens the same database; that is why migrations are additive only and `user_version` stays 1. After
a rollback and a new forward deploy, `catalogue.backfill()` and `payments.backfill()` link rows the older release wrote.

## Money

Integer minor units (paise) everywhere; commission in integer basis points; fee per unit
`floor(price × bps / 10000)`. Double-entry journals per product order, service booking and legacy sale record
captures, earnings, refunds and payouts; payouts need a second finance person and are reconciled against a report.
