## Agent and version
- Agent (Claude, Codex, Gemini, Copilot, Cursor, person):
- Version (next above main's VERSION):
- Issue (claimed with `claimed:<agent>`): #
- [ ] Merged the latest `origin/main` just before opening this; numbers (version, DEC, MW, migration) taken after that
- [ ] `CHANGELOG.md` entry `## [x.y.z] · date · Agent: <name>`
- [ ] Release check prints OK: `node ops/release-check.mjs --base origin/main` (new app: `node scripts/release-check.mjs --base origin/main`)

## Gap and decision
- Gap register IDs closed or changed (docs/GAP_REGISTER.md):
- Decision record (docs/DECISIONS.md, DEC-…):
- Build phase (BLUEPRINT.md, Phase 0–8):

## What changed
-

## Settings and options
- New or changed settings (name, scope, default, maker-checker yes/no):
- Options kept open / nothing narrowed without owner approval:

## Evidence (claims are backed by tests)
- Tests added or changed (permissions, failures, retries, refunds, stock, time zones — as they apply):
- Test results (0.16 build: `node --test`; new app: `npm run lint && npm run typecheck && npm test && npm run test:e2e`):
- Screens checked (desktop and mobile width):

## Guardrails
- [ ] Each module writes only its own tables
- [ ] Integer paise and basis points; no float in money
- [ ] Money and stock changes are ledger entries, audited in the same transaction
- [ ] Maker-checker kept for money, write-offs, partner activation, permissions
- [ ] Permission checks by role, scope and level on every new screen and API
- [ ] Providers only behind adapters
- [ ] Migration is additive and the previous release still runs
- [ ] No secrets or real customer data
- [ ] Header comment in every new file

## Verified / not verified
- Verified:
- Not verified:
