# Build Phase 0: foundations and design · status

Blueprint Phase 0 ("Foundations and design", 4 weeks). Exit gate: *owner signs the design; a hello-world release
deploys to all three environments and rolls back.* This file tracks every deliverable, who owns it, and its state.
Release 0.18.0 delivered the engineering half; 0.20.0 adds browser tests and the console's first design tokens. The
design half (Figma design system, wireframes) and the signatures need people outside the repository.

## Deliverables

| Deliverable | State in 0.20.0 | Where | Remaining |
|---|---|---|---|
| Monorepo | Done | `apps/api`, `apps/worker`, `packages/env`, `packages/db`, root `package.json` (npm workspaces), `.nvmrc` | Further folders (`modules/`, `adapters/`, front ends) are created by the phase that fills them |
| API and worker skeleton | Done | NestJS 12 API with `/health`, `/api/v1` prefix, JSON logs, security headers, clean shutdown; worker with heartbeat | Business modules from Phase 1 |
| Database migrations | Done | `packages/db` runner (ordered, once, advisory lock, SHA-256 checksums, one transaction each); `db/migrations/001_platform_foundation.sql` | PostgreSQL on servers (setup below) |
| CI | Done | `.github/workflows/platform.yml`: release rules, lint, types, unit tests against PostgreSQL 18, end-to-end smoke test, migrations twice | Done in 0.20.0: Playwright browser test of the console (`scripts/browser.mjs`) with screenshots. Owner adds the "platform" check to branch protection |
| Deploy and rollback | Done; run on core-node (0.18.0 to 0.19.1, history in `/opt/getitall-platform/history.log`) | `scripts/deploy.sh`, `scripts/rollback.sh`, `./getitall platform update | rollback | status`, `infra/systemd/*`, `infra/caddy/Caddyfile` | Rollback drill once on core-node: `bash ./getitall platform rollback`, then `bash ./getitall platform update` |
| Decision records D-6 to D-9 | Proposed | `docs/adr/0001` to `0004` | Owner signs; commerce-engine spike (ADR 0001) runs before Phase 2 |
| Full data model | Draft | `docs/rebuild/DATA_MODEL.md` | Review with the architect and finance (ledger), then migrations per phase |
| API contract | Started | `docs/rebuild/API_CONTRACT.md`, `docs/rebuild/openapi.yaml` | Grows with each module |
| Threat model | First pass | `docs/rebuild/THREAT_MODEL.md` | Review at each gate |
| Carry-over review (D-13) | Listed below | This file | Owner confirms which rules carry over |
| Design system in Figma | Started in code: colour, spacing and type tokens in `apps/console/src/app/globals.css` | Figma needs a designer and the owner's brand choices | Phase 0 design track |
| Wireframes of every page | Not started | Needs a designer; page list is the blueprint's website section | Phase 0 design track |
| Three environments | Development works; production and staging scripts ready | ADR 0003 | Owner chooses staging host (second server or second instance) |

## Exit-gate check

| Gate item | State |
|---|---|
| Hello-world release deploys | Done on core-node (production) |
| …and rolls back | Ready to run: deploy a second release, then `bash ./getitall platform rollback` |
| In all three environments | Development (CI and local) and production (core-node) done; staging waits for the owner's choice of host (same scripts) |
| Owner signs the design | Waiting on ADR signatures, data-model review, design system and wireframes |

## Carry-over from 0.16 (D-13: rules carried as specifications and tests, not code)

Each rule becomes an acceptance test in the phase that builds its module. "Change" marks where the requirements
replace the 0.16 rule.

| 0.16 decision | Rule | Carry over as | Phase |
|---|---|---|---|
| DEC-4 | Rollback-safe, additive migrations | Kept: AGENTS.md guardrail and migration checks | 0 (done) |
| DEC-5, DEC-12 | Commission and platform settings are configuration, not code | Kept: settings engine | 1 |
| DEC-6 | Payments are their own aggregate | Kept: payments module, one owner of payment state | 3 |
| DEC-7, DEC-11 | Category › product › SKU › offer; several authorised distributors per SKU per area | Kept; scope moves from city to area | 2 |
| DEC-9 | Single-seller, single-city cart | **Change**: unified multi-seller cart (blueprint D-4), as a setting | 3 |
| DEC-10 | Supplier and distributor are separate roles | Kept: organisation capabilities | 2 |
| DEC-13 | Word-match search | **Change**: search adapter (Meilisearch default) | 3 |
| DEC-14, DEC-15, DEC-16 | Fulfilment promise times; availability windows; visit records | Kept, generalised to area capacity and slots | 3–4 |
| DEC-17, DEC-18 | Partner verification before approval; payout hold after a bank change | Kept: partner activation maker-checker; bank change cool-off (threat T6) | 2, 5 |
| DEC-19, DEC-20, DEC-26 | GST issuer per line; GST arithmetic and numbering; invoice models as a setting | Kept as specifications with the 0.16 tests as examples; CA review stays required | 3, 5 |
| DEC-21, DEC-25 | Payout statements; statutory amounts kept back; splits follow payouts | Kept | 5 |
| DEC-22 | Stock ledger beside the sellable number | Kept: inventory ledger | 3 |
| DEC-23, DEC-24 | Every payment provider behind one contract; failover only on a definite refusal | Kept: payment adapter rules | 3 |
| DEC-3 | SQLite | **Change**: PostgreSQL (ADR 0003) | 0 (done) |
