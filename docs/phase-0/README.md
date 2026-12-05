# Phase 0 · Marketplace blueprint

**Status** · Design baseline for owner review, 5 December 2026

**Repository baseline** · Get It All loopback storefront, release 0.1.0

**Companion documents** · [Workflow and contracts](workflows.md) · [Build, operations and release](delivery.md)

## R1 · Product and operating model

Get It All connects households and local buyers to approved physical-goods sellers and to local service professionals. One customer account, location selector, activity history and support entry point cover both journeys. Customers see who supplies the item or service, what the price includes, when delivery or a visit is possible, and who handles an issue. Each customer promise must have a responsible partner, reserved capacity when appropriate, a visible exception owner, and a financial closeout.

| Decision | Pilot design assumption | Expansion option |
|---|---|---|
| Geography | India, INR, one city, one or two adjacent zones. Bengaluru and Indiranagar are synthetic fixtures. Select the actual city by supply density, service travel time, delivery coverage, finance onboarding and staffed support. | Add cities and zones by configuration, with separate policies and metrics. Mysuru is a synthetic isolation test. |
| Products | Curated third-party sellers, consumer sales, one seller per basket, one seller-managed delivery arrangement and manual tracking fallback. | Owned stock, multi-seller basket, pickup, regulated categories, cash on delivery, wholesale and organization procurement. |
| Services | Managed fixed-price and fixed-duration appointment booking. Professionals opt into availability. City operations assists assignment and reassigns exceptions. | Quote, inspection, managed teams, automated dispatch, in-house delivery, subscriptions, linked installation and bundles. |
| Commercial model | Partner is assumed to supply and fulfill. Platform operates discovery, checkout, service dispatch and first-line support. Working fee assumption is 10% of item or service principal, before tax and other charges. | Versioned commissions, commercial exceptions, additional payment methods and hybrid operating models. |
| Money and customer obligations | A payment-provider adapter, provider confirmation, internal ledger and independent reconciliation. Confirm seller-of-record, contracting party, invoice issuer, funds flow, return, warranty, dispute and rework ownership before public intake. | Providers and settlement policies may differ by city or category after approval. |

The marketplace model minimizes owned stock and initial fixed cost, while fulfillment quality depends on verified partners and available capacity. An owned-inventory model buys greater control at the cost of capital and handling. A hybrid can serve categories with distinct stock economics, with separate pricing, accounting and service-level rules. A services lead model is cheaper to operate but leaves booking and remedy with the professional. Managed appointments fit the initial promise of a visible slot and recoverable booking. In-house execution requires staffing and liability evidence. Preserve organization buyer and stock-location concepts in the data model. Add B2B tier pricing, quantity floors and buyer approvals only after commercial selection.

**Pilot criteria to confirm.** Two approved sellers with tested dispatch handoffs, at least two approved professionals for the active package, named dispatch/support and finance coverage, one synthetic pilot day per journey, documented opening hours and fallback procedures. Physical delivery closes with fulfillment proof and any returns. A service closes with job evidence and resolution of any rework or complaint. Both close financially after the applicable review window and reconciliation. Use the workload, cost and performance proposals in [delivery.md](delivery.md).

## R2 · Comparable operating practices

Evidence reviewed 5 December 2026. Vendor documentation describes published capabilities. Its operational performance and account eligibility require separate validation.

| Reference | What it does well and how | Evidence | Core Eye decision and verification |
|---|---|---|---|
| Amazon Seller India | Gives sellers explicit shipment work and several fulfillment arrangements, with fees deducted before settlement. | [Seller India FAQ](https://sell.amazon.in/sell-online/faq) | Adopt seller-visible dispatch and settlement states. Start with one arrangement because support is small. Simulate an unshipped order and prove that customer, seller and support see the same next action. |
| Urban Company | Uses professional-declared working slots and reports an emergency path for unavailability. | [Service professional enablement](https://investorrelations.urbancompany.com/announcements-and-highlights/service-professional-enablement) | Adopt declared availability, assisted assignment and a visible reassignment queue. Add automation after capacity and travel data can support it. Measure pending assignment time and cancellation impact. |
| Shopify | Represents an assigned fulfillment location on a fulfillment order, with scoped access. | [Fulfillment order assigned location](https://shopify.dev/docs/api/admin-graphql/2026-01/objects/FulfillmentOrderAssignedLocation) | Separate the seller offer from where a unit is picked and who can act on fulfillment. Start with one location per pilot seller while allowing several in the model. Verify that another seller cannot read or update the shipment. |
| Razorpay Route | Exposes linked-account transfers, settlements and reversal capabilities. | [Route documentation](https://razorpay.com/docs/payments/route) | Qualify an adapter candidate against partial refund, failed payout, reversal and independent report reconciliation. Provider account approval, applicable funds flow and export fields require confirmation. |
| W3C WCAG 2.2 | Defines testable accessibility criteria for interaction, reflow, focus and input assistance. | [WCAG 2.2](https://www.w3.org/TR/WCAG22/) | Target AA, including keyboard operation and recovery after form errors. Verify the purchase and booking journeys with real assistive technology before release. |

**Gap to test.** A paid transaction can become impossible to fulfill when stock disappears or a professional drops out. Customers then see a payment outcome without a credible delivery commitment, and operators must reconstruct who owns recovery. Add a queue that shows allocation or assignment, money state, age and next permitted action together. Hypothesis: during a pilot-day drill, the operator can identify the next safe action within two minutes in each lost-stock, late-payment and provider-decline scenario. Record elapsed time and any incorrect action.

## R3 · Team, responsibilities and access

One engineer may cover several engineering roles in the pilot. Independent reviewers approve money movement, privileged access, releases and field-safety policy changes. Named people must be assigned before live intake.

| Discipline | Pilot accountable work | Trigger for added coverage |
|---|---|---|
| Product and business analysis | Product owner and service designer own city, category, workflows, requirements and economics. | Add dedicated research and category ownership at multiple active cities or partner models. |
| Architecture, backend and data | Engineering lead and backend/data engineer own modules, migrations, contracts, transaction guards and retention design. | Add database or integrations specialist when query, throughput or incident targets are missed. |
| Commerce and field operations | Commerce lead verifies seller coverage. Dispatch lead owns provider availability, reassignment and training. | Dedicated city dispatcher if booking queue repeatedly exceeds response target. |
| Payments and finance | Finance operator reconciles. Independent finance approver reviews payout and refund policy. | Add reconciliation specialists when manual exceptions exceed same-day staffing. |
| UX, web, accessibility and mobile | Designer and web engineer own storefront, workspaces and accessibility. Mobile engineer owns signed Android and iOS builds. | Add native test and accessibility coverage before store submissions. |
| Security, privacy and trust | Security reviewer owns authorization, incident controls and evidence access. Trust lead owns field safety. | Specialist review before handling restricted evidence, increasing data scope or changing field policy. |
| Reliability, QA and release | Reliability engineer owns release/restore. QA validates journeys independently. | Add on-call coverage before hours or availability exceed the pilot agreement. |
| Onboarding, support and legal/tax | Operations onboards partners and staffs queues. Legal/tax reviewers confirm obligations and policies. | Dedicated support tiers or local specialist review for new cities or regulated categories. |

| Action | Executes | Approves | Failure owner |
|---|---|---|---|
| Price, policy or commission change | Seller or commercial operator | Commercial owner, finance for fee policy | Finance operations |
| Partner verification, publication, suspension | Verification reviewer or catalog operator | Partner trust lead | City operations |
| Shipment, dispatch and provider reassignment | Seller fulfillment or city dispatcher | Assigned city lead for exceptions | Commerce or dispatch lead |
| Disputes, rework and safety incidents | Support triage or trust lead | Trust for safety, finance for money | Trust duty lead or support shift owner |
| Refund, bank change and payout | Finance maker or authorized partner for request | Independent finance checker | Reconciliation lead |
| City opening, releases and incidents | City lead, reliability engineer or incident commander | Product owner plus applicable security, QA and operations reviewers | Incident commander |

| Actor and permission example | Resource scope and conditions |
|---|---|
| Guest `browse` and customer `read/update` | Guest sees approved, published, serviceable offers. Customer sees their own addresses, cart, orders, bookings and cases. |
| Seller owner `invite`; catalog editor `edit`; fulfillment staff `ship` | Own approved organization, assigned catalog or stock location. Publication and privileged grants require distinct approval. |
| Provider owner/dispatcher `schedule`; professional `accept/arrive/complete` | Own approved organization and eligible zones. Professional sees assigned job, masked customer data and purpose-limited visit details. |
| City operator `dispatch/pause`; verification reviewer `approve` | Explicit city scope. Platform-wide access requires explicit grant. City pause stops new work and preserves in-flight actions. |
| Support `triage`; trust `restrict` | Assigned cases with masked details. Time-limited elevation requires reason, actor and audit. |
| Finance maker `prepare`; checker `approve`; auditor `read` | Granted city or program. Maker cannot check their own change. Financial exports restricted and logged. |
| Delivery integration `update shipment`; payment integration `record callback` | Individual credential, provider reference and assigned resource. No browse or arbitrary update. |

Identity, organization membership, role grant, city scope and partner approval are distinct records. A partner may hold both seller and service roles. Reads, exports, downloads, jobs and writes resolve current permissions at the server. Invitation tokens are single-use and expire. Approval grants capability. Suspension and staff departure revoke new intake and access and route open obligations to a replacement owner. Recovery requires re-verification for privileged actors, session revocation and audit.

## R4 · Architecture decisions

Use the existing Node 24 runtime and synthetic sandbox in Stage 1. Initial shared staging target is a TypeScript modular monolith on Node 24 LTS, PostgreSQL with SQL-first migrations, a REST API contract and a separately launched transactional-outbox worker. Evaluate Next.js App Router and NestJS against a thin Node server once the Stage 1 contracts are stable, with Expo/React Native as the initial mobile candidate. Pin exact supported framework, database and mobile SDK patches after compatibility and security review in the consuming change. The current repository installer pins Node 24.22.3.

| Approach | Strength | Cost and choice |
|---|---|---|
| Existing Node server, SQLite for local fixtures | Reproducible, single machine, no external services. | Single writer and sandbox identity. Use to prove vertical slices before modeling real staging payments. |
| TypeScript, PostgreSQL, SQL migrations and modular commands | Shared contracts, transactions, stock and overlap constraints, known Ubuntu and managed hosting options. | Requires staging DB and migration operations. Preferred for the pilot. Split processes under a common release first. |
| Managed backend | Faster initial identity and object storage provisioning. | Tenant access, provider dependence and transaction behavior need careful integration. Keep reusable provider adapters and database exports. |
| Django/PostgreSQL | Mature admin and transaction support. | More web/API integration and a second server language for this team. Revisit if staffing and operational ownership favor Python. |

```mermaid
flowchart TD
  Client[Customer web and mobile] --> Edge[HTTPS edge]
  Staff[Partner and staff workspaces] --> Edge
  Edge --> API[Web and API]
  API --> Store[(PostgreSQL)]
  Store --> Worker[Outbox worker]
  Worker --> Providers[Payment and fulfillment providers]
  Providers --> Edge
  API --> Evidence[Private evidence storage]
```

```mermaid
flowchart TD
  Auth[Identity and city policy] --> Discovery[Catalog and eligibility]
  Discovery --> Reserve[Stock and appointment holds]
  Reserve --> Checkout[Orders and bookings]
  Checkout --> Delivery[Fulfillment and jobs]
  Checkout --> Finance[Money and reconciliation]
  Delivery --> Finance
  Delivery --> Support[Support and aftercare]
  Support --> Finance
```

Edge owns public TLS and request buffering. API and worker use scoped database credentials. Provider webhook ingress has distinct verification, rate limits and audit. Database and evidence storage stay private. Storefront indexing covers published catalog only. Services with high traffic may split when measured queue lag, release contention or scaling costs justify a boundary. Prefer PostgreSQL-supported backups, the public REST contract, versioned events, standard object storage and exportable data for portability. The smallest intended topology is one web/API process, one worker and separate PostgreSQL. Use a managed DB when cost and recovery requirements justify it.
