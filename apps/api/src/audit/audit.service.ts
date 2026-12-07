/**
 * Audit module: the append-only record of every change, and who may read it.
 *
 * Why it exists: every department, auditors and the law need to know who changed what, when, where and from which
 *   request; the record must be written with the change itself and never edited.
 * Purpose: write(): one row in audit.entries on the caller's transaction client; list(): filtered, scoped reading.
 * Must never: write outside the caller's transaction, update or delete rows (a database trigger also refuses), or
 *   store secrets, one-time codes or full phone numbers in `detail`.
 * Dependencies: core/db, core/access, @getitall/db (uuidv7). Consumers: every module's service; audit.controller.
 */
import { Injectable } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import { scopesFor } from '@getitall/permissions';
import type { PoolClient } from 'pg';
import { isSystem, type Actor, type AnyActor, type RequestMeta } from '../core/actor';
import { DbService } from '../core/db.service';
import { forbidden } from '../core/errors';

export interface AuditEvent {
  readonly action: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly scopeNodeId?: string | null;
  readonly detail?: Record<string, unknown>;
}

@Injectable()
export class AuditService {
  constructor(private readonly db: DbService) {}

  async write(client: PoolClient, actor: AnyActor, meta: RequestMeta, event: AuditEvent): Promise<void> {
    await client.query(
      `insert into audit.entries (id, actor_id, actor_label, action, subject_type, subject_id, scope_node_id, request_id, ip, detail)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        uuidv7(), isSystem(actor) ? null : actor.personId, isSystem(actor) ? actor.system : actor.name, event.action,
        event.subjectType, event.subjectId, event.scopeNodeId ?? null, meta.requestId ?? null, meta.ip ?? null, event.detail ?? {},
      ],
    );
  }

  async list(actor: Actor, filter: { subjectType?: string; subjectId?: string; actorId?: string; action?: string; before?: Date; limit: number }) {
    const scopes = scopesFor(actor.assignments, 'audit:read');
    if (!scopes.length) throw forbidden();
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => { params.push(value); where.push(sql.replace('?', `$${params.length}`)); };
    if (!scopes.includes(null)) add('e.scope_node_id in (select id from geography.nodes where path && ?::uuid[])', scopes);
    if (filter.subjectType) add('e.subject_type = ?', filter.subjectType);
    if (filter.subjectId) add('e.subject_id = ?', filter.subjectId);
    if (filter.actorId) add('e.actor_id = ?', filter.actorId);
    if (filter.action) add('e.action like ?', `${filter.action.replace(/[%_]/g, '')}%`);
    if (filter.before) add('e.at < ?', filter.before);
    params.push(filter.limit);
    const { rows } = await this.db.pool.query(
      `select e.id, e.at, e.actor_id as "actorId", e.actor_label as "actorLabel", e.action, e.subject_type as "subjectType",
              e.subject_id as "subjectId", e.scope_node_id as "scopeNodeId", e.request_id as "requestId", e.detail
         from audit.entries e ${where.length ? 'where ' + where.join(' and ') : ''}
        order by e.at desc, e.id desc limit $${params.length}`,
      params,
    );
    return { data: rows, nextBefore: rows.length === filter.limit ? rows[rows.length - 1].at : null };
  }
}
