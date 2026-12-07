# Working on GETITALL — rules for every AI agent and person

Several AI agents (Claude, ChatGPT/Codex, Gemini, Copilot, Cursor and others) and people change this repository,
often on the same day. These rules keep their work from colliding and keep every change on record. CI enforces the
rules marked **(checked)**; a pull request that breaks them cannot merge. The process mirrors COREI-OS-MINI.

> **Transition (from 0.18.0 until the new application replaces the 0.16 build).** Two code bases live in this
> repository and run side by side on the server. The **0.16 build** (root `*.mjs`, `db/NNN-words.sql`, `ops/`,
> `mobile/`) keeps its checks (`.github/workflows/sandbox.yml`, `node ops/release-check.mjs`) and its update command
> `bash ./getitall update`. The **new platform** (`apps/`, `packages/`, `db/migrations/`, `scripts/`, `infra/`; Build
> Phase 0 onwards) has its own checks (`.github/workflows/platform.yml`, `node scripts/release-check.mjs`) and
> `bash ./getitall platform update`. Every release must pass **both** release checks. Rules marked *(new app)* apply
> to the new platform. Phase 0 status: `docs/rebuild/PHASE0.md`.

## 1. What the project is

GETITALL is Core Eye Group's institutional commerce platform: product shopping (like Amazon and Flipkart) and
home and centre services (like Urban Company), across many states, cities, areas and centres. It is one modular
application (API plus background worker), a customer website and app, a partner workspace, a field app and the
Core Eye console, on Ubuntu Server LTS.

Read before you change anything:

| Document | What it gives you |
|---|---|
| `docs/rebuild/REQUIREMENTS.md` | Everything the platform must do, roles, departments, access matrix, data map |
| `docs/rebuild/BLUEPRINT.md` | Architecture, code structure, sitemap, settings centre, dashboards, build phases |
| `docs/rebuild/BUILD_PROCESS.md` | This process explained step by step, and the transition from the 0.16 build |
| `docs/DECISIONS.md` | Decisions (`DEC-n`) and why |
| `docs/GAP_REGISTER.md` | Open gaps and work items (`MW-n`) |

**Keep every option open.** Never remove or narrow a market, city, area, category, provider, feature, setting or
role without the owner's explicit approval. If you need a default, add a setting with that default and record it
as a decision. Admins must be able to change business rules from the console; code enforces them.

## 2. Sources of truth

| What | Where | Rule |
|---|---|---|
| Release version | `VERSION`; *(new app)* also the `version` field of every `package.json` | Semantic version, raised by every release **(checked)** |
| What each release did and who built it | `CHANGELOG.md` | One entry per release, newest first: `## [x.y.z] · YYYY-MM-DD · Agent: <name>` **(checked)** |
| Decisions | `docs/DECISIONS.md` (`DEC-n`) | Each ID defined once **(checked)** |
| Gaps and work items | `docs/GAP_REGISTER.md` (`G-nn`, `MW-n`) | Each ID defined once **(checked)**; update the status of every gap you close |
| Database changes | 0.16 build: `db/NNN-words.sql`; *(new app)* `db/migrations/NNN_words.sql` | Unique numbers in order; never edit a file that is on main **(checked)** |
| Who is working on what | GitHub issues with label `claimed:<agent>` | Claim before you branch |

## 3. How to make a change

1. **Claim the work.** Find or open the GitHub issue for the work item. If it is labelled `claimed:<someone>`,
   pick something else. Otherwise add `claimed:<your-agent>` and a comment with your branch name.
2. **Start from the latest main.** `git fetch origin && git switch -c <agent>/<topic> origin/main`, for example
   `claude/catalogue-attributes` or `codex/slot-capacity`. Never commit to `main`; never force-push it.
3. **Build in a thin vertical slice with tests.** One slice = screen, API, data, permission, setting and tests
   together. Write the failing test first where you can. Run the whole suite, not only your test:
   0.16 build: `node --test && node ops/rollout-load.mjs 40`; *(new app)* `npm ci && npm run lint && npm run typecheck &&
   npm test && npm run test:e2e` (set `GETITALL_TEST_DATABASE_URL` to a disposable PostgreSQL database to run the
   database tests too; CI always does).
4. **Take numbers last, from the latest main.** Just before opening the pull request, `git fetch origin && git
   merge origin/main`, then take the next version above main's `VERSION` (MINOR for a feature, PATCH for a fix)
   and the next free `DEC-n`, `MW-n` and migration number. If main already holds your number, renumber yours.
5. **Record the release in the same pull request:** `CHANGELOG.md` entry (what changed, gap IDs, what was not
   verified, what is next); `DEC-n` for any decision; `MW-n` and gap statuses in `docs/GAP_REGISTER.md`.
6. **Check:** `node ops/release-check.mjs --base origin/main && node scripts/release-check.mjs --base origin/main` must both print `OK`.
7. **Open the pull request** with the template filled in (agent, version, gaps, evidence, guardrails, verified and
   not verified). Link the issue.
8. **Merge only when green and current.** If main moved while CI ran, merge main again, re-take numbers if needed,
   re-run the tests and wait for CI. Changes in protected areas (see `CODEOWNERS`) need the owner's approval.
   Use "Squash and merge". After merge, CI tags the release `v<version>`.
9. **Commit messages** start with the version (`0.17.0: …`) and end with a trailer naming the agent:
   `Agent: Claude` / `Agent: Codex` / `Agent: Gemini` / `Agent: <person>` (plus any co-author lines your tool adds).

## 4. Guardrails (never break these)

### Guardrails for the new application

- One modular application. Each module is the only writer of its own tables; others use its service or events.
- Money is integer minor units (paise); rates are integer basis points. No floating point in prices, fees, tax,
  refunds or payouts.
- Every money and stock change is an append-only ledger entry, written with its audit row in the same transaction.
- Maker-checker: money movements, payouts, write-offs above limit, partner activation and permission changes need
  a second, different person.
- Every screen and API checks permission by department role, geography scope and level. No bypass, no hidden admin
  routes.
- Geography (state, city, area, centre) and availability are data, never hard-coded.
- Every provider (payment, SMS, maps, courier, storage, search, KYC) sits behind an adapter; no provider SDK is
  called from business modules.
- Migrations are additive and rollback-safe: the previous release must still run on the new schema.
- No secrets, real customer data or real credentials in code, fixtures, logs, screenshots or docs.
- Every source file starts with a header comment: why it exists, purpose, must never, dependencies, consumers.
- Claims are backed by tests; say what was not verified.

### Guardrails for the 0.16 build (until it is replaced)

- No Kubernetes, Docker, Kafka or Redis. One modular application; SQLite until the owner decides otherwise (DEC-3).
- Money is integer minor units (paise); rates are integer basis points. No floating point in fees, prices or refunds.
- **Rollback-safe schema (DEC-4).** `ops/deploy.sh` rolls back to the previous release on a failed health check, and
  that release reopens the same database. Migrations only add tables, indexes and triggers; never add a column to a
  table an older release writes with `INSERT … VALUES`; never change `PRAGMA user_version`. The column-count test in
  `commerce.test.mjs` guards this.
- One owner per state: payments.mjs owns payment state; the pilot modules own order, booking and visit state.
- Every money-affecting change and its audit or event row are written in the same transaction; audit tables that are
  append-only stay append-only (database triggers).
- Maker-checker stays: payouts, reversals and commission rules need a second finance person.
- Synthetic data only in this sandbox. No secrets, real customer data or real payment credentials in code, fixtures,
  logs, screenshots or docs.
- Claims are backed by tests; say what was not verified.

## 5. Deploying (owner's Ubuntu server)

Only `main` is deployed, and only after CI is green. From the repository user on the server.

**0.16 build:**

```bash
cd ~/getitall && git switch main && bash ./getitall update && cat VERSION \
  && systemctl is-active getitall.service \
  && curl --noproxy '*' -fsS http://127.0.0.1:18981/health && echo && git rev-parse HEAD
```

`./getitall update` fast-forwards `main`, builds a release under `/opt/getitall/releases/<revision>`, switches the
`current` link, restarts `getitall.service`, checks `/health` for the exact revision and rolls back if it fails.

**New platform (Build Phase 0 onwards):**

```bash
cd ~/getitall && git switch main && bash ./getitall platform update && bash ./getitall platform status
```

`./getitall platform update` fast-forwards `main`, builds a release under `/opt/getitall-platform/releases/<revision>`
(`scripts/deploy.sh`), backs up and migrates the database when one is configured, switches the `current` link,
restarts `getitall-api` and `getitall-worker`, checks `/health` on port 18990 for the exact revision and restores the
previous release if it fails. `bash ./getitall platform rollback [REVISION]` goes back to an earlier built release
(`scripts/rollback.sh`). First setup, database, backups, HTTPS: `docs/rebuild/SERVER_SETUP.md`.

## 6. Handing over

Another agent may pick up your work tomorrow. The `CHANGELOG.md` entry is the hand-over note: what changed, which
gaps, what is next, and what you could not verify. Remove your `claimed:` label when the pull request merges or
you stop.
