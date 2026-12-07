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

## Endpoints that exist now

`GET /health`: `200` with `{ project, version, revision, environment, status, checks: { database } }`; `503` when a
required database is down. Used by the deploy to accept or roll back a release. See `openapi.yaml`.
