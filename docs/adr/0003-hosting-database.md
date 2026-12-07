# 0003 · Ubuntu server with systemd, PostgreSQL, portable to managed services

Proposed · 7 Dec 2026 · Architect (Claude), owner signs · Blueprint decision D-8

## Context

The owner already runs Ubuntu servers (core-node) and the COREI-OS-MINI way of deploying: git main, one update
command, automatic rollback (DEC-27). Data must stay in India (DPDP), with recovery targets of RPO under 15 minutes
and RTO under 4 hours for the first city.

## Options

| Option | Strengths | Weaknesses |
|---|---|---|
| **Own Ubuntu LTS server(s), systemd services, local PostgreSQL** | Matches the owner's current operation; lowest cost; no vendor lock-in; simple to reason about | Backups, failover and patching are our job; one server is one failure point |
| Managed PostgreSQL in an Indian cloud region (AWS Mumbai or Hyderabad, Azure Pune, Google Mumbai or Delhi) with app servers | Point-in-time recovery and replicas handled by the provider; easier RPO 5 minutes later | Monthly cost; provider-specific operations |
| Containers (Docker Compose, later Kubernetes) | Same image in every environment | Extra layer to run and secure; not needed at one-city scale (blueprint) |

## Decision (proposed)

Start on **Ubuntu LTS servers with systemd** (supported by the deploy: 22.04, 24.04, 26.04) and **PostgreSQL 18 with
PostGIS** (area polygons), installed locally for development and staging. For production, choose between local
PostgreSQL with streaming backups (pgBackRest or WAL archiving to S3-compatible storage in India) and a managed
PostgreSQL in an Indian region before the first real customer (Phase 7). The application only sees `DATABASE_URL`,
so the switch is a settings change plus a data copy.

Three environments: **development** (each developer's machine), **staging** (a separate small server or a second
instance on the existing server with its own port, database and domain) and **production**. The same
`./getitall platform update` command deploys staging and production.

## Consequences

- The Phase 0 deploy runs the API and worker as hardened systemd services with dynamic users, next to the 0.16 build.
- Docker Compose stays an option (DEC-27) and needs its own ADR before use.
- Cost to reverse: low; nothing in the code depends on the host.

## Revisit when

Load passes what one application server and one database server can carry, the team needs zero-downtime
multi-server deploys, or the owner prefers a managed platform for operations.
