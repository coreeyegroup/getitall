# Get It All

Get It All is a Core Eye Group marketplace for physical products and local services. This release runs a loopback-only sandbox with synthetic listings, users, orders, bookings and money movements.

> Changing this repository (any AI agent or person): read [AGENTS.md](AGENTS.md) first — versions, numbering, CHANGELOG, tests and guardrails. Release history: [CHANGELOG.md](CHANGELOG.md). Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Decisions: [docs/DECISIONS.md](docs/DECISIONS.md). Gaps, stages and open owner decisions: [docs/GAP_REGISTER.md](docs/GAP_REGISTER.md).

[Phase 0 blueprint](docs/phase-0/README.md) covers the architecture, workflows and launch gates.

## New platform, Phase 3 complete: fulfilment, invoices, returns and refunds (0.28.0)

Sellers accept, pack and dispatch their orders through a courier adapter with tracking; dispatch issues the GST
invoice (CGST and SGST inside a state, IGST across states) from a gap-free series per seller and year; buyers return
products within their return days; a received return restocks, issues a credit note and refunds the money (through
the gateway, or by bank transfer for cash on delivery; a second person above a limit). The Phase 3 exit test runs an
order from search to delivered to returned to refunded. Status: [PHASE3.md](docs/rebuild/PHASE3.md).

## New platform, Phase 3 checkout, payments and orders (0.27.0)

Checkout splits a cart into one order per seller under one payment, holds the stock while the customer pays, and takes
payment through Razorpay or Cashfree (signed webhooks, a fallback gateway per place) or cash on delivery where switched
on. Status: [PHASE3.md](docs/rebuild/PHASE3.md).

## New platform, Phase 3 stock and cart (0.26.0)

Stock locations with an append-only stock ledger and reservations, shop search and product pages for a place, and a
cart priced line by line, checked against stock and split by seller. Status: [PHASE3.md](docs/rebuild/PHASE3.md).

## New platform, Phase 2 complete (0.25.0)

Academy (modules and tests per skill; a pass grants the skill a service needs, and skill gating stops offers from
partners without it), bulk import of products from CSV with a dry run, all-or-nothing apply and revert, assortments
that limit what an institution may buy, and AMC templates. Status: [PHASE2.md](docs/rebuild/PHASE2.md).

## New platform, Phase 2 partners (0.24.0)

Suppliers, distributors, service companies, professionals and centres, verified part by part and activated by a
second person; agreements, documents with expiry, payout hold after a bank change; partner offers at their own price
lists, chosen by the offer-ranking setting; a partner workspace in the console. Status:
[PHASE2.md](docs/rebuild/PHASE2.md).

## New platform, Phase 2 pricing and buyers (0.23.0)

Price lists for retail, business, institutional and contract buyers by place, volume breaks, rules, quotes and a
"why this price" answer; business and institution accounts with sites, GSTINs, people and agreements. Status:
[PHASE2.md](docs/rebuild/PHASE2.md).

## New platform, Phase 2 catalogue (0.22.0)

Products and services in one category tree, listings with draft and review, variants and packs, service options and
add-ons, availability by place and buyer type, all in the console. The authenticator app is now optional. Status and
next releases: [PHASE2.md](docs/rebuild/PHASE2.md).

## New platform, console (0.20.0)

Build Phase 1 is complete in code: the Core Eye console (`apps/console`, Next.js) is served by the API at
`/console`. Log in with a phone code and an authenticator app, then manage places, people and access, roles,
settings, approvals and the audit log. Open it: [SERVER_SETUP.md](docs/rebuild/SERVER_SETUP.md) section 4a.

## New platform, Build Phase 1 back end (0.19.0)

Login, people, departments, roles and scoped permissions with maker-checker, the geography tree, the settings engine
and the audit log, on PostgreSQL. Setup: [SERVER_SETUP.md](docs/rebuild/SERVER_SETUP.md) sections 4 and 4a; status:
[PHASE1.md](docs/rebuild/PHASE1.md); endpoints: [API_CONTRACT.md](docs/rebuild/API_CONTRACT.md).

## New platform, Build Phase 0 (0.18.0)

The rebuilt application starts here, running beside the 0.16 build: `apps/api`, `apps/worker`, `packages/`,
`db/migrations/`. Develop with Node.js 24 (`.nvmrc`): `npm ci && npm test && npm run test:e2e`. Server:
`bash ./getitall platform update` ([setup](docs/rebuild/SERVER_SETUP.md)). Status of Phase 0:
[PHASE0.md](docs/rebuild/PHASE0.md); decisions: [docs/adr](docs/adr/README.md).

## Rebuild (0.17.0)

GETITALL is being re-architected from scratch: [requirements](docs/rebuild/REQUIREMENTS.md),
[build blueprint](docs/rebuild/BLUEPRINT.md) and [build process](docs/rebuild/BUILD_PROCESS.md). The 0.16 build
below keeps running until the new application replaces it (DEC-27).

## Invoice models (0.16.0)

Platform settings › GST and invoicing › Invoice model chooses, per city and category, who invoices the customer: GST
law per line (default), the platform as the partner's agent, or the platform buying and reselling. Each order keeps
the model of its first invoice. Decision DEC-26; confirm each model with a chartered accountant before live use.

## Stage 4 real payments, sandbox (0.15.0)

Razorpay Route, Cashfree Easy Split, PayU Split Payments, Juspay, a nodal or escrow bank account and the simulator all
sit behind one contract. Platform admins choose providers per city and category at `/payments-setup` (link "Payment
providers"), with ordered failover; signed provider webhooks capture payments once; payouts are net of TCS, TDS and
s.9(5) GST and become split instructions; finance reconciles each provider's daily report. Decisions DEC-23 to
DEC-25. No live keys: each adapter must be checked in its provider's sandbox before live use.

## Stage 3c stock locations (0.14.0)

Distributors keep stock at one or more locations per city (`/inventory`, link "Stock and locations"): receive,
count and transfer stock, and choose where each order ships from. Every change is in an append-only stock ledger;
the page shows on hand, promised to customers and for sale, and lists any change no command explains. City
operators see it read-only. Decision DEC-22.

## Stage 3b GST, invoices and statements (0.13.0)

Distributors invoice goods when they ship; providers (or the platform, for s.9(5) home services) invoice services
when done; refunds get credit notes; each payout gets a statement and a commission invoice, with TCS and TDS
computed. Documents are at `/tax` and linked from order and booking pages; GST rules are in Platform settings.
Decisions DEC-19 to DEC-21. Seeded HSN/SAC codes and rates are synthetic: confirm with a chartered accountant.

## Stage 3a partner onboarding (0.12.0)

Distributors and service businesses enter their business details, PAN, GST, payout bank account and documents at
`/partner`; city operators check each part against an accepted document at `/partner-review`. A new business is
approved only after verification, and payouts wait whenever a new bank account is not yet verified. Documents are
stored in the state directory under `documents/` (back it up with the database). Decisions DEC-17 and DEC-18.

## Stage 2b fulfilment and availability (0.11.0)

Distributors accept and pack orders against promise times set per city; providers publish working windows and
customers pick a time from a package page; each visit is recorded with its professional and timing; city operators
see what is late at `/operations`. Decisions DEC-14 to DEC-16.

## Stage 2a suppliers, search and settings (0.10.0)

Suppliers (brands, wholesalers) own products and SKUs and authorise which distributors may sell them; several
distributors can offer the same SKU in a city at their own price. Customers can search products and services by name,
brand or category. Platform admins manage people, roles, organisations and categories at `/settings`. Blueprint:
`docs/BLUEPRINT.md`; decisions DEC-10 to DEC-13.

## Stage 1 commerce foundation (0.9.0)

| Capability | Where |
|---|---|
| Categories, products, SKUs (variants) | Browse filters on Shop and Book services; sellers use **Product workspace › Create product with variants** and **Publish variant (SKU)**. `GET /api/v1/categories`. |
| Configurable commission | Finance: **Workspace › Commission rules** (`/commission`). One person proposes, a second approves. Orders keep the rate they were sold at. |
| Separate order, fulfilment, booking, visit and payment status | Product order and service booking pages, and `status` / `payments` in their API responses. |
| Migration ledger | `schema_migration` table; files `db/007+` apply in order once. Rollback to 0.8.0 stays possible. |

## Named sandbox access

[Named access operations](docs/named-access.md) covers enabling individual logins, assigning the existing dashboard accounts, managing passphrases and revoking access. For private development, named sign-in defaults to a six-character minimum and one hidden password prompt. The minimum and optional confirmation can be configured.

[Admin HTTPS setup](docs/admin-https.md) covers opening the Main Admin dashboard in a browser with Cloudflare Access and a named account.

## Phase 5 dashboards and city rollout

[Dashboard and city operations guide](docs/city-rollout.md) explains the four private dashboards, the Mysuru rollout rehearsal, approval gates, pause, recovery and capacity testing.

## Phase 4 mobile pilot

[Mobile pilot setup and test checklist](docs/mobile-pilot.md) covers Android and iOS builds, private connectivity and the supported customer journeys.

## Phase 3 service pilot

[Service pilot walkthrough](docs/service-pilot.md) covers provider review, appointment publishing, payment holds, rescheduling, dispatch, restricted safety reports, consented extras, rework and simulated settlement. Run it in the private sandbox. The public domain serves the catalog.

## Phase 2 product pilot

[Product pilot walkthrough and release gates](docs/product-pilot.md) covers seller reviews, stock, held checkout, shipments, returns, simulated payouts and reconciliation. The public domain serves browse pages. Product transactions run through the private sandbox.

## Phase 1 foundation

| Blueprint item | Sandbox outcome |
|---|---|
| P1-01 · Runtime and fixtures | Build artifacts, SQLite initialization and seed data, revision health, CI, and persistent startup with Node 24.22.3. |
| P1-02 · Identity and scope | Expiring sessions; role, city and partner restrictions; filtered discovery; scoped views and audited actions. |
| P1-03 · Product | Single-unit checkout, seller packing, shipment and delivery, then payout and report comparison. |
| P1-04 · Service | Capacity-aware checkout, assisted assignment, professional acceptance, arrival and completion, then payout and report comparison. |
| P1-05 · Recovery and city isolation | Scoped Mysuru opening and Bengaluru pause, no new intake while paused, ongoing transaction visibility, and live snapshot to separate restore. |

Run `node --test` to execute both HTML form flows and their JSON contracts, scope and contention checks, a payout mismatch case, and restore and packaged restart drills. This suite exercises the deployed launcher locally. Ubuntu activation and browser rendering are separate smoke checks.

## Local sandbox

Use Node.js 24.22.3. From the project directory, start the server with a temporary access code supplied by your shell. Use a random code of at least 24 characters that is unique to this sandbox.

```bash
read -rsp 'Sandbox access code: ' GETITALL_ACCESS_CODE
printf '\n'
GETITALL_ACCESS_CODE="$GETITALL_ACCESS_CODE" node app.mjs
```

Open http://127.0.0.1:18981 in your local browser. The app stores state under `.marketplace/`. Choose a different private directory using `STATE_DIRECTORY` for a fresh dataset or recovery drill. Set `GETITALL_PORT` to run another isolated instance. Without a configured code, guests can browse and sign-in is disabled. Rotating to a new code requires a fresh session. The shared code gives a tester access to **all synthetic roles**. Keep the sandbox on loopback and use synthetic data or evidence.

### Run a pilot-day walkthrough

| Step | Entry and action | Expected result |
|---|---|---|
| Shop | Open the [Phase 2 product walkthrough](docs/product-pilot.md#pilot-walkthrough) | Use the cart, delivery and finance workspaces for product orders. |
| Book | As Asha, Book services → Appliance setup → confirm zone and simulated payment | Activity shows Awaiting assignment. A competing checkout for the same slot is rejected. |
| Execute | As Ishan, assign Neha. Switch to Neha and accept, record arrival, then enter synthetic completion evidence. | Activity shows Completed. Declining an assignment returns it to the operator for another assignment. |
| Close | As Kiran, simulate and reconcile the service payout. Alternatively, before payout, submit a full refund request as Asha and approve as Kiran. | Reconciled or Refunded appears in the customer timeline. A pending refund blocks payout. |
| Open/pause | As Riya, open Mysuru. In Shop, select Mysuru. As Ishan, pause Bengaluru intake with an in-flight test transaction. | Only city-scoped operators can change intake. Open records remain actionable after a pause. |

The seeded appointment start times are two days after database initialization. For a repeat walkthrough after they expire, start a separate instance with a fresh state directory.

### Verify and recover

```bash
node --test
bash -n getitall
bash -n ops/deploy.sh
bash -n ops/package.sh
node backup.mjs snapshot .marketplace/sandbox.sqlite /path/to/new/snapshot.sqlite
node backup.mjs restore /path/to/new/snapshot.sqlite /path/to/new/recovery/sandbox.sqlite
```

Create the destination directory first and restrict its permissions. Both commands require a new output file and verify schema, SQLite integrity and foreign keys. Compare the receipt counts with the source. To verify recovery, point a second server at the recovery directory, choose a separate port, sign in with a fresh session, and advance a synthetic in-flight record. Confirm the original sandbox remains at its earlier state. Any existing sessions are cleared from restored copies.

For a failed checkout, refresh the listing to see new price, coverage or availability. An HTTP retry of the same checkout with the original idempotency key returns the same transaction ID. When reconciliation reports a mismatch, finance leaves the transaction in Payout simulated and compares the recorded report against the journal. Keep the auditor's trace and reproduce any adjustment in an isolated copy. There is no external transfer or automatic corrective payout.

## Ubuntu sandbox install and update

On Ubuntu 22.04 or 24.04, use your normal repository user and an explicitly approved revision. The first install requires an empty `~/getitall` directory or the correct checkout on `main`.

```bash
cd ~/getitall
test -d .git || git clone --branch main https://github.com/coreeyegroup/getitall.git .
bash ./getitall install
```

For subsequent updates use `bash ./getitall update` from the checkout. The command advances `main` only by fast-forward and activates the exact fetched revision. Failed health checks trigger a rollback to the previous running release when available. Take an approved snapshot before updating a running sandbox if you need to retain its records.

The sandbox runs as `getitall.service` on `127.0.0.1:18981` with a private systemd state directory. Set the optional access code **before** you update to enable the demo accounts at startup.

```bash
sudo install -d -m 0755 /etc/getitall
if ! sudo test -e /etc/getitall/sandbox.env; then
  sudo bash -c 'umask 077; set -o noclobber; : > /etc/getitall/sandbox.env'
fi
sudo chmod 0600 /etc/getitall/sandbox.env
sudoedit /etc/getitall/sandbox.env
```

In the editor add `GETITALL_ACCESS_CODE=` followed by a private random value of at least 24 characters. Keep the value out of Git, shell history and support output. If you change it after installation, apply the change with `sudo systemctl restart getitall.service`.

Verify the running release with `systemctl is-active getitall.service` and `curl --noproxy '*' -fsS http://127.0.0.1:18981/health`. Compare the health response's `revision` with `git rev-parse HEAD`. For remote access, tunnel with `ssh -N -L 18981:127.0.0.1:18981 coreeye@core-node` and browse to http://localhost:18981.

If activation fails, check `journalctl -u getitall.service -n 50 --no-pager` and verify the revision serving `/health`. The running service can roll back to the previous release while the checkout retains the new revision for diagnosis. Preserve the sandbox database and use the restore drill to inspect or replay test work in isolation.
