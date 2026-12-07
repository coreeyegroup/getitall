# Architecture decision records (ADR)

Technical decisions for the new platform, one file each, numbered in order. Business choices that an admin can change
are settings, not ADRs (blueprint, "Open decisions as settings"). Company-level decisions stay in
`docs/DECISIONS.md` (`DEC-n`); an ADR that the owner signs gets a `DEC-n` row pointing to it.

| ADR | Blueprint decision | Title | Status |
|---|---|---|---|
| [0001](0001-commerce-engine.md) | D-6 | Commerce engine: own modules, with a timed spike against Medusa | Proposed, owner to sign after the spike |
| [0002](0002-languages-frameworks.md) | D-7 | TypeScript, Node.js 24 LTS, NestJS, Next.js, React Native | Proposed; Phase 0 skeleton built on it |
| [0003](0003-hosting-database.md) | D-8 | Ubuntu server with systemd, PostgreSQL, portable to managed services | Proposed |
| [0004](0004-identity-permissions.md) | D-9 | Identity provider behind an adapter; permissions as data in our own module | Proposed |

## Status words

- **Proposed**: the recommended choice. Work may start on it only where the step is cheap to reverse; the ADR says
  how cheap.
- **Accepted**: the owner signed (name and date in the file) and a `DEC-n` row exists.
- **Superseded by NNNN**: replaced; kept for history.

## Template

```
# NNNN · Title
Status · Date · Deciders · Blueprint decision (D-n)
## Context        what forces the decision, with evidence
## Options        each option: what it is, strengths, weaknesses, evidence (observed / vendor claim / inference)
## Decision       the choice and the decisive trade-off
## Consequences   what becomes easy, what becomes hard, cost to reverse
## Revisit when   the conditions that would change the decision
```
