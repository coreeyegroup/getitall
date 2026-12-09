/**
 * Access checks for services: loads a person's role assignments and applies @getitall/permissions.
 *
 * Why it exists: every screen and API checks permission by department role, geography scope and level, with no bypass
 *   (AGENTS.md); services call this before every read or write of scoped data.
 * Purpose: load active, currently valid assignments with their role permissions; resolve a geography node to its
 *   path; throw 403 when the caller is not allowed.
 * Must never: allow when assignments cannot be loaded, or cache assignments beyond one request.
 * Dependencies: core/db, @getitall/permissions. Consumers: auth guard, every service.
 */
import { Injectable } from '@nestjs/common';
import { allows, PLATFORM, scopesFor, type Assignment, type Level, type Target } from '@getitall/permissions';
import type { Actor } from './actor';
import { DbService, type Db } from './db.service';
import { forbidden, notFound } from './errors';

@Injectable()
export class AccessService {
  constructor(private readonly db: DbService) {}

  async assignmentsOf(personId: string, db: Db = this.db.pool): Promise<Assignment[]> {
    const { rows } = await db.query<{ code: string; level: Level; scope_node_id: string | null; organisation_id: string | null; permissions: string[] }>(
      `select r.code, r.level, a.scope_node_id, a.organisation_id,
              coalesce(array_agg(rp.permission) filter (where rp.permission is not null), '{}') as permissions
         from identity.role_assignments a
         join identity.roles r on r.id = a.role_id and r.status = 'active'
         left join identity.role_permissions rp on rp.role_id = r.id
        where a.person_id = $1 and a.status = 'active' and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())
        group by a.id, r.code, r.level`,
      [personId],
    );
    return rows.map((row) => ({
      roleCode: row.code, level: row.level, permissions: new Set(row.permissions), scopeNodeId: row.scope_node_id, organisationId: row.organisation_id,
    }));
  }

  /** The target for a geography node (its ancestors and itself); null means platform-wide. */
  async target(nodeId: string | null, db: Db = this.db.pool): Promise<Target> {
    if (nodeId === null) return PLATFORM;
    const { rows } = await db.query<{ path: string[] }>('select path from geography.nodes where id = $1', [nodeId]);
    if (!rows.length) throw notFound('Geography node');
    return { path: rows[0].path };
  }

  async require(actor: Actor, permission: string, nodeId: string | null, db: Db = this.db.pool): Promise<void> {
    if (!allows(actor.assignments, permission, await this.target(nodeId, db))) throw forbidden();
  }

  can(actor: Actor, permission: string, target: Target): boolean {
    return allows(actor.assignments, permission, target);
  }

  /**
   * Whether any active person other than `personId` holds every one of `permissions` over the target. Used by the
   * second-person rule: when nobody else could decide (a sole administrator), the maker may decide alone, with a
   * reason, and that decision is audited as such; once a second eligible person exists, this returns true again.
   */
  async anotherHolder(personId: string, permissions: string[], target: Target, db: Db = this.db.pool): Promise<boolean> {
    const { rows } = await db.query<{ id: string }>(
      `select distinct a.person_id as id from identity.role_assignments a join identity.persons p on p.id = a.person_id and p.status = 'active'
        where a.person_id <> $1 and a.status = 'active' and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())`,
      [personId],
    );
    for (const row of rows) {
      const assignments = await this.assignmentsOf(row.id, db);
      if (permissions.every((permission) => allows(assignments, permission, target))) return true;
    }
    return false;
  }

  /** Holds the permission somewhere (any place), for platform-wide reference data such as the catalogue and price lists. */
  holdsAnywhere(actor: Actor, permission: string): boolean {
    return scopesFor(actor.assignments, permission).length > 0;
  }
}
