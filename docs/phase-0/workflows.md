# Phase 0 · Workflows, data, contracts and UX

[Blueprint](README.md) · [Build, operations and release](delivery.md)

## R5 · End-to-end journeys

Every governed mutation checks actor, permission and scope, commits state and audit together, and creates any outbound event in the same transaction. The worker deduplicates notifications by event and channel. Customer notices link to activity or support. Operators see owner, age, last error, allowed next action and linked payment/fulfillment record. Retry returns the current result, while an uncertain provider outcome becomes a named exception.

```mermaid
sequenceDiagram
  actor C as Customer
  participant A as API and database
  participant P as Payment provider
  participant S as Seller or dispatch
  participant F as Finance
  C->>A: Serviceable quote and resource hold
  A->>P: Create payment intent
  P-->>A: Verified capture event
  A-->>C: Confirmation or recovery status
  A-->>S: Fulfillment or assignment work
  S->>A: Delivery or job completion evidence
  F->>A: Review payout and compare settlement report
  A-->>C: Final activity and support access
```

| Journey | Screen, command and accountable actor | Transaction, handoff and acceptance |
|---|---|---|
| Onboarding | Partner submits profile/evidence in `/partner/onboarding`. Verification reviewer checks task in `/ops/approvals`. Catalog reviewer publishes under city policy. | Application → submitted → needs information, rejected or verified → ready → published. Grant scoped capability and record policy/check results. Notify partner. Revocation after suspension keeps existing orders and jobs in an operations queue. Test incomplete documents, rejection and suspension with an open obligation. |
| Product purchase | Customer selects address and seller offer, quotes a basket, places hold, starts payment. Seller picks allocated stock and updates shipment from its queue. | Lock inventory and check quote version. Verified capture confirms allocation and order atomically, then emits confirmation and fulfillment events. An expired hold with late capture follows the resolution policy. Test last-unit contention, changed price, dropped webhook, lost parcel and partial shipment. |
| Product aftercare | Customer opens a line-specific return from order detail. Seller receives and inspects returned items. Support handles escalation and finance approves eligible refunds. | Snapshot the eligibility policy. Record line quantity, reason and evidence. Approved restocking creates a movement. Provider-confirmed refund posts one financial reversal. Keep replacement obligation linked to the original line. Test partial return, failed replacement and disputed receipt. |
| Service booking | Customer chooses eligible address and slot, quotes package, holds capacity and pays. Operator assigns, provider accepts and logs arrival and completion. | Reserve a real eligible resource or governed capacity pool. Show pending assignment after booking. Decline/timeout returns to dispatch. Reschedule acquires new capacity and releases old capacity atomically. Extras require a versioned quote and explicit customer consent. Test last-slot race, provider absence, customer no-show and incomplete work. |
| Service aftercare and safety | Customer or professional raises a case from job detail. Trust handles urgent reports and restricted evidence. Support proposes rework or refund under policy. | Pause unsafe work, record incident and route only minimal evidence to authorized reviewers. Trust decides safe continuation; finance acts on approved refund. Link rework to original job and prevent duplicate payout. Test restricted evidence and escalation when duty staff is unavailable. |
| Finance | Finance maker reviews payable, checker approves, worker requests transfer, reconciliation operator imports provider report. | Verify actual payment/refund/transfer status. Compare external ref, amount, currency and direction. Mark matched or open case without replaying an uncertain movement. Test partial refund, duplicate report, failed payout, reversal and chargeback. |
| City opening and pause | City lead reviews zones, inventory, staff, provider eligibility, payments and support. Authorized operator opens or pauses intake from configuration. | Version settings and audit approvals. Pause stops new quotes/holds and lets existing fulfillment, aftercare and settlement proceed. Test two-city isolation and an in-flight transaction during pause and rollback. |

### States and recovery

| Entity | Representative transitions | Guard and recovery owner |
|---|---|---|
| Order | pending payment → confirmed → fulfilled → closed; eligible → cancelled | Only confirmed capture and viable allocation confirms an order. Order lock governs cancellation racing payment. Commerce owns exceptions. |
| Fulfillment | allocated → packed → shipped → delivered; shipped → delayed/lost | Seller or signed carrier updates assigned shipment. Shipment quantity cannot exceed allocated lines. Failed or partial shipping stays actionable in commerce queue. |
| Return | requested → authorized → received → inspected → resolved; rejected with reason | Line outcome and stock movement separated. Operator handles failed replacement. |
| Booking | held → confirmed → fulfilled → closed; confirmed → rescheduled or cancelled | Holds expire after the configured interval. Atomically lock old/new capacity for reschedule and keep lineage. Dispatch owns no-show and recovery. |
| Assignment | pending → offered → accepted; offered → declined or expired → pending | Provider eligibility, schedule and assignment version checked on accept. Escalate assignment timeout to city dispatch. |
| Job | scheduled → arrived → in progress → completed; interrupted → incident or rework | Assigned professional plus evidence policy. Trust owns safety exceptions. Operations owns incomplete jobs and approved scope changes. |
| Payment attempt | created → authorizing → captured or failed; timeout → uncertain | Browser redirect is a UI signal. Verified provider event or provider query controls money state. Finance checks uncertainty before compensating. |
| Refund | requested → approved → submitted → confirmed; submitted → failed or uncertain | Amount is bounded by remaining refundable principal and adjustments. Finance owns retry and duplicate prevention. |
| Dispute | opened → evidence gathering → resolved or escalated | Freeze affected payout amount as policy dictates. Trust, support or finance records reason and external decision. |
| Payout | payable → approved → submitted → settled → reconciled; failed or reversed → exception | Provider status and report drive closeout. Finance checker is independent. A confirmed reversal posts inverse entries and restores payable under policy. |

Pilot timeout proposals are 10 minutes for checkout holds and 15 minutes for an operator-assisted assignment response during support hours. Review with operations using the simulation. A late capture may re-reserve at the accepted price and promise only if eligibility and stock/capacity still hold. Otherwise retain the payment fact, queue a controlled refund and give the customer a visible recovery state.

## R6 · Data, API, integration and financial design

```mermaid
erDiagram
  CITY ||--o{ ZONE : contains
  ACTOR ||--o{ ROLE_GRANT : receives
  ORGANIZATION ||--o{ ROLE_GRANT : scopes
  ORGANIZATION ||--o{ OFFER : publishes
  PRODUCT ||--o{ VARIANT : defines
  VARIANT ||--o{ OFFER : prices
  OFFER ||--o{ STOCK : held_at_location
  CUSTOMER_ORDER ||--o{ ORDER_LINE : contains
  ORDER_LINE }o--|| OFFER : snapshots
  CUSTOMER_ORDER ||--o{ SHIPMENT : dispatches
  ORDER_LINE ||--o{ RETURN_LINE : tracks
  SERVICE_PACKAGE ||--o{ SLOT : schedules
  SLOT ||--o{ BOOKING : reserves
  BOOKING ||--o{ ASSIGNMENT : delegates
  ASSIGNMENT ||--o| JOB : schedules
  COMMERCE_TRANSACTION ||--o{ PAYMENT_ATTEMPT : funds
  COMMERCE_TRANSACTION ||--o{ JOURNAL : posts
  JOURNAL ||--|{ JOURNAL_ENTRY : balances
  COMMERCE_TRANSACTION ||--o{ PAYABLE : accrues
  PAYABLE ||--o{ SETTLEMENT_MATCH : reconciles
```

Schema is preliminary. Use UUIDs for API records, named scopes for permission checks, UTC instants with IANA zone policy, currency plus integer minor units, and externally sourced identifiers qualified by provider and account.

| Record family and owner | Required fields and invariants | Sensitivity, audit and lifecycle |
|---|---|---|
| Identity owns actors, grants, sessions and membership | Actor ID, org/city/role binding, effective window, grant approver; hashed session credential and expiry. Index by actor and scope. | Contact and grants restricted. Revoke sessions at offboarding. Keep audited grants under approved retention. |
| Geography owns city, zone and policy | Market, city, supported currency, locale, timezone, coverage method, flags and policy version. Index city/category/zone. | Version effective time and change author. Store structured customer address separately. |
| Catalog owns product, variant, seller offer and package | SKU, dimension or service scope, category, price/version, seller or provider organization, publication. Unique seller SKU. | Public published projection; private offer drafts and review. Deactivate while preserving snapshots. |
| Stock owns location, movements, holds and allocations | Offer/location, on hand, committed and hold expiry; nonnegative available; movement source unique per command. | Warehouse-scoped; append movement history; expire unused holds. |
| Commerce owns cart, quote, order, line, shipment and return | Customer/city, checkout reference, versioned prices, policy and address; line quantity with fulfillment and return sums bounded by ordered quantity. | Address and evidence access by current purpose; keep immutable pricing and policy snapshots. |
| Booking owns slot, hold, booking, assignment and job | Resource skill, interval, capacity, travel buffer, package, address, assignment attempts and reschedule lineage. | Visit proof restricted; anonymize location when retention permits. Retain outcome and authorized audit. |
| Finance owns payment, refund, ledger, payable, transfer and reconciliation | Provider ref, amount, currency, source transaction and state; unique accepted event and money operation keys; balanced journal. | Restricted fields and exports. Policy controls retention for finance facts and customer identifiers. |
| Support and operations own cases, audit, outbox and delivery | Resource link, city, owner, priority, attempt, error, audit actor/reason and planned retry. Index open cases and due jobs. | Redact error payloads and evidence; expiry and deletion policy separately approved. |

Perform availability writes through one command boundary. For stock, use a guarded update under a row lock and atomically insert the hold/allocations. Expiry releases each hold once. For services, reserve a concrete resource over the slot plus travel buffer, or atomically consume normalized capacity records. Use exclusion constraints for overlapping concrete commitments and enforce pool limits transactionally. Revalidate price, policy, coverage and validity at confirmation. Keep transaction locks short and use a consistent lock order. Retry retryable transaction failures with bounded backoff. See [PostgreSQL isolation documentation](https://www.postgresql.org/docs/current/transaction-iso.html).

### Pilot REST sketch

Routes in this table are proposed. Apply bearer tokens for mobile and scoped, HttpOnly web sessions with CSRF protection. Lists use cursor pagination with a proposed page cap of 100. Reads default to private no-store, and cache only safe public browse data with an eligibility recheck on mutation. All commands return an opaque request ID. Use 400 for malformed fields, 401 for missing auth, 403 or scoped 404 for access, 409 for concurrency or stale quotes, and 429 for limits. Additive response changes keep older mobile clients compatible. Deprecation windows and request ceilings are release settings.

| Method and route | Request and guard | Result |
|---|---|---|
| GET `/v1/discovery?city=...&zone=...&kind=product` | Only published approved listings and eligible public projection. | IDs, currency, availability and next action. |
| POST `/v1/quotes`; POST `/v1/holds` | Listing/package, address, slot or quantity. Customer owns context. Hold uses quote/version and idempotency key. | Quote breakdown and policy version, or hold ID and expiry. |
| POST `/v1/checkout`; GET `/v1/activity/{id}` | Hold ID, idempotency key and scoped customer. Same key with changed payload is a conflict. | Attempt, order/booking ID, safe payment intent reference, current state and timeline. |
| POST `/v1/shipments/{id}/events`; POST `/v1/bookings/{id}/reschedules` | Reference, expected version, event or new slot. Scoped seller/carrier or customer/dispatcher. | Transition and changed promise, or conflict with next allowed action. |
| POST `/v1/assignments`; POST `/v1/jobs/{id}/events` | Booking/version, eligible provider, event and authorized evidence. | Assignment or job state and recorded time. |
| POST `/v1/returns`; POST `/v1/refunds`; POST `/v1/payouts` | Original record, bounded line amounts, reason, idempotency and required independent approvals. | Pending authorization/execution, current money status and audit. |
| POST `/v1/webhooks/{provider}`; GET `/v1/ops/reconciliation` | Raw signed body using provider rules. Report filters require finance scope. | Verified ingest receipt, or scoped matches and open exceptions. |

Example quote input `{"listingId":"offer-lamp","addressId":"addr-test","quantity":1}`. Example response `{"quoteId":"quote-test","currency":"INR","totalMinor":150000,"policyVersion":"demo-1","expiresAt":"2026-12-06T08:30:00Z"}`. Confirmed operations use their existing references across retries. Store signature verification evidence and original provider event ID on ingestion. Reject unauthenticated payloads. A duplicate returns prior success. An older event cannot regress a confirmed state. Conflicting verified events open reconciliation. Sign and verify before writes, and fetch authoritative provider status when ordering is unclear.

| Event or job | Source → consumer | Reliability and exception owner |
|---|---|---|
| `HoldExpired.v1`, `PaymentCaptured.v1` | Holds/payments → inventory or booking and notices | Lease due jobs, lock affected resource, dedupe by source. Checkout operations handles late capture. |
| `OrderConfirmed.v1`, `BookingConfirmed.v1`, `AssignmentOffered.v1` | Checkout/dispatch → seller, provider, customer notices | Outbox with per-entity version; retry bounded by response deadline. City operations owns stuck items. |
| `Fulfilled.v1`, `RefundConfirmed.v1`, `TransferSettled.v1` | Fulfillment/finance → ledger and reconciliation | Unique source movement; append history and alert on inconsistency. Finance owns replay approval. |
| Report import and evidence cleanup | Scheduled worker → matching/privacy review | Idempotent file hash, row refs, restricted audit and approval for deletion. Finance or privacy owner inspects failures. |

Integration vendors remain replaceable. Qualify identity/OTP for account recovery and abuse limits; payment/payout for signed webhooks, sandbox refunds and downloadable reports; delivery for tracking ref and retry semantics with manual fallback; maps for coverage and address data boundaries with a manual zone list; object storage for purpose-scoped access and export; messaging for consent and delivery receipts; invoicing for versioned source records; observability for PII-redacted traces and export. Store interface, credentials, rate/error mapping and fallback per selected adapter. Choose providers in the relevant release gate.

### Worked financial examples

Illustrative only. No statutory rate is assumed. All figures below are INR. Fees and taxes are modeled for decision testing and need policy review. Design journals with immutable debit/credit lines and approving references. Proportional refunds allocate from original line components using deterministic minor-unit rounding, then apply any remainder to the last refunded unit.

| Movement | Product with two ₹750 items and one return | Service with ₹1,000 principal and a disputed ₹200 |
|---|---:|---:|
| Initial capture | ₹1,500 | ₹1,000 |
| Partner payable at completion, 10% modeled fee | ₹1,350 | ₹900 |
| Platform commission at completion | ₹150 | ₹100 |
| Verified partial refund | ₹750 | ₹200 |
| Reduction in payable and commission | ₹675 + ₹75 | ₹180 + ₹20 |
| Partner transfer after review window | ₹675 | ₹720 |
| Platform commission remaining | ₹75 | ₹80 |
| Modeled processing fee and operations cost | ₹30 + ₹25 | ₹20 + ₹30 |
| Contribution before unmodeled items | ₹20 | ₹30 |

Capture debits provider clearing and credits customer funds. Completion debits customer funds and credits partner payable plus commission. Verified pre-payout refund debits those two earned buckets and credits clearing. Transfer debits payable and credits clearing. Fee/cost entries debit their expense account and credit clearing or other expense payable. Match transfer against independent provider statement by provider account, reference, amount, date and currency. If the refund occurs after payout, use an approved partner recovery or clearing adjustment instead of debiting a nonexistent payable. With a hypothetical added ₹30 delivery subsidy, the product contribution becomes −₹10. With a ₹50 service rework cost, the service contribution becomes −₹20. Model tax, transport, discounts, warranty, dispute and support explicitly before approving prices.

## R7 · Screen map and interaction design

Use an original calm green and white interface, visible labels, restrained typography and high contrast. Initial tokens: background `#f5f8f5`, text `#172e29`, action `#14533e`, visible focus `#87420e`, spacing 4/8/16/24 pixels. Use status text with color, semantic form labels, consistent primary action and scoped links. Avoid placing personal or sensitive data in indexed pages, shareable URLs or analytics.

| Surface and proposed route | Goal and primary actions | Empty, error and state treatment |
|---|---|---|
| Public web `/`, `/products`, `/services`, `/listing/:id` | Pick city, filter, view seller/provider identity, delivery promise, appointment duration and support entry. | Explain missing coverage or unavailable inventory, and retain filters. Use canonical public paths and structured metadata where eligible. |
| Customer web and Android/iOS `/account`, `/checkout`, `/booking/:id`, `/activity/:id` | Sign in, manage addresses, approve quote and policy, pay, reschedule, request return or help, download invoice, review, manage consent or deletion. | Use accessible labels, loading announcements, retained input on error, retry with same idempotency key, and safe payment/deep-link recovery. |
| Seller dashboard `/seller` | Onboard, invite, edit offers, review stock, fulfill, act on returns and inspect own fees/settlements. | Queue filters by SLA, warehouse, reason and status. Hide all actions the current role cannot perform. |
| Provider dashboard `/provider` | Maintain capabilities and availability, see assignments on mobile, accept/decline, submit evidence, view earnings. | Show local zone and conflict. Manage offline/poor-network transitions with explicit sync state and safe retry. |
| City operations `/ops` | Approvals, coverage, dispatch, overdue shipments, incidents, support queue and city flags. | Each work item shows owner, age, affected customers, reason and next allowed action. Scope transfer is audited. |
| Finance and audit `/finance` | Review refunds, payable, transfer, mismatch and approved export. | Highlight unmatched rows by reason. Separate preparation and approval actions and require a decision reason. |

**Wireframe order.** Customer storefront: location selector → Shop / Book services → filters → cards with price and promise → detail and next action. Checkout: confirmed address → item or appointment → price and policy → payment action → timeline. Staff: scope selector → assigned queue → record status and history → permitted action → related exception. Verify keyboard focus, screen reader names, text zoom, touch, contrast, reduced bandwidth and regional date/currency formatting. Record journey analytics for discovery, serviceability result, checkout result and reason, without sending personal data to analytics.
