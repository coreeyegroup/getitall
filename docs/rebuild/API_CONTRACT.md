# GETITALL API contract (Phase 0)

One versioned HTTP API serves every front end (shop web and app, partner workspace, field app, console) and,
later, partners' own systems. The machine-readable contract is [`openapi.yaml`](openapi.yaml) (OpenAPI 3.1); it grows
with each module and the typed client in `packages/api-client` is generated from it (Phase 1).

## Conventions

| Topic | Rule |
|---|---|
| Base path | `/api/v1/...` for business endpoints; `/health` for operations (not versioned). A breaking change makes `/api/v2`; v1 keeps working for at least 6 months |
| Style | REST over JSON, resource nouns in plural (`/api/v1/areas/{id}/availability`), actions as sub-resources when they are state changes (`POST /api/v1/payouts/{id}/approve`) |
| IDs | UUID version 7 strings; human references (`ORD-…`) are fields, never path keys |
| Money | `{ "amount": 129900, "currency": "INR" }`, amount in paise as an integer; rates in basis points |
| Time | ISO 8601 in UTC with `Z`; the client shows local time (Asia/Kolkata by default, a setting) |
| Scope | Endpoints that act inside a geography take it from the record; list endpoints filter by `stateId`, `cityId`, `areaId`, `centreId`; the server always narrows results to the caller's role assignments |
| Pagination | Cursor based: `?limit=50&cursor=…` → `{ "data": [...], "nextCursor": "…" }`; limit at most 200 |
| Filtering and sorting | `?filter[status]=live&sort=-createdAt`; only declared fields |
| Idempotency | Every `POST` that creates money, stock or bookings requires `Idempotency-Key`; a repeat returns the first result |
| Concurrency | Updates send `If-Match: <version>`; a stale version gets `412` |
| Errors | RFC 9457 problem details: `{ "type", "title", "status", "detail", "code", "errors": [{ "field", "message" }], "requestId" }` |
| Authentication | `Authorization: Bearer <access token>` (short-lived) from the identity module or staff OpenID Connect (ADR 0004); refresh tokens only in secure HTTP-only cookies for web |
| Authorisation | Every endpoint declares its permission (`resource:action`); the guard checks role, scope and level; maker-checker endpoints refuse the maker as checker |
| Request ID | `X-Request-Id` accepted (8 to 64 word characters) or generated; returned on every response and written to logs and audit |
| Rate limits | Per caller and per IP at the gateway; `429` with `Retry-After` |
| Webhooks in | Each provider adapter verifies signatures, stores the raw event once by provider event ID, and processes it in the worker |
| Webhooks out (Option, Phase 8) | Signed, retried with back-off, event catalogue versioned like the API |
| Security headers | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` from the API; HTTPS and HSTS at Caddy |

## Endpoints that exist now (0.20.0)

All under `/api/v1` except `/health`. Every route needs `Authorization: Bearer <token>` except the three marked
*public*. The console (served at `/console`, same origin) instead logs in with `"session": "cookie"`: the API sets
an HttpOnly, SameSite=Strict cookie `getitall_session` (path `/api/v1`) and returns no token; requests that change
data with that cookie must send `X-GetItAll-Client: console` (else 403 `csrf`). A Bearer header always wins. Staff must also pass the authenticator step (`mfa_required` otherwise) except on routes marked *pre-MFA*.

| Method and path | Permission | What it does |
|---|---|---|
| `GET /health` | public | Release, environment, database check |
| `GET /auth/methods` | public | Login methods switched on: `{ userId, phoneCode, email }` |
| `POST /auth/password/login` | public | `loginId` + `password` (+ optional `session: "cookie"`) → same answer as `/auth/otp/verify`, plus `passwordChangeRequired` |
| `POST /auth/password/change` | after MFA (allowed while a change is required) | `currentPassword` + `newPassword`; ends your other sessions |
| `POST /auth/otp/request` | public | Send a 6-digit login code to `phone` (same answer for every number) |
| `POST /auth/otp/verify` | public | `phone` + `code` (+ optional `session: "cookie"`) → `token` (not with the cookie), `expiresAt`, `person`, `mfa { required, enrolled }` |
| `GET /auth/me` · `POST /auth/logout` | pre-MFA | Who I am, my role assignments and permissions · end this session |
| `POST /auth/mfa/enrol` · `POST /auth/mfa/verify` | pre-MFA | Authenticator secret and `otpauth://` URI · confirm a 6-digit authenticator code |
| `GET /geography/nodes` · `GET /geography/nodes/{id}` | `geography:read` | Tree in scope (filters `parentId`, `level`, `status`, `q`) |
| `POST /geography/nodes` · `PATCH /geography/nodes/{id}` | `geography:manage` at the parent / node | Create a state, city, area or centre; change name, status, pincodes, polygon (send `version`) |
| `PUT /geography/centres/{centreId}/areas/{areaId}` | `geography:manage` | A centre serves an area, with distance and time limits |
| `GET /geography/centres/{centreId}/areas` | `geography:read` at the centre | Areas a centre serves, with limits |
| `GET /geography/resolve?pincode=` or `?lat=&lng=` | any login | The one area for a location |
| `GET /identity/people` · `GET /identity/people/{id}` | `identity:people:read` | People in scope (phones masked for scoped readers) |
| `POST /identity/people` · `PATCH /identity/people/{id}` | `identity:people:manage` | Add, rename, disable (ends their sessions) |
| `PUT /identity/people/{id}/login` | `identity:people:manage` | Set someone's user ID and first password (they must replace it; their sessions end). For someone who holds a role and already has a login or authenticator, returns an approval request instead |
| `POST /identity/people/{id}/mfa-reset` | `identity:people:manage` | Remove a lost authenticator (an approval request when the person holds a role) |
| `GET /identity/permissions` | any login | The permission catalogue (key, description, read-only, scoped) |
| `GET/POST /identity/departments` · `PATCH /identity/departments/{id}` | `identity:roles:read` / `manage` | Departments |
| `GET/POST /identity/roles` · `PUT /identity/roles/{id}/permissions` | `identity:roles:read` / `manage` | Roles; permission changes go to approval |
| `POST /identity/assignments` | `identity:assignments:manage` in scope | Request a role for a person in a scope (approval; never beyond your own access) |
| `POST /identity/assignments/{id}/revoke` | `identity:assignments:manage` in scope | Remove access at once |
| `GET /approvals` · `GET /approvals/{id}` | `approvals:read` | Pending (or decided) requests in scope |
| `POST /approvals/{id}/approve` · `/reject` · `/cancel` | `approvals:decide` + the request's permission; cancel: maker | Maker-checker; the maker can never decide |
| `GET /settings/effective?nodeId=` | `settings:read` | Every setting at a place: value, where it comes from, scheduled changes |
| `GET /settings/history/{key}?scopeNodeId=` | `settings:read` | Changes at one scope |
| `POST /settings/changes` | `settings:change` in scope | `key`, `scopeNodeId`, `value` or `reset`, optional `validFrom`, `note`; risky settings go to approval |
| `GET /audit` | `audit:read` | Audit entries in scope (filters `subjectType`, `subjectId`, `actorId`, `action`, `before`) |
| `GET /search?q=` | any of the above | Places, people, roles and settings the caller may read |
