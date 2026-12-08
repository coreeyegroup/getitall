# GETITALL threat model (Phase 0, first pass)

Method: STRIDE over the blueprint architecture (front ends → Caddy → API and worker → PostgreSQL, cache, search,
storage → provider adapters). Each threat has an owner phase where its control is built and a test that proves it.
Reviewed again at every phase gate and before the Phase 7 penetration test.

## Assets, in order of harm if lost

1. Money: payments, refunds, payouts, ledgers, bank accounts of partners.
2. Personal data: phone numbers, addresses, KYC documents (DPDP Act).
3. Access: staff and partner accounts, role assignments, approval limits.
4. Stock and bookings: availability, reservations, provider schedules.
5. Business configuration: prices, commissions, settings, feature switches.
6. Availability of the service itself.

## Trust boundaries

Internet → Caddy (TLS) → API on 127.0.0.1:18990 → PostgreSQL; worker → provider APIs (payments, SMS, maps, couriers,
KYC); provider webhooks → API; staff console; deploy (owner's SSH → `./getitall platform update` → root).

## Threats and controls

| # | STRIDE | Threat | Control | Phase | Proof |
|---|---|---|---|---|---|
| T1 | Spoofing | Stolen customer OTP or SIM swap | OTP rate limits, short expiry, device binding, risk checks on new device + payout or address change | 1 | Tests for limits and expiry |
| T20 | Spoofing | Password guessing or reuse of a leaked password against user IDs | scrypt hashes; lock per user ID after wrong passwords (settings); unknown IDs answer like wrong passwords; first passwords set by an administrator must be replaced; authenticator still required for staff | 1 (done, 0.21.0) | `platform.spec.ts` user ID test; `password.spec.ts` |
| T21 | Elevation | One administrator resets another administrator's password and authenticator, becomes them and approves their own requests | Recovering someone who holds a role (password once they have logged in, or authenticator) is maker-checker while `identity.recovery.second_person_required` is on (default; switching it off is itself a risky, approved change); every credential reset ends the person's sessions; the server command stays the break-glass path. Residual: an administrator who sets a brand-new person's first password could log in before them; they find out at first login and the audit log shows it | 1 (done, 0.21.0) | `platform.spec.ts` user ID test |
| T22 | Spoofing | A stolen staff password used without a second factor, now that the authenticator is optional (DEC-33, owner direction) | Optional by owner choice; anyone may add one and is then always asked for it; the owner can require it for all staff (`identity.staff_mfa_required`) or chosen roles (`identity.mfa_required_roles`), both risky settings behind approval or the server command; removing your own needs a current code and ends other sessions; password lockout (T20) still applies | 1 (done, 0.22.0) | `catalogue.spec.ts` optional authenticator test |
| T23 | Tampering | A catalogue manager publishes a misleading or non-compliant listing | Publish check (legal label facts for packaged goods, HSN/SAC, GST, required attributes); optional second-person publishing (`catalogue.publish_second_person`); every draft, publish and switch audited | 2 (done, 0.22.0) | `catalogue.spec.ts` |
| T24 | Tampering | A pricing manager sets a wrong or self-serving price, or gives a large quote discount | Prices never above MRP; changes to live prices beyond `pricing.max_change_bp` and quote discounts beyond `pricing.quote_discount_approval_bp` need a second person; every price kept in append-only history; every change audited; changes limited to the manager's places | 1 (done, 0.23.0) | `pricing.spec.ts` |
| T25 | Spoofing | A fake business or institution obtains business prices or credit terms | Accounts start pending; activation needs a second person with `accounts:verify` and a recorded note; GSTIN check digit and state code checked; credit terms recorded only (no credit until Phase 5); business buying switched on per place | 1 (done, 0.23.0) | `pricing.spec.ts` |
| T26 | Spoofing | A fake or unlicensed partner sells, or a partner sells under an expired licence or without a brand's authorisation | Every part verified by someone other than who entered it, with a reason; activation needs a second person with `partners:approve`; offers are checked at the moment of asking against partner status, coverage, approved categories, licences verified and in date, and brand authorisation; expiring documents listed | 1 (done, 0.24.0) | `partners.spec.ts` |
| T27 | Information disclosure / Tampering | A partner's bank account number leaks, or someone changes it to divert payouts | The number is sealed with AES-256-GCM under `GETITALL_SECRET_KEY` and never returned (last four only); a change after a verified account puts payouts on hold until a second person verifies it; partner staff see only their own partner | 1 (done, 0.24.0) | `partners.spec.ts` |
| T28 | Tampering | A bulk file quietly damages many listings (wrong prices, removed variants, a typo column dropped) | Dry run first (the real import in a rolled-back savepoint, errors by row); unknown columns refuse the file; blank cells keep values and variants are never removed by a file; apply is all or nothing and needs a second person when the importer may not publish or second-person publishing is on; any batch can be reverted, refused while an item changed since; every item and batch audited; `catalogue:import` only | 2 (done, 0.25.0) | `phase2.spec.ts`, `imports/rules.spec.ts` |
| T29 | Spoofing | An untrained person is sent for a skilled service, or a test is passed by reading its answers | Offers for a service need someone on the partner's team holding every skill it names (setting per place); answers are marked on the server and never sent to the person taking the test; a retake waits; grants by hand need `academy:manage` and a note; revocation stops offers at once | 2 (done, 0.25.0) | `phase2.spec.ts` |
| T30 | Tampering / Injection | A cell in a downloaded CSV runs as a spreadsheet formula (CSV injection) | Cells starting with =, +, -, @ (other than numbers) are written with a leading apostrophe | 2 (done, 0.25.0) | `imports/rules.spec.ts` |
| T31 | Tampering / Repudiation | Stock quietly changed to hide theft or loss, or stock sold twice | Append-only movements with the level after each, written with the level in one transaction; database refuses negative stock and over-holding; large write-offs need a second person; every change audited; partner staff only at their own locations | 3 (done, 0.26.0) | `cart/stock-cart.spec.ts` |
| T33 | Tampering / Repudiation | A refund is paid twice, paid above what was received, or an invoice is changed after issue | Refunds are capped at money received less refunds already asked for; a gateway refund is claimed (`sending`) before the gateway is called and an unclear answer is left for a person, never retried; refund webhooks are signed and stored once; return and late-payment refunds above `payments.refund_approval_paise` need a second person; invoices and credit notes are refused any update or delete by the database and numbered gap-free per seller and year | 3 (done, 0.28.0) | `phase3.spec.ts` |
| T34 | Elevation of privilege | A seller acts on, or reads the invoice of, another seller's order | Every fulfilment step checks `orders:manage` over the delivery place or the selling partner's own staff role; strangers get 404 | 3 (done, 0.28.0) | `phase3.spec.ts` |
| T32 | Tampering | A customer changes a price, seller or stock figure in the cart | The cart stores only variant, pack and quantity; every view re-prices through the resolver and re-checks stock; buying for an account needs an active buyer or admin role there | 3 (done, 0.26.0) | `cart/stock-cart.spec.ts` |
| T2 | Spoofing | Staff account takeover | Password plus an authenticator that is optional by owner choice and can be required for all staff or chosen roles (DEC-33, T22); session timeout; new-device alerts | 1 | Login tests; access review |
| T3 | Spoofing | Forged payment webhook marks an order paid | Signature check per adapter over the raw body; amount and order matched against our record; event stored once by provider ID; the customer's return asks the gateway, never the browser | 3 (done, 0.27.0) | Adapter contract tests with bad signatures |
| T4 | Tampering | Price or quantity changed in the browser | Server recomputes every price, tax and total from its own data; client values ignored | 2–3 | Cart tests with tampered input |
| T5 | Tampering | Edited migration or hand-edited production data | Release check refuses edited migrations; checksum check at deploy; database roles per module; audit triggers | 0 (done) / 1 | `release-check`, migration tests |
| T6 | Tampering | Insider changes a payout bank account then approves the payout | Maker-checker with different people; bank change cools off and needs re-verification; alerts to partner | 5 | Permission and maker-checker tests |
| T7 | Repudiation | "I did not approve that refund" | Append-only audit with request ID, actor, before/after; logs shipped off the server | 1 | Audit tests; trigger blocks update and delete |
| T8 | Information disclosure | Broken object-level access: partner A reads partner B's orders by changing an ID | Every query scoped by role assignment and organisation in the service layer; UUIDs; tests per endpoint | 1 onward | Permission test matrix in CI |
| T9 | Information disclosure | Personal data in logs, errors or support screens | Masking by default; structured logs without bodies; reveal action logged | 1 | Log tests; review |
| T10 | Information disclosure | Secrets in the repository | Settings only in `/etc/getitall-platform/platform.env` (root only, 0600); secret scanning on GitHub | 0 (done) | Repository scan |
| T11 | Denial of service | Bots exhausting OTP, search or checkout | Rate limits at Caddy and API; CAPTCHA option; Cloudflare in front (option) | 1 / 7 | Load test at 3× |
| T12 | Denial of service | Slot or stock hoarding by holding carts | Carts hold nothing; a checkout holds stock only for `checkout.payment_minutes` and expires; per-customer hold limits later | 3 (stock done, 0.27.0) / 4 (slots) | Reservation tests |
| T13 | Elevation of privilege | Admin grants themselves a higher role | Permission changes need a second approver; nobody approves their own assignment; quarterly access review | 1 | Maker-checker tests |
| T14 | Elevation of privilege | A compromised service process reads the whole server | systemd sandbox: dynamic user, read-only system, no home access, no capabilities; API bound to localhost | 0 (done) | Unit files; `systemd-analyze security` |
| T15 | Supply chain | Malicious npm package or install script | Lockfile with `npm ci`, install scripts off, Dependabot or similar alerts, review of new dependencies | 0 (done) / 1 | CI `npm ci --ignore-scripts` |
| T16 | Supply chain | Tampered Node.js download on the server | Pinned version with SHA-256 checksum check | 0 (done) | `scripts/deploy.sh` |
| T17 | Operations | Bad release takes the site down | Health check of the exact revision, automatic rollback, one-command manual rollback, backup before migration | 0 (done) | Deploy and rollback drill |
| T19 | Tampering | Another website makes a signed-in admin's browser change data (CSRF), or injected script steals the session | Console session in an HttpOnly, SameSite=Strict cookie limited to `/api/v1`; changes with the cookie need the `X-GetItAll-Client` header; strict Content-Security-Policy (same origin only, no framing) | 1 (done) | `platform.spec.ts` cookie test; `health.spec.ts` CSP test; browser test fails on CSP violations |
| T18 | Operations | Database lost | Nightly and pre-deploy backups, WAL archiving off server (Phase 1), restore drill each phase | 0 / 1 | Restore drill log |

## Done in Phase 0

T5 (migration rules), T10 (settings outside the repository), T14 (systemd sandbox, localhost bind), T15 (lockfile,
no install scripts), T16 (checksummed runtime), T17 (health-gated deploy with automatic rollback, pre-migration
backup). The others are built in the phase named, each with its test.
