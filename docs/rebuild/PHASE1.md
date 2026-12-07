# Build Phase 1: platform core · status

Blueprint Phase 1 (6 weeks): identity (OTP, staff SSO, two-factor), departments, roles, levels and permission
matrix, geography tree with area polygons, settings engine (scopes, versions, schedule, maker-checker), feature
switches, audit log, notification adapters, console shell with global search. Exit gate: *an admin creates a state,
city, areas, departments and users and changes settings with approval, all without a developer; permission tests
pass.* Release 0.19.0 delivered the back end of the whole phase; release 0.20.0 adds the console, so the exit gate now
passes by clicking (`scripts/browser.mjs`). Phase 1 is complete in code; what remains is listed at the end.

## Deliverables

| Deliverable | State in 0.20.0 | Where |
|---|---|---|
| Login: user ID and password (main method, 0.21.0) | Done: scrypt hashes, lock after wrong passwords (settings), same answer for unknown user IDs, administrator-set first passwords must be replaced, change password, server command `admin set-login`; login methods are settings with user ID as the failsafe (DEC-32) | `identity/auth.service.ts`, `identity/password.ts`, migration 003 |
| Login: email | Not started: planned as a further method behind its own setting | — |
| Login: phone one-time codes (off by default since 0.21.0) | Done: 6-digit codes, lifetime, wrong-guess lock and request limits from settings; same answer for every number; customer self sign-up switch | `apps/api/src/identity/auth.service.ts` |
| Sessions | Done: opaque tokens (only SHA-256 stored), staff and customer lifetimes, logout, ended when a person is disabled | same |
| Staff two-factor | Done: authenticator apps (RFC 6238), secrets encrypted with AES-256-GCM, codes single-use, lock after repeated wrong codes (all sessions end), admin reset | `identity/totp.ts` |
| Staff single sign-on (OpenID Connect, Keycloak) | Not started: kept as the ADR 0004 option for when Core Eye has a company identity provider (DEC-29) | — |
| Departments, roles, levels, permissions | Done: 22 departments and 5 starter roles as data; viewer roles read-only; permission changes need a second person | `identity/identity.service.ts`, `packages/permissions` |
| Scoped access (role × place × level × organisation) | Done: one pure check used by every service; lists filtered to scope; partners limited to their organisation | `packages/permissions`, `core/access.service.ts` |
| Role grants with maker-checker | Done: requests need a different approver who holds the permission in scope; nobody grants beyond their own access; revoke is immediate | `approvals/approvals.service.ts` |
| Geography tree | Done: country > state > city > area > centre, statuses (planned to closed), GST state code, area pincodes (one open area each) and GeoJSON polygons, centre types, centres serving areas, optimistic locking | `geography/` |
| Address to area | Done: pincode first, then polygon (smallest wins); PostGIS index when areas grow | `geography/geography.service.ts` |
| Settings engine | Done: 22 settings in 8 groups including D-1, D-3, D-4, D-5 defaults; platform, state, city, area, centre scopes; inheritance; scheduled changes; reset; history; risky ones through approval | `settings/` |
| Feature switches | Done as boolean settings (`feature.*`) with the same scopes and approvals | `settings/registry.ts` |
| Audit log | Done: every change in the same transaction; append-only by database trigger; scoped reading; no full phone numbers | `audit/`, migration 002 |
| Notification adapters | Done: one messaging contract; `log` adapter (no delivery, nothing secret logged; `admin login-code` meanwhile); signed `webhook` adapter for any SMS or WhatsApp provider; every attempt recorded masked | `messaging/` |
| Global search | Done (API): places, people, roles, settings, limited to what the caller may read; behind a feature switch | `search/` |
| Server administration | Done: `bash ./getitall platform admin bootstrap-owner | grant | staff | reset-mfa | login-code`, audited as break-glass | `apps/api/src/admin.ts` |
| Console shell (screens) | Done (0.20.0): Next.js console served by the API at `/console`: login with phone code and authenticator (QR set-up), home, places (tree, add, edit, pincodes, polygons, centre service areas, area check), people and access (add, edit, disable, reset authenticator, request and revoke roles), departments and roles (permission changes through approval), settings centre (scope picker, inheritance source, schedule, reset, history), approvals inbox (maker cannot decide), audit log (filters, paging), global search. Session in an HttpOnly SameSite=Strict cookie; strict Content-Security-Policy | `apps/console`, `apps/api/src/main.ts`, `core/session-cookie.ts` |

## Exit-gate check

| Gate item | State |
|---|---|
| Admin creates state, city, areas, departments, users | Passes through the API (`platform.spec.ts`) and in the console by clicking (`scripts/browser.mjs`, CI) |
| Changes settings with approval | Passes in both: a risky setting and a role grant are approved by a second admin in the console |
| Without a developer | Passes: the server owner bootstraps once from the command line; everything else is done in the console |
| Permission tests pass | 6 matrix tests in `packages/permissions`; scope, masking, maker-checker and MFA checks in the end-to-end test |

## Not yet done in Phase 1

- SMS or WhatsApp delivery of login codes: the signed webhook adapter is ready; the owner chooses a provider
  (until then `bash ./getitall platform admin login-code PHONE`).
- Staff single sign-on (OpenID Connect): an option for when Core Eye has a company identity provider (DEC-29).
- Approval limits by level for money (built with money in Phase 5; levels are stored now).
- Database role per module schema (one database role today; separate roles before pilot).
- Rate limits at Caddy for all routes (login codes are limited in the application today).
