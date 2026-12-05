# Phase 0 · Build, operations and release

[Blueprint](README.md) · [Workflow and contracts](workflows.md)

## R8 · Dependency-ordered phase backlog

| ID · Phase · Owner | Outcome and dependency | Surfaces, API and data | Test and exit evidence |
|---|---|---|---|
| P0-01 · 0 · Product and operations | Decide planning assumptions, benchmark practices and choose operating boundaries. | Product/roles in the [blueprint](README.md). | Owner review of pilot criteria and decision log. Retain unresolved commercial choices for approval before external use. |
| P0-02 · 0 · Engineering, finance and QA | Define contracts, exceptions, evidence and release gates after P0-01. | [Workflows](workflows.md), schema, financial fixtures and this release plan. | Review every §15 artifact against the requirement map below. Confirm approving roles. |
| P1-01 · 1 · Engineering and reliability | Runnable local sandbox, CI, migration and synthetic seeds. Depends on P0-02. | Preserve `node app.mjs`, `/health` and Ubuntu readiness. Add private state, fixtures for two cities, one seller and service pool. | Two starts against one state directory preserve one dataset. Version/revision health matches. Shell and HTTP tests green. |
| P1-02 · 1 · Backend and security | Sandbox-only identity, city and organization grants, audit and discovery. Depends on P1-01. | `/sign-in`, `/products`, `/services`, `/workspace`; sessions, partner scope, geography and audit. | Browser/API enforce same current grant. Revoked, cross-city and cross-partner access fail. Guests see only published, eligible listings. |
| P1-03 · 1 · Commerce, QA and finance | End-to-end product scenario. Depends on P1-02. | Listing → checkout → customer activity → seller fulfillment → finance; allocation, minor-unit journal and synthetic report. | One final unit and one checkout replay ID. Delivery posts payable and report comparison closes the synthetic transaction. |
| P1-04 · 1 · Dispatch, QA and finance | End-to-end service scenario. Depends on P1-02 and P1-03's journal conventions. | Slot → booking → operator assignment → professional arrival/completion → finance. | Concurrent claims reserve one slot. Decline restores dispatch queue. Completion and simulated reconciliation appear in all relevant timelines. |
| P1-05 · 1 · Reliability and security | Second-city config, recovery and handoff. Depends on P1-03 and P1-04. | City flags, isolated staging target, backup/restore and runbooks. | Wrong-city operator fails. Pause preserves obligations. Restore to isolated state, check integrity and continue one transaction. Browser and staging checks recorded explicitly. |
| P2-01 · 2 · Commerce, finance and QA | Seller onboarding → real inventory/quote → staged payment → shipping → line return/refund → reconciled payout. Depends on P1-05 and approved staged vendor access. | Web storefront and seller/operations/finance queues, provider sandbox events, outbox, shipment and financial records. | Hold expiry and late payment, partial shipment/return, support and reconciliation drill pass. Approve production gate separately. |
| P3-01 · 3 · Dispatch, trust and finance | Verified provider → capacity and reschedule → booking → dispatch/job → rework, refund and payout. Depends on shared commerce/finance foundation. | Customer, provider, dispatch, support and finance surfaces. Add calendars, incidents and restricted proof. | No double booking, no-show/reassignment, consented extras and safety drill. Finance and trust sign-off. |
| P4-01 · 4 · Mobile and QA | Device-tested booking and commerce app. Start internal builds after stable P2/P3 contracts. | Android/iOS shared client, secure session storage, payment return, accessibility, notification consent and activity. | Device, poor-network, version compatibility and rollback checks pass. Store submission requires authorization. |
| P5-01 · 5 · City operations and reliability | Second live city with scalable capacity. Depends on prior production evidence and staffed city operations. | City settings, partner supply, release flags, capacity, metrics and scoped support. | City isolation, pause, peak load and restore pass. Review pilot run data before increasing exposure. |

The existing release on GitHub exposes the browse-only sandbox. A separate local Phase 1 draft exists for synthetic transactions. Its verification evidence must be rerun on its intended release revision. Public pilot stages require new implementation and environment evidence.

### First build increment

1. **Boot and seed.** Run `node app.mjs` with Node 24.22.3 and fetch `/health`. In the planned persistent sandbox, seed Bengaluru and paused Mysuru, a single stocked item, a service slot, two customers, two seller organizations, one provider, a city operator and finance. Re-run startup and check fixture IDs and persisted counts.
2. **Scope and discovery.** Browse both routes as guest. Sign into sandbox accounts to verify own and denied paths. Open Mysuru with a scoped operator account, then check city-scoped lists and unchanged Bengaluru visibility. Secret and test data are isolated by environment.
3. **Product and service.** Exercise web forms and versioned JSON commands for checkout, seller delivery and provider completion. Hold, assignment and money histories are visible from role workspaces. Simulate provider records. Verify the same order or booking from the customer, staff and finance views.
4. **Run failure drills.** Use an isolated test state, two simultaneous claims, a duplicate checkout key, a stale price, a paused city and a mismatched payout report. Verify exactly one final stock/capacity allocation, stable retries, an open mismatch and no cross-scope activity.
5. **Recover.** Snapshot, restore into a separate directory or DB, verify schema and cardinality, start a second process and continue a previously in-flight transaction. Run `node --test`, shell syntax checks and actual form/device checks as applicable. Keep the test matrix and blockers in the handoff.

## R9 · Launch operations, security and verification

### Infrastructure, cost and capacity

| Environment | Default controls |
|---|---|
| Local and CI | Loopback synthetic fixtures; isolated test state; deterministic identities and payment adapter; no public callbacks. |
| Staging | Dedicated PostgreSQL, isolated test credentials, private object storage, HTTPS test callbacks, unique environment ID and synthetic data. Safe rehearsal of restore, deployment and provider failures. |
| Production | Authorized TLS/DNS deployment, scoped secrets, private data plane, immutable artifacts, approved schema changes and tested rollback. Start with separate web/API and worker processes, backups and required monitoring. |

**Illustrative monthly envelope**, planning inputs as of 5 December 2026, not vendor quotes. Compute/edge ₹2,000–₹5,000; managed database and backup ₹3,000–₹9,000; storage/egress/monitoring ₹1,000–₹4,000; messaging/maps ₹1,000–₹5,000; pilot staffing and support ₹60,000–₹160,000. Illustrative subtotal ₹67,000–₹183,000. Model variable delivery as completed shipments × contracted rate, refunds/rework per case, and payments as volume × agreed provider pricing plus fixed fees. Quote app signing and store accounts at the mobile stage. City supply, taxes and incident cover need separate estimates. Self-hosting may reduce provider spend and increases patch/restore and on-call work. Divert critical data management to managed services if recovery cannot be staffed.

**Planning workload.** 2,000 sessions/day at ten dynamic reads each gives 20,000 reads/day. If half land in two hours, the mean busy-window load is about 1.4 reads/s. Exercise 20 reads/s for 15 minutes with 20 simultaneous checkouts for constrained stock/slots and a burst of 100 webhook events/minute. For 100 daily transactions with 20% retaining two 500 kB proofs, plan about 20 MB/day or 0.6 GB per 30 days before backups. Benchmark with representative indexes, scrubbed event counts and real staging topology. Treat these values as targets until measured.

| Metric and draft threshold | Action when missed |
|---|---|
| Catalog p95 ≤ 500 ms, checkout API p95 ≤ 1.5 s excluding provider | Inspect DB plans, indexes and worker load. Add read caching only for public projections. |
| Zero duplicate reservations/financial effects in stress test; ≥99% of valid synthetic checkouts booked or clearly recoverable | Halt intake for inconsistent capacity or money state. Reconcile uncertain items and rerun. |
| During staffed hours, assignment p95 ≤ 15 minutes and notification lag p95 ≤ 60 seconds | Add dispatcher coverage or worker capacity after identifying the bottleneck. |
| Proposed RPO ≤ 15 minutes and RTO ≤ 2 hours in staging drill | Validate backup log coverage and restore timing. Change topology or recovery process if evidence misses target. |
| Reconciliation checks all expected transactions daily; customer-impacting P1 alerts acknowledged within 15 minutes of staffed handoff | Escalate aged exceptions and pause new relevant money movement or city intake when necessary. |

### Configuration and approvals

Scope from market defaults → city → category → approved partner override for allowed fields. Safety or pause controls win where they deny new intake. Store version, effective window, maker/checker where applicable and audited reason. Offer a diff and scheduled activation from the operations UI. Revert by a new approved version while honoring transaction snapshots.

| Group / screen | Proposed settings and validation | Owner and change guard |
|---|---|---|
| Market and city / City settings | Locale, INR, timezone, valid zones and country, holidays, business/support hours, enabled categories and paused default for new city. | City operator stages, product/ops approves after readiness test. |
| Product / Commerce settings | Allowed location/fulfillment method, stock hold 10 minutes proposed, handling policy, return and warranty version. Import rejects invalid SKU/location or negative available. | Commerce proposes, operations approves. |
| Service / Dispatch settings | Duration, skills, zone, coverage, booking horizon, travel buffer, availability, blockout and assignment timeout. Reject impossible overlapping commitments. | Dispatch proposes; safety policy changes reviewed by trust. |
| Commercial / Finance settings | Currency, fee basis, commission, payout delay, refund/settlement limits, allowed provider and payout holds. Require valid rule scope and explicit effective date. | Independent finance checker approves. |
| Support and trust / Templates and case queues | Consent, channels, notification cadence, verification checklist, emergency escalation, evidence retention. | Support or trust owner, privacy reviewer for data changes. |
| Technical / Release settings | Environment ID, timeout/retry, API compatibility, operational flags, backup cadence and thresholds. | Engineering prepares and QA/reliability approves. |

### Security, privacy and obligations

| Threat or obligation to confirm | Control and evidence | Owner and gate |
|---|---|---|
| Account abuse and partner impersonation | Verify privileged identity, MFA and recovery. Rate-limit login, revoke sessions, audit role changes and verify organization evidence. | Security and trust before pilot access. |
| Cross-scope records, attachments or insider access | Deny-by-default current grant, signed short-lived files, audit exports, masked contacts and scoped support elevation. Test reads and mutations across partner/city boundaries. | Security before shared staging. |
| Price tampering, money movement and duplicate callbacks | Signed provider ingress, immutable quote, idempotent commands, separate service identities, approval policies and independent reconciliation. Verify provider eligibility and funds flow using current [RBI direction](https://www.rbi.org.in/Scripts/NotificationUser.aspx?Id=12896). | Finance, payments and legal before provider activation or real money. |
| Manipulated visit evidence or unsafe work | Restricted upload types and size, scan and purpose-limit evidence, confirm actor and event, direct trust escalation and auditable evidence access. | City safety and privacy before service pilot. |
| Consumer disclosures, returns, warranty and grievance | Legal owner confirms current consolidated Indian e-commerce requirements. Review [Department of Consumer Affairs amendment materials](https://consumeraffairs.gov.in/public/upload/files/E%20Commerce%20Amendment%20Rules%202026_1789128659.pdf) and proposed terms with qualified counsel. | Legal and support before public storefront. |
| Tax, invoice issuer, settlement and collections | Confirm current applicable statutes, rates and notifications. Use [CBIC GST](https://cbic-gst.gov.in/) as primary starting point. Capture example invoices and reviewed rule versions. | Tax reviewer and finance before live checkout. |
| Privacy, retention and deletion | Classify identity/addresses, partner verification, job proof and finance records. Document access, vendor transfer, export, erasure, retention and lawful exceptions. Review current instruments from [MeitY](https://www.meity.gov.in/) before collecting personal data. | Privacy and legal before real customer or partner data. |
| Mobile payments, policy disclosures and store acceptance | Recheck published policy and submission evidence for actual app use cases. [Apple App Review](https://developer.apple.com/app-store/review/guidelines/) · [Google Play payments](https://support.google.com/googleplay/android-developer/answer/9858738). | Mobile and legal owners before submission. |

Review date is 5 December 2026. All legal applicability, policy approvals, evidence sign-off and dates of entry into force remain open. Keep customer contact and location on purpose-limited active work access, with masking in support and finance. Treat business verification and field-incident proof as restricted evidence. Payment references remain private finance metadata. Exact retention and vendor transfer rules require owner approval.

### Pilot drills and escalation

| Trigger and primary queue | Safe action | Verification and escalation |
|---|---|---|
| Uncertain payment or late capture | Check provider, preserve internal state, verify resource or approve refund. Never blind-retry a transfer. | P1 if systemic or customer-facing. Finance compares provider IDs and balanced entries before closure. |
| Delayed shipment or delivery outage | Update customer promise, route to commerce fallback, hold new affected intake if coverage fails. | Commerce tests carrier events and obligations already in progress. |
| Unassigned, declined or stuck job | Check eligibility and assignment history. Route manual reassignment or cancellation under policy. | Dispatch reviews within assignment target. Safety reports go immediately to trust and duty management. |
| Payout report mismatch or reversal | Hold affected payable, compare amount/reference, record correction or reversal under approval. | Finance reimports report safely and verifies the affected item closes or is formally escalated. |
| Suspension, incorrect policy or city pause | Stop new demand for scope, preserve in-flight access, restore approved policy or reassign staff. | Operations shows pre-existing records and verifies a new checkout is rejected. |
| Data loss or unhealthy release | Freeze affected writes, restore to isolated environment, verify counts, replay safe outbox tasks, then follow approved switch. | Reliability records RTO/RPO, canary result, money and audit integrity. Independent release approver clears reopening. |

| Verification group | Required evidence |
|---|---|
| Domain and API | Unit transition/rounding, contract schemas, stale quote, expiry, idempotent retry, changed-payload rejection, permission revocation and scoped exports. |
| DB/provider integration | Final-unit and final-slot concurrency, cancellation/capture race, late and duplicate/out-of-order callbacks, line refunds, payout and reversal mismatch. |
| Web/mobile | Product and service happy paths, reassignment, reschedule, no-show, accessibility, weak network, secure payment return and compatibility with supported older client. |
| Operations and recovery | Pilot day across customer, partner, finance and support, cross-city drill, in-flight pause/rollback, verified DB restore, alert and trace links. |
| Release evidence | Revision, date, environment, commands, fixture set, actual outcomes, residual risks, named owner, release decision and rollback method. |

| Phase | Stop and rollback condition |
|---|---|
| 0 | Keep material unresolved assumptions labeled. Revert the document revision if a requirement is misrepresented. Owner review governs proposal adoption. |
| 1 | Stop for authorization leakage, resource inconsistency or restore failure. Retain state, isolate test data, revert binary and confirm health. |
| 2 | Pause product intake for money discrepancies or fulfillment failure. Keep returns/support active and let finance reconcile verified providers. |
| 3 | Pause affected service category/zone for unsafe work, overlapping capacity or lack of dispatch cover. Preserve current assignments and customer remedies. |
| 4 | Stop staged rollout for login, accessibility or checkout regressions. Roll back release exposure and preserve older client contracts. |
| 5 | Pause new second-city admissions if staffing, recovery or service quality falls below thresholds. Retain scope and continuity for in-flight work. |

## R10 · Decisions and gap register

| ID | Decision, evidence and options | Owner / when needed | Working assumption and closure evidence |
|---|---|---|---|
| D1 | Pilot city, categories, supply and service coverage. Synthetic fixtures only validate isolation. | Product and city lead / before real onboarding | Bengaluru for simulation. Close with roster, zone and serviceability drill. |
| D2 | Contracting party, invoice issuer, third-party versus hybrid and B2B inclusion. | Product, legal and tax / before live terms and checkout | Third-party consumer pilot. Close with approved legal, tax and pricing examples. |
| D3 | Provider, account approval, settlement flow and dispute/refund authorization. | Finance and provider owner / before provider activation | Fake adapter for local; qualify provider sandbox with report/export and reversals. |
| D4 | Service packages, field policy, incident coverage and dispatch staffing. | Trust and city ops / before field pilot | Fixed-price assisted dispatch. Run incident, reassignment and no-show drills. |
| D5 | Budget, load, environment, release schedule and named independent approvers. | Product, reliability and QA / before staging and live launch | Use proposed envelopes. Close with vendor quotes, roster, test traffic and restore evidence. |
| D6 | Identity, privacy retention, evidence policy and mobile store requirements. | Security/privacy and mobile owner / before relevant data collection or submission | Synthetic users only. Close with threat model review, data decisions and device/store checks. |

### Phase 0 acceptance cross-check

| Brief §15 artifact | Evidence | Status |
|---|---|---|
| Product and operating brief | R1–R2 and R6 economics | Documented for review |
| Expert plan and permissions | R3 responsibility and scope tables | Documented for review |
| Architecture and decisions | R4 dependencies, topology and alternatives | Documented for review |
| Data, integration and financial pack | R5–R6 state models, ERD, API, integration and journals | Documented for review |
| UX design brief | R7 role routes, wireframes and accessibility | Documented for review |
| Stage backlog | R8 dependencies, first build increment and evidence | Documented for review |
| Launch and operations pack | R9 environments, costs, controls, drills and gates | Documented for review |
| Decision and gap log | R10 and R2 gap hypothesis | Decisions pending as listed |
