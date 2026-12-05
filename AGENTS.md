# Working on Get It All — rules for every agent and person

Several AI agents (Claude, ChatGPT/Codex and others) and people change this repository. These rules keep releases
from colliding and keep every change on record. CI enforces the rules marked **(checked)** with
`node ops/release-check.mjs`; a pull request that breaks them cannot merge. The approach mirrors COREI-OS-MINI.

## 1. What the project is

Get It All is a Core Eye Group marketplace for physical products and local services (India first, INR, city by city).
It is one modular application: Node.js 24 (`node:http`, `node:sqlite`), server-rendered HTML, a JSON API and an Expo
mobile pilot, running under systemd on Ubuntu. Start with `docs/ARCHITECTURE.md`, `docs/DECISIONS.md` and
`docs/GAP_REGISTER.md`. Keep every option open: never narrow a market, city, payment provider, category or setting
without the owner's explicit approval. Record a reversible default as a decision instead.

## 2. Sources of truth

| What | Where | Rule |
|---|---|---|
| Release version | `VERSION` (the mobile app keeps its own version in `mobile/package.json`) | Semantic version, raised by every release **(checked)** |
| What each release did and who built it | `CHANGELOG.md` | One entry per release: `## [x.y.z] · YYYY-MM-DD · Agent: <name>`, newest first, matching `VERSION` **(checked)** |
| Decisions | `docs/DECISIONS.md` (`DEC-n`) | Each ID defined once **(checked)** |
| Gaps and work items | `docs/GAP_REGISTER.md` (gap IDs `G-nn`, work items `MW-n`) | Each ID defined once **(checked)**; update the status of every gap you close |
| Database changes | `db/NNN-words.sql`, applied in order by `migrate.mjs`, never edited after merge | Contiguous numbers; files on main never change **(checked)** |
| Source headers | every runtime `.mjs` | Starts with a `/** … */` header that includes **Must never** **(checked)** |

## 3. How to make a change

1. **Start from the latest main.** `git fetch origin && git switch -c <agent>/<topic> origin/main`, for example
   `claude/0.10.0-tax-invoices`. Never commit to `main` directly; never force-push it.
2. **Build with tests.** Write the failing test first where you can. Run the whole suite: `node --test` (Node 24.22.3),
   `node ops/rollout-load.mjs 40` and the `bash -n` checks in CI.
3. **Take numbers last, from the latest main.** Merge `origin/main` into your branch, then take the next version
   (MINOR for a feature, PATCH for a fix) and the next free `DEC-n`, `MW-n` and migration number.
4. **Record the release** in the same pull request: `CHANGELOG.md` entry (what changed, gap IDs, what was not
   verified, what is next), `DEC-n` for any decision, `MW-n` and gap statuses in `docs/GAP_REGISTER.md`.
5. **Check:** `node ops/release-check.mjs --base origin/main` must print `OK`.
6. **Pull request:** fill in the template (agent, version, gap IDs, evidence, guardrails, verified / not verified).
7. **Merge only when green and current.** If main moved while CI ran, merge it again and re-run.
8. **Commit messages** start with the version (`0.9.0: …`) and end with `Agent: <name>`.

## 4. Guardrails (never break these)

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

```bash
cd ~/getitall && git switch main && bash ./getitall update && cat VERSION \
  && systemctl is-active getitall.service \
  && curl --noproxy '*' -fsS http://127.0.0.1:18981/health && echo && git rev-parse HEAD
```

`./getitall update` fast-forwards `main`, builds a release under `/opt/getitall/releases/<revision>`, switches the
`current` link, restarts `getitall.service`, checks `/health` for the exact revision and rolls back if it fails.

## 6. Handing over

Another agent may pick up your work tomorrow. The `CHANGELOG.md` entry is the hand-over note.
