# GETITALL API contract (Phase 0)

One versioned HTTP API serves every front end (shop web and app, partner workspace, field app, console) and,
later, partners' own systems. The machine-readable contract is [`openapi.yaml`](openapi.yaml) (OpenAPI 3.1); it grows
with each module and the typed client in `packages/api-client` is generated from it (Phase 1).

## Conventions

| Topic | Rule |
|---|---|
| Base path | `/api/v1/...` for business endpoints; `/health` for operations (not versioned). A breaking change makes `/api/v2`; v1 keeps working for at least 6 months |
| Style | REST over JSON, resource nouns in plural (`/api/v1/areas/{id}/availability`), actions as sub-resources when they are state changes (`POST /api/v1/payouts/{id}/approve`) |
| IDs | UUID version 7 strings; human references (`ORD-…`) are fields, never path keys |
| Money | `{ "amount": 129900, "currency": "INR" }`, amount in paise as an integer; rates in basis points |
| Time | ISO 8601 in UTC with `Z`; the client shows local time (Asia/Kolkata by default, a setting) |
| Scope | Endpoints that act inside a geography take it from the record; list endpoints filter by `stateId`, `cityId`, `areaId`, `centreId`; the server always narrows results to the caller's role assignments |
| Pagination | Cursor based: `?limit=50&cursor=…` → `{ "data": [...], "nextCursor": "…" }`; limit at most 200 |
| Filtering and sorting | `?filter[status]=live&sort=-createdAt`; only declared fields |
| Idempotency | Every `POST` that creates money, stock or bookings requires `Idempotency-Key`; a repeat returns the first result |
| Concurrency | Updates send `If-Match: <version>`; a stale version gets `412` |
| Errors | RFC 9457 problem details: `{ "type", "title", "status", "detail", "code", "errors": [{ "field", "message" }], "requestId" }` |
| Authentication | `Authorization: Bearer <access token>` (short-lived) from the identity module or staff OpenID Connect (ADR 0004); refresh tokens only in secure HTTP-only cookies for web |
| Authorisation | Every endpoint declares its permission (`resource:action`); the guard checks role, scope and level; maker-checker endpoints refuse the maker as checker |
| Request ID | `X-Request-Id` accepted (8 to 64 word characters) or generated; returned on every response and written to logs and audit |
| Rate limits | Per caller and per IP at the gateway; `429` with `Retry-After` |
| Webhooks in | Each provider adapter verifies signatures, stores the raw event once by provider event ID, and processes it in the worker |
| Webhooks out (Option, Phase 8) | Signed, retried with back-off, event catalogue versioned like the API |
| Security headers | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` from the API; HTTPS and HSTS at Caddy |

## Endpoints that exist now (0.28.0)

All under `/api/v1` except `/health`. Every route needs `Authorization: Bearer <token>` except the three marked
*public*. The console (served at `/console`, same origin) instead logs in with `"session": "cookie"`: the API sets
an HttpOnly, SameSite=Strict cookie `getitall_session` (path `/api/v1`) and returns no token; requests that change
data with that cookie must send `X-GetItAll-Client: console` (else 403 `csrf`). A Bearer header always wins. Since 0.22.0 the authenticator is optional (DEC-33): a person who has set one up, staff when the setting `identity.staff_mfa_required` is on, and holders of roles listed in `identity.mfa_required_roles` must pass the authenticator step (`mfa_required` otherwise) except on routes marked *pre-MFA*. `/auth/me` reports `mfa { required, enrolled, verified, requiredByPolicy }`.

| Method and path | Permission | What it does |
|---|---|---|
| `GET /health` | public | Release, environment, database check |
| `GET /auth/methods` | public | Login methods switched on: `{ userId, phoneCode, email }` |
| `POST /auth/password/login` | public | `loginId` + `password` (+ optional `session: "cookie"`) → same answer as `/auth/otp/verify`, plus `passwordChangeRequired` |
| `POST /auth/password/change` | after MFA (allowed while a change is required) | `currentPassword` + `newPassword`; ends your other sessions |
| `POST /auth/otp/request` | public | Send a 6-digit login code to `phone` (same answer for every number) |
| `POST /auth/otp/verify` | public | `phone` + `code` (+ optional `session: "cookie"`) → `token` (not with the cookie), `expiresAt`, `person`, `mfa { required, enrolled }` |
| `GET /auth/me` · `POST /auth/logout` | pre-MFA | Who I am, my role assignments and permissions · end this session |
| `POST /auth/mfa/enrol` · `POST /auth/mfa/verify` | pre-MFA | Authenticator secret and `otpauth://` URI · confirm a 6-digit authenticator code |
| `POST /auth/mfa/remove` | after MFA | `code` from the app; removes your own authenticator and ends your other sessions; 409 `mfa_required_by_policy` when a setting requires it for you |
| `GET /geography/nodes` · `GET /geography/nodes/{id}` | `geography:read` | Tree in scope (filters `parentId`, `level`, `status`, `q`) |
| `POST /geography/nodes` · `PATCH /geography/nodes/{id}` | `geography:manage` at the parent / node | Create a state, city, area or centre; change name, status, pincodes, polygon (send `version`) |
| `PUT /geography/centres/{centreId}/areas/{areaId}` | `geography:manage` | A centre serves an area, with distance and time limits |
| `GET /geography/centres/{centreId}/areas` | `geography:read` at the centre | Areas a centre serves, with limits |
| `GET /geography/resolve?pincode=` or `?lat=&lng=` | any login | The one area for a location |
| `GET /identity/people` · `GET /identity/people/{id}` | `identity:people:read` | People in scope (phones masked for scoped readers) |
| `POST /identity/people` · `PATCH /identity/people/{id}` | `identity:people:manage` | Add, rename, disable (ends their sessions) |
| `PUT /identity/people/{id}/login` | `identity:people:manage` | Set someone's user ID and first password (they must replace it; their sessions end). For someone who holds a role and already has a login or authenticator, returns an approval request instead |
| `POST /identity/people/{id}/mfa-reset` | `identity:people:manage` | Remove a lost authenticator (an approval request when the person holds a role) |
| `GET /identity/permissions` | any login | The permission catalogue (key, description, read-only, scoped) |
| `GET/POST /identity/departments` · `PATCH /identity/departments/{id}` | `identity:roles:read` / `manage` | Departments |
| `GET/POST /identity/roles` · `PUT /identity/roles/{id}/permissions` | `identity:roles:read` / `manage` | Roles; permission changes go to approval |
| `POST /identity/assignments` | `identity:assignments:manage` in scope | Request a role for a person in a scope (approval; never beyond your own access) |
| `POST /identity/assignments/{id}/revoke` | `identity:assignments:manage` in scope | Remove access at once |
| `GET /approvals` · `GET /approvals/{id}` | `approvals:read` | Pending (or decided) requests in scope |
| `POST /approvals/{id}/approve` · `/reject` · `/cancel` | `approvals:decide` + the request's permission; cancel: maker | Maker-checker; the maker can never decide |
| `GET /settings/effective?nodeId=` | `settings:read` | Every setting at a place: value, where it comes from, scheduled changes |
| `GET /settings/history/{key}?scopeNodeId=` | `settings:read` | Changes at one scope |
| `POST /settings/changes` | `settings:change` in scope | `key`, `scopeNodeId`, `value` or `reset`, optional `validFrom`, `note`; risky settings go to approval |
| `GET /audit` | `audit:read` | Audit entries in scope (filters `subjectType`, `subjectId`, `actorId`, `action`, `before`) |
| `GET /search?q=` | any of the above | Places, people, roles, catalogue listings and settings the caller may read |
| `GET /catalogue/categories` · `GET /catalogue/categories/{id}` | `catalogue:read` | Category tree (products, services or both) · one category with its ancestors and attributes (inherited ones marked) |
| `POST /catalogue/categories` · `PATCH /catalogue/categories/{id}` | `catalogue:manage` | `code`, `name`, `kind`, `parentId`, `hsnSac`, `gstRateBp`, `packagedGoods`, `returnDays`, `buyerTypes`, `requiredDocuments`; retire only when nothing active is inside (send `version`) |
| `POST /catalogue/categories/{id}/attributes` · `PATCH /catalogue/attributes/{id}` | `catalogue:manage` | Attributes: `text`, `number`, `choice`, `boolean`, `date`; `required`, `variant`, `filter`, `shown`; codes unique up and down the tree |
| `GET/POST /catalogue/brands` · `PATCH /catalogue/brands/{id}` | read / `catalogue:manage` | Brands (`authorisedSellersOnly`) |
| `GET/POST /catalogue/skills` · `PATCH /catalogue/skills/{id}` | read / `catalogue:manage` | Technician skills services can require |
| `GET /catalogue/items` · `GET /catalogue/items/{id}` | `catalogue:read` | Listings (filters `kind`, `status`, `categoryId` (includes sub-categories), `q`, `review=true`) · one listing: live version, draft, retired variants |
| `POST /catalogue/items` | `catalogue:manage` | `kind` (product or service), `categoryId`, `code`, `name` → a draft listing |
| `PUT /catalogue/items/{id}/draft` | `catalogue:manage` | `draft` (the whole working copy: basics, attributes, legal label facts, variants with packs or service options, service details, add-ons) and optional `categoryId`; refused while in review |
| `GET /catalogue/items/{id}/check` | `catalogue:read` | `{ ready, problems[] }`: what stops the draft from going live |
| `POST /catalogue/items/{id}/submit` | `catalogue:manage` | Publishes at once when you hold `catalogue:review` and `catalogue.publish_second_person` is off; otherwise an approval request (`catalogue.item.publish`) |
| `POST /catalogue/items/{id}/withdraw` · `/discard-draft` | `catalogue:manage` | Take a draft back from review · throw the draft away (live version stays) |
| `POST /catalogue/items/{id}/status` | `catalogue:manage` | `status`: `live`, `paused`, `retired` |
| `GET /catalogue/availability?nodeId=` | `catalogue:read` | Switches set at one place (none = whole platform) |
| `PUT /catalogue/availability` | `catalogue:availability` at the place | `subjectType` (category or item), `subjectId`, `nodeId`, `kind` (`on`, `off`, `inherit`), optional `buyerTypes`, `validFrom`, `validTo`, `note`; not for centres |
| `GET /catalogue/availability/explain?itemId=&nodeId=&buyerType=` | `catalogue:read` | Whether a listing can be offered at a place, for which buyers, and every reason |
| `GET /accounts/organisations` · `GET /accounts/organisations/{id}` | `accounts:read` (by the account's place) | Business and institution accounts (filters `buyerType`, `status`, `q` incl. GSTIN) · one account with sites, people, agreements, groups |
| `POST /accounts/organisations` · `PATCH /accounts/organisations/{id}` | `accounts:manage` at the place | `buyerType`, `type`, `legalName`, `tradeName`, `pan`, `homeNodeId`, `paymentTerms` (prepaid, pay_on_delivery, credit Net 7–90: recorded only), `buyingRules`; suspend, reactivate, close |
| `POST /accounts/organisations/{id}/activate` | `accounts:manage` | `note` → approval `accounts.organisation.activate` decided by someone else with `accounts:verify` (business: a site with a GSTIN; institution: a GSTIN or an agreement) |
| `POST /accounts/organisations/{id}/sites` · `PATCH /accounts/sites/{id}` | `accounts:manage` | Sites: address, pincode (placed in its area), GSTIN (check digit and state code checked), billing or delivery |
| `POST /accounts/organisations/{id}/members` · `POST /accounts/members/{id}/remove` | `accounts:manage` | People on the account: admin, buyer, approver, finance, site manager, optionally per site |
| `POST /accounts/organisations/{id}/agreements` · `POST /accounts/agreements/{id}/end` | `accounts:manage` | Agreements, rate contracts and purchase orders with dates and a document link |
| `GET/POST /accounts/groups` · `GET/PATCH /accounts/groups/{id}` · `POST /accounts/groups/{id}/members` | `accounts:read` / `manage` | Buyer groups of accounts and people (`present: false` removes) |
| `GET /pricing/lists` · `GET /pricing/lists/{id}` | `pricing:read` | Price lists · one list with its lines and rules |
| `POST /pricing/lists` · `PATCH /pricing/lists/{id}` | `pricing:manage` at the list's place | `targetType` everyone, buyer_type, group or organisation; `nodeId`; `includesGst`; `validFrom`/`validTo` (schedule changes); draft → active → retired |
| `PUT /pricing/lists/{id}/lines` | `pricing:manage` | `variantId`, `packId`, `pricePaise`, `strikePaise`, `breaks` [{`minQty`, `pricePaise`}], `minQty`, `maxQty`, `stepQty`. Never above MRP (GST included). A change to an active list beyond `pricing.max_change_bp` returns an approval request `pricing.line.change` |
| `POST /pricing/lines/{id}/retire` · `GET /pricing/lines/{id}/history` | `pricing:manage` / `read` | Remove a price · every price the line had |
| `POST /pricing/rules` · `POST /pricing/rules/{id}/apply` · `/retire` | `pricing:manage` | Rules fill a list from another (`adjustmentBp`, rounding none, rupee or ₹…9); prices set by hand are kept; big changes to an active list go to approval `pricing.rule.apply` |
| `GET /pricing/resolve?variantId=&packId=&nodeId=&quantity=&buyerType=&organisationId=&personId=&at=` | `pricing:read` | Which price applies and why: accepted quote, then account, group, buyer type, everyone; narrowest place; newest; volume break; with and without GST; every list considered; reasons it cannot be bought |
| `GET /pricing/quotes` · `GET /pricing/quotes/{id}` · `POST /pricing/quotes` | `pricing:read` / `pricing:quotes` at the place | Quotes for an account or person |
| `PUT /pricing/quotes/{id}` | `pricing:quotes` | `version`, `lines` (option single or good/better/best, catalogue variant or free text, quantity, price), `title`, `validUntil`, `terms` |
| `POST /pricing/quotes/{id}/send` · `/respond` | `pricing:quotes` | Send (approval `pricing.quote.send` when the discount is above `pricing.quote_discount_approval_bp`) · `decision` accept (with `option`), reject or withdraw |
| `GET /partners` · `GET /partners/{id}` | `partners:read` (by the partner's place), or the partner's own staff for `{id}` | Partners (filters `status`, `type`, `q` incl. PT number, PAN, GSTIN) · the whole file: tax IDs, bank accounts (last four only), documents with expiry state, staff, categories, coverage, offers, agreement state, decisions, `readiness` (what still stops activation) |
| `GET /partners/mine` | any logged-in person | The partners the caller works for, with their roles (partner workspace) |
| `POST /partners` · `PATCH /partners/{id}` | `partners:manage` at the place (`PATCH` also the partner's owner) | `legalName`, `tradeName`, `constitution`, `types` (supplier, distributor, service_company, professional, centre; open per place by setting), `homeNodeId`, `phone`, `email`, `address`, `pincode`. A change sends the business details back for verification |
| `POST /partners/{id}/tax-ids` · `POST /partners/tax-ids/{id}/remove` | `partners:manage`, or the partner's owner or accounts | `kind` pan, gstin (check digit; must carry the partner's PAN) or udyam; `value` |
| `POST /partners/{id}/bank-accounts` | `partners:manage`, or the partner's owner or accounts | `holderName`, `ifsc`, `accountNumber` (stored sealed; never returned), `method` cancelled_cheque or penny_drop. Replaces the current account; payouts go on hold after a verified one |
| `POST /partners/{id}/documents` · `POST /partners/documents/{id}/remove` | `partners:manage`, or the partner's people (not technicians) | `docType` (short code, for example fssai, brand_authorisation), `categoryId`, `brandId`, `number`, `issuedOn`, `expiresOn` (not in the past), `fileUrl` (https), `note` |
| `POST /partners/parts/{part}/{id}/decide` | `partners:verify` at the place, never the person who entered the part | `part` business, tax_id, bank_account, document or category; `decision` verified or rejected; `reason`. A category needs its licences verified first |
| `POST /partners/{id}/activate` | `partners:manage` | `note` → approval `partners.partner.activate` decided by someone else with `partners:approve`; refused while `readiness` lists anything |
| `POST /partners/{id}/status` | `partners:approve` | `version`, `status` suspended (from active), active (from suspended) or closed; `reason` |
| `GET /partners/agreements` · `POST /partners/agreements` · `POST /partners/agreements/{id}/publish` | any logged-in person / `partners:agreements` | Agreement versions per partner type (`title`, `body`, `commissionBp`, `feeTerms`); publishing retires the previous version |
| `POST /partners/{id}/agreements/{versionId}/accept` | the partner's owner (their IP and browser are stored) or `partners:manage` (recorded on behalf) | Accept the published version for one of the partner's types |
| `POST /partners/{id}/staff` · `POST /partners/staff/{id}/remove` | `partners:manage`, or the partner's owner | `personId`, `role` owner, catalogue_manager, accounts or technician |
| `POST /partners/{id}/categories` · `POST /partners/categories/{id}/remove` | `partners:manage`, or the partner's owner or catalogue manager | Request a category (the partner's type must fit products or services); a verifier approves it with `decide` |
| `POST /partners/{id}/coverage` · `POST /partners/coverage/{id}/remove` | `partners:manage`, or the partner's owner | `nodeId` (state, city or area), optional `pincodes` served by open areas inside it |
| `POST /partners/{id}/offers` · `PATCH /partners/offers/{id}` · `GET /partners/offers?itemId=&nodeId=` | `partners:manage`, or the partner's owner or catalogue manager / `partners:read` | `itemId`, `nodeId` (a covered place; empty: everywhere covered), `priceListId` (the partner's own list; empty: price on request), `minOrderQty`, `leadTimeHours`, `note`; pause, resume, retire. `GET` lists offers on an item and, with `nodeId`, which may sell there and why not |
| `GET /partners/documents/expiring?days=` | `partners:read` | Documents expired or expiring within `days` (default `partners.document_reminder_days`) in the caller's places |

| `GET /academy` · `GET /academy/tests/{id}` | any logged-in person | Skills with active modules and tests (question counts); a test's questions and options, the answers only for `academy:manage` |
| `POST /academy/modules` · `PATCH /academy/modules/{id}` · `POST /academy/tests` · `PATCH /academy/tests/{id}` | `academy:manage` | Module `skillId`, `title`, `body`, `videoUrl` (https), `sortOrder`; test `skillId`, `title`, `questions` [{ `text`, `options` (2 to 8), `answer` (option index) }], `passMarkPct` (80); `version`, `status` active or retired to change |
| `POST /academy/tests/{id}/attempt` | any logged-in person, for themself | `answers` (option index per question) → `scorePct`, `passed`, `skillGranted`; 429 within `academy.retake_wait_minutes` of a failed attempt |
| `POST /academy/grants` · `POST /academy/grants/{id}/revoke` · `GET /academy/holders?personId=&skillId=` | `academy:manage` / `academy:read` (or oneself) | Grant `personId`, `skillId`, `note`, optional `expiresOn`; revoke with `reason`; holders with attempts for one person |
| `GET/POST /catalogue/assortments` · `GET/PATCH /catalogue/assortments/{id}` · `POST /catalogue/assortments/{id}/items` · `POST /catalogue/assortments/{id}/targets` · `POST /catalogue/assortment-targets/{id}/remove` | `catalogue:read` / `catalogue:manage` | `code`, `name`, `description`; items `add` and `remove` (item ids); targets `targetType` organisation or group, `targetId`, `restrictTo` (default true: the buyer may buy only items in its assortments) |
| `GET/POST /catalogue/amc-templates` · `GET/PATCH /catalogue/amc-templates/{id}` | `catalogue:read` / `catalogue:manage` (activating needs `catalogue:review`) | `code`, `name`, `description`, `serviceItemIds`, `visitsPerYear`, `responseHours`, `parts` included, charged or listed, `partsNote`, `priceYearPaise`, `priceMonthPaise`, `perSite`, `buyerTypes`; `status` draft, active or retired |
| `GET /imports/template?categoryId=` · `POST /imports` · `GET /imports` · `GET /imports/{id}` · `GET /imports/{id}/errors` · `POST /imports/{id}/apply` · `POST /imports/{id}/revert` | `catalogue:import` | Check a file: `categoryId`, `mode` add, update or add_update, `fileName`, `csv` (text, up to 9 MB on this route) → batch IMP-… with rows, errors by row, adds and updates (nothing changes); errors as `{ fileName, csv }` with an errors column; apply a clean batch (or approval `imports.batch.apply`); revert with `reason` (409 `changed_since` if an item changed) |
| `GET /inventory/locations?partnerId=&nodeId=&status=` · `GET /inventory/locations/{id}` · `POST /inventory/locations` · `PATCH /inventory/locations/{id}` | `inventory:read` / `inventory:manage` in the location's place, or the location partner's staff (owner, catalogue manager, accounts to change) | `code`, `name`, `kind` (warehouse, dark_store, shop, partner_store, supplier), `partnerId` (null: GETITALL), `nodeId`, `servesNodeIds`, `address`, `pincode`, `priority`; `version`, `status` active, paused, closed (refused while stock is recorded) |
| `POST /inventory/locations/{id}/receive` · `POST /inventory/locations/{id}/adjust` · `GET /inventory/locations/{id}/movements` | same | Receive `variantId`, `units`, `reason`, `reorderLevel`; adjust `variantId`, `delta`, `kind` adjust or write_off, `reason` (down by more than `inventory.write_off_approval_units`: approval `inventory.adjust`); 409 `insufficient_stock`; ledger newest first |
| `GET /shop/search?q=&categoryId=&nodeId=&pincode=&limit=&offset=` · `GET /shop/items/{id}?nodeId=&pincode=` | public | Live products sold at the place (area, or the area holding the pincode; 409 `not_served`) with the retail price, seller and stock; a product page with content, variants, packs and an offer per variant and priced pack |
| `GET /cart?organisationId=` · `GET /cart/mine` · `PUT /cart/place` · `PUT /cart/lines` · `POST /cart/clear` | any logged-in person, for themself (an account: its active buyer or admin) | Place `nodeId` or `pincode`; line `variantId`, `packId`, `quantity` (0 removes), `add` (adds to the quantity); answer: lines priced by the resolver with seller, stock and problems, `sellers` (one group per seller with totals), totals with GST, `problems`, `ready` |
| `POST /checkout` · `GET /checkout/{id}` · `POST /checkout/{id}/confirm` · `POST /checkout/{id}/sandbox-pay` | the buyer (an account: its buyer or admin); staff with `orders:read` read | `organisationId`, `address`, `contactName`, `contactPhone`, `paymentMethod` online or cod, `idempotencyKey` (same key: same checkout), `cartVersion` (409 `cart_changed`) → checkout CO-… with one order per seller, payment, `paymentClient` (what the gateway window needs); 409 `cart_not_ready`, `ordering_closed`, `cod_not_offered`, `cod_limit`, `insufficient_stock`; 503 when no gateway has keys; confirm asks the gateway; sandbox-pay `outcome` success or failure (sandbox only, never on production) |
| `GET /orders/mine` · `GET /orders?status=&sellerId=&nodeId=&q=` · `GET /orders/{id}` · `POST /orders/{id}/cancel` | buyer; a seller's staff with `sellerId`; `orders:read` in scope / buyer or `orders:manage` to cancel | Orders with lines (frozen price, GST, HSN, return days) and history; cancel `reason` (before dispatch; money paid online is refunded automatically). From 0.28.0 the order also carries `shipment`, `tracking`, `returns`, `documents` (invoice, credit notes), `refunds`, `canManage`, `canReturn` |
| `POST /orders/{id}/accept` · `/reject` · `/pack` · `/dispatch` · `/tracking` | `orders:manage` in scope, or the selling partner's owner, catalogue manager or accounts staff | accept (placed); reject `reason` (placed, accepted or packed: stock released, online money refunded); pack (accepted); dispatch `courier` manual (`courierName`, `awb`, `trackingUrl` https) or sandbox (not on production): stock leaves its location, shipment SH-…, GST invoice; tracking `status` in_transit, out_for_delivery, delivered (cash on delivery recorded), failed, returned_to_seller (restock, credit note, refund) and `note`; 409 `wrong_status`, `awb_used` |
| `POST /orders/{id}/returns` · `GET /returns?status=` · `GET /returns/{id}` · `POST /returns/{id}/decide` · `POST /returns/{id}/receive` | the buyer asks; the seller's staff or `orders:manage` decide and receive | ask: `lines` [{`lineId`, `quantity`}], `reason` (delivered orders, within each line's return days, while `returns.open`; 409 `not_returnable`, `return_window_closed`, `too_many`, `returns_closed`); decide `decision` approved or rejected, `note`; receive `restock` (default true), `note`: credit note, refund, order returned when every unit is back |
| `GET /invoices/{id}` | anyone who may see the order | Tax invoice or credit note with lines, CGST/SGST or IGST, seller and buyer GSTIN, place of supply |
| `POST /checkout/{id}/refund` | `payments:refund` in scope | `note`: refunds a checkout marked `needs_refund` (paid too late, stock gone) |
| `GET /payments/refunds?status=` · `POST /payments/refunds/{id}/transferred` · `POST /payments/refunds/{id}/retry` | `payments:read` / `payments:refund` in scope | Refunds RF-… (pending_approval, queued, sending, processing, awaiting_transfer, refunded, failed); record a bank transfer `reference`; send a failed gateway refund again. Refunds above `payments.refund_approval_paise` for returns and late payments need approval kind `payments.refund` |
| `POST /payments/webhooks/{razorpay|cashfree|sandbox}` · `GET /payments/ledger?checkoutId=` | public, signed / `payments:read` in scope | Raw body; 401 `bad_signature`; each event once (`duplicate`); answer `outcome`; ledger entries newest first and the gateways this server has keys for |

Changed in 0.25.0: `GET /pricing/resolve` and quote lines refuse items outside a limiting assortment of the buyer's
account or groups; `GET /partners/offers` and the price answer block service offers when no one on the partner's team
holds a skill the service needs (setting `academy.skills_required`).

Changed in 0.24.0: `POST /pricing/lists` takes `sellerId` (a partner) and `GET /pricing/lists` filters by it;
`GET /pricing/resolve` adds `source.sellerId`, `source.sellerName`, `source.offerId`, `candidates[].seller` and
`offers` (`eligible`, `blocked` with reasons); `GET /catalogue/availability/explain` adds `offers`; brands take
`ownerPartnerId` (a supplier partner).
