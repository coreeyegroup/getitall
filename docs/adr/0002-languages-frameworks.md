# 0002 · TypeScript, Node.js 24 LTS, NestJS, Next.js, React Native

Proposed · 7 Dec 2026 · Architect (Claude), owner signs · Blueprint decision D-7
Phase 0 skeleton (`apps/api`, `apps/worker`, `packages/*`) is built on this choice.

## Context

One team, several AI coding agents, five front ends (shop web, customer app, partner workspace, field app,
console) and one modular back end. Hiring in India, speed of change and one language across back end and front
ends matter more than raw throughput (target: 1,000 orders and bookings a day at launch, 100,000 without redesign).

## Options

| Option | Strengths | Weaknesses |
|---|---|---|
| **TypeScript everywhere** (Node.js 24 LTS, NestJS 12, Next.js, React Native with Expo) | One language and shared types from database to screens; NestJS gives modules, dependency injection and guards that match the blueprint's module rules; largest hiring pool; the 0.16 build and its Expo app are already JavaScript | Node.js single-threaded CPU work needs the worker; framework upgrades (NestJS majors yearly) |
| Java or Kotlin with Spring Boot | Mature for finance-heavy systems; strong typing and tooling | Two languages (front ends stay TypeScript); slower iteration; larger runtime footprint on a small server |
| Go | Fast, simple deploys | Less commerce ecosystem; two languages; more hand-written plumbing |
| Python with Django | Fast admin screens | Two languages; async and typing weaker for a large modular back end |

## Decision (proposed)

TypeScript everywhere, on the current Node.js LTS line pinned in `.nvmrc` (24.22.3, the same runtime the 0.16 deploy
already installs with a checksum), NestJS 12 for `api` and `worker`, PostgreSQL access through `pg` (a query builder
or ORM is chosen in Phase 1 with the data model; Kysely or Drizzle preferred over heavy ORMs so SQL stays visible),
Next.js for web front ends and React Native with Expo for mobile from Phase 6. TypeScript 7 compiles the code;
tests use the Node.js built-in test runner, so no extra test framework is needed yet.

**Decisive trade-off.** One language across every app is worth more to this team than the extra raw speed of Go
or the maturity of Spring.

## Consequences

- Shared packages (`packages/env`, `packages/db`, later `permissions`, `config-schema`, `api-client`) are used by
  every app.
- Cost to reverse: low now (Phase 0 code is a few hundred lines); grows with every module.

## Revisit when

A module needs sustained CPU-heavy work (route optimisation, recommendations): build that module as a separate
service in the best-suited language, behind the same API contract.
