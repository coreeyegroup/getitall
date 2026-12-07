# 0001 · Commerce engine: own modules, with a timed spike against Medusa

Proposed · 7 Dec 2026 · Architect (Claude), owner signs · Blueprint decision D-6

## Context

GETITALL sells products (marketplace, many sellers, stock per location) **and** books services (slots, providers,
visits, rework), across a five-level geography where availability and price change per area (requirements,
"Multi-state, city, area and centre operations"). Admins must change business rules from the console with
maker-checker. Money and stock are append-only ledgers in integer paise (AGENTS.md guardrails). The question is
whether an open-source commerce engine should carry the product side, or whether we build our own modules.

## Options

| Option | What it gives | Where it falls short for GETITALL | Evidence |
|---|---|---|---|
| **Medusa v2** (MIT core; v2.23.2 on npm, Node 22+) | Modular commerce framework in TypeScript: products, carts, orders, pricing, workflows, admin UI | No service bookings or slot capacity; multi-vendor marketplace and area-scoped availability are custom work; its role-based access control sits in the Enterprise Edition under a commercial licence; our ledgers and maker-checker would sit beside its own order and payment model | npm registry (observed 7 Dec 2026); repository README and `ENTERPRISE-LICENSE.md` (observed); "build marketplaces" is a vendor claim |
| **Vendure v3** (GPLv3 or paid commercial licence since v3.0, 2024; v3.8.2 on npm) | NestJS-based headless commerce with channels, plugins, GraphQL APIs | Same gaps for services and bookings; GPLv3 obliges source release of a modified server we distribute, or a paid licence; GraphQL-first while our partners and apps lean REST | Vendure licence announcement (19 Jun 2024, observed); npm (observed) |
| **Own modules** on NestJS (blueprint module list) | Exactly our model: one booking and order engine, scope-aware settings, ledgers, maker-checker, Indian GST rules | We write and test cart, pricing and order code ourselves (estimated in Phases 2 and 3 already) | Inference from the blueprint phases; the 0.16 build shows the rules we need (DEC-13 to DEC-26) |

## Decision (proposed)

Build **own modules**, following the blueprint's module rules, and run the spike the blueprint asks for to test this
before Phase 2 starts: two developers, two weeks, the same thin slice in both approaches, "a product with an
area-scoped price and availability, added to a cart with items from two sellers, checked out into two seller
orders with a stock reservation and a ledger entry", built once on Medusa v2 and once on our modules.

Measure: lines of custom code, places where the engine had to be bypassed, test coverage reached, time spent, and
whether maker-checker and the ledger rules hold without patching the engine. Choose Medusa only if it needs clearly
less code **and** no bypass of our money, stock and permission guardrails.

**Decisive trade-off.** An engine saves the product half of the work but not the services half, which is where
GETITALL differs from a shop. Two models of the same order and payment would be the larger long-term cost.

## Consequences

- Phase 1 (platform core) does not depend on this decision; it is identical in both options.
- Cost to reverse: low until Phase 2 begins; high after Phase 3 (orders and payments in production).
- Patterns from Medusa (workflows with compensation steps, module links) are worth copying even if it is not used.

## Revisit when

The spike shows Medusa needs under half the custom code with no guardrail bypass, or Medusa or another engine ships
first-class bookings with capacity and area scopes.
