## Agent and version
- Agent (Claude, Codex, ChatGPT, person):
- Version (next above main's VERSION):
- [ ] Merged the latest `origin/main` just before opening this; numbers (version, DEC, MW, migration) taken after that
- [ ] `CHANGELOG.md` entry `## [x.y.z] · date · Agent: <name>`
- [ ] `node ops/release-check.mjs --base origin/main` prints OK

## Gap and decision
- Gap register IDs closed or changed (docs/GAP_REGISTER.md):
- Decision record (docs/DECISIONS.md, DEC-…):
- Stage (docs/GAP_REGISTER.md › Stages):

## What changed
-

## Evidence (claims are backed by tests)
- Tests added or changed (rejects, retries, expiry, partial refunds, restarts, rollback, reconciliation breaks — as they apply):
- `node --test` result:
- Screens checked:

## Guardrails
- [ ] No Kubernetes, Docker, Kafka or Redis
- [ ] Money in integer minor units; rates in integer basis points
- [ ] Rollback-safe schema: new tables only, no new columns on tables 0.8.0 writes positionally, user_version unchanged
- [ ] State change and its audit/event in the same transaction
- [ ] Maker-checker kept for payouts, reversals and commission
- [ ] No secrets or real personal data in code, fixtures or logs
- [ ] Header with "Must never" in every new runtime file

## Verified / not verified
- Verified:
- Not verified:
