# Changelog

One entry per release, newest first. Heading: `## [x.y.z] · YYYY-MM-DD · Agent: <name>`. Each entry is the hand-over
note for the next agent or person: what changed, gap IDs, decision (DEC) and work item (MW), what was not verified,
and what is next. Rules: `AGENTS.md`. Releases 0.1.0–0.8.0 are described in `README.md` and `docs/`.

## [0.9.0] · 2026-12-05 · Agent: Claude
- Stage 1 · Commerce foundation (MW-1). Gaps: G-01, G-02, G-09, G-10, G-11 closed; G-03 partly closed.
  - **Catalogue (DEC-7).** Category tree for products and services; product masters with brand; SKUs (variants) with
    code and up to three options; city offers. Sellers can create a product and publish variants from the product
    workspace; `list_product` still works and now takes a category. Browse pages filter by category, listings show
    the category path and links to sibling variants. `GET /api/v1/categories`.
  - **Configurable commission (DEC-5).** Finance proposes rules by kind, city, seller and category; a second finance
    person approves (retiring a rule also needs a second person); the most specific rule wins; sellers see SKU offers
    only in cities where they hold the seller role; each line, booking and sale keeps the rate it was sold at. New
    page `/commission` (linked from the finance workspace). Defaults reproduce the 0.8.0 10%.
  - **Payments separated (DEC-6).** Every charge and every booking extra is a payment with its own state machine and
    append-only events, including late captures and partial refunds. Order, fulfilment, booking and visit statuses
    are shown separately on detail pages and in the API (`status`, `payments`).
  - **Migration ledger (DEC-4).** `migrate.mjs` applies `db/007+` in order with checksums. Migrations are additive so
    an automatic rollback to 0.8.0 still runs; rows 0.8.0 writes after a rollback are backfilled, and payments it
    left behind are reconciled, at the next start.
  - **Governance (DEC-1).** `AGENTS.md`, `CLAUDE.md`, this changelog, `docs/DECISIONS.md`, `docs/GAP_REGISTER.md`,
    `docs/ARCHITECTURE.md`, PR template, `ops/release-check.mjs` in CI. `ops/package.sh` ships every runtime module.
- Migrations 007–009. Tests: 38 (the 28 existing ones still pass; 10 new in `commerce.test.mjs` and `release-check.test.mjs`).
- Backup receipts also count payments and the last applied migration.
- Verified: full suite on Node 24.22.3 (three consecutive green runs); forward to 0.9.0, rollback to 0.8.0 with writes, forward again on one database.
- Not verified: the Ubuntu install itself (run the update commands in `AGENTS.md` §5); browser rendering of the new
  forms on a phone; screen reader pass.
- Owner decisions still open: O-1 … O-7 in `docs/GAP_REGISTER.md`.
- Next: Stage 2 (fulfilment and visit records own their state, service availability table, search).
