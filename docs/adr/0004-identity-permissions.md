# 0004 · Identity provider behind an adapter; permissions as data in our own module

Proposed · 7 Dec 2026 · Architect (Claude), owner signs · Blueprint decision D-9

## Context

Two different problems hide in "login":

1. **Authentication** (who are you): customer phone OTP, partner logins, staff single sign-on with two-factor
   authentication, sessions and devices.
2. **Authorisation** (what may you do here): department role × geography scope (state, city, area, centre) ×
   level (L1 to L4, viewer) × organisation for partners, with approval limits and maker-checker (requirements,
   "Departments, roles and access"). Every role and permission is data an admin changes without a developer.

No off-the-shelf identity product models geography scopes, levels and approval limits; those are business rules.

## Options for authentication

| Option | Strengths | Weaknesses | Evidence |
|---|---|---|---|
| **Keycloak** (Apache 2.0, CNCF) | Mature OpenID Connect and SAML, staff SSO, two-factor, self-hosted | Java service to run and patch; customer phone OTP needs an extension or our own flow | Project licence (observed) |
| **ZITADEL** (AGPL 3.0 from v3, March 2025; APIs and SDKs Apache 2.0) | Modern multi-tenant design, passkeys, good APIs | AGPL obligations if modified; another service to run | ZITADEL licence post (observed) |
| Managed (Auth0, AWS Cognito, Firebase Auth) | Nothing to run | Cost per active user; data residency checks; lock-in | Vendor pages (claims) |
| **Own identity module** for customers and partners (phone OTP, sessions) + an external provider for staff SSO | OTP flow fits Indian SMS and WhatsApp providers through our adapters; no extra service at launch | Security-critical code we own: needs tests, rate limits and a penetration test (Phase 7) | Inference |

## Decision (proposed)

- **Authorisation is ours**: the `identity` module and `packages/permissions` hold departments, roles, permissions,
  scopes, levels, limits and role assignments as data, checked on every API call and screen, with every change
  under maker-checker and in the audit log. This is the core of GETITALL and stays in our code.
- **Authentication sits behind an adapter** (`adapters/identity`), so the provider can change:
  customers and partner staff log in with phone OTP from our identity module (SMS and WhatsApp through the
  messaging adapters); Core Eye staff use OpenID Connect single sign-on with two-factor authentication, from
  **Keycloak** self-hosted by default (permissive licence, mature), with ZITADEL or a managed provider as drop-in
  options.

**Decisive trade-off.** Buying login is sensible; buying permissions is not, because no product holds our scope
and approval model.

## Consequences

- Phase 1 builds the permission matrix, OTP login and the OIDC staff login; Keycloak is installed on the server in
  Phase 1 (documented in SERVER_SETUP.md then).
- Cost to reverse: low for the provider (adapter), high for the permission model (it is the product).

## Update, 7 Dec 2026 (DEC-29)

Phase 1 shipped phone codes plus authenticator-app second factor for staff inside the identity module; OpenID
Connect single sign-on (Keycloak by default) is deferred until Core Eye has a company identity provider, and plugs
into the same sessions.

## Revisit when

Staff count or compliance needs (SAML with corporate customers, audit certifications) make a managed identity
platform cheaper than running Keycloak.
