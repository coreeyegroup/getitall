/**
 * Settings module: the configuration engine (scopes, versions, schedules, maker-checker, feature switches).
 *
 * Why it exists: business rules must be changeable by admins from the console, per place, with history and a second
 *   person for risky changes, never by a developer (blueprint "How the admin can change anything, safely").
 * Purpose: resolve the effective value of every setting for a place (most specific scope wins, else the default);
 *   change or reset a value at a scope, now or from a future time; route risky changes through approvals; list
 *   history. Every change is audited.
 * Must never: accept a value its definition refuses, apply a risky change without a second person, or delete history.
 * Dependencies: core (db, access, errors), audit, approvals, registry. Consumers: settings.controller, identity
 *   (login limits), search, every future module.
 */
import { Injectable, OnModuleInit } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import { allows, scopesFor } from '@getitall/permissions';
import type { PoolClient } from 'pg';
import type { Actor, AnyActor, RequestMeta } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService, type Db } from '../core/db.service';
import { badRequest, forbidden, notFound } from '../core/errors';
import { AuditService } from '../audit/audit.service';
import { ApprovalsService, type ApprovalRequest } from '../approvals/approvals.service';
import { SETTINGS, settingDefinition, valueProblem, type ScopeLevel } from './registry';

export interface SettingChange {
  key: string;
  scopeNodeId: string | null;
  /** The new value, or undefined with reset=true to remove this scope's override. */
  value?: unknown;
  reset?: boolean;
  validFrom?: Date;
  note?: string;
}

@Injectable()
export class SettingsService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit(): void {
    this.approvals.register('settings.change', (client, request, checker, meta) => this.apply(client, checker, meta, request.payload as unknown as StoredChange, request));
  }

  /**
   * The latest row per scope at a time (a scope's current state), most specific scope first. A 'reset' row means
   * the scope has no override, so the next less specific scope decides.
   */
  private async timeline(db: Db, path: readonly string[], key: string | null) {
    const { rows } = await db.query(
      `select distinct on (key, scope_node_id) key, scope_node_id as "scopeNodeId", kind, value, valid_from as "validFrom",
              coalesce(array_position($1::uuid[], scope_node_id), 0) as depth
         from settings.values
        where status = 'active' and valid_from <= now() and (scope_node_id is null or scope_node_id = any($1::uuid[]))
          and ($2::text is null or key = $2)
        order by key, scope_node_id, valid_from desc, created_at desc`,
      [path, key],
    );
    return rows.filter((r) => r.kind === 'set').sort((x, y) => y.depth - x.depth);
  }

  /** Effective value of one setting at a place, for use by other modules. */
  async value<T = unknown>(key: string, nodeId: string | null = null, db: Db = this.db.pool): Promise<T> {
    const def = settingDefinition(key);
    if (!def) throw new Error(`unknown setting ${key}`);
    const path = nodeId ? (await this.access.target(nodeId, db)).path : [];
    const rows = await this.timeline(db, path, key);
    return (rows.length ? rows[0].value : def.default) as T;
  }

  async effective(actor: Actor, nodeId: string | null) {
    const target = await this.access.target(nodeId);
    if (!allows(actor.assignments, 'settings:read', target)) throw forbidden();
    const current = await this.timeline(this.db.pool, [...target.path], null);
    const { rows: upcoming } = await this.db.pool.query(
      `select key, scope_node_id as "scopeNodeId", kind, value, valid_from as "validFrom" from settings.values
        where status = 'active' and valid_from > now() and (scope_node_id is null or scope_node_id = any($1::uuid[]))
        order by valid_from`,
      [target.path],
    );
    return {
      nodeId,
      data: SETTINGS.map((def) => {
        const winner = current.find((r) => r.key === def.key);
        return {
          ...def,
          value: winner ? winner.value : def.default,
          source: winner ? (winner.scopeNodeId === null ? 'platform' : winner.scopeNodeId === nodeId ? 'this scope' : 'inherited') : 'default',
          sourceNodeId: winner?.scopeNodeId ?? null,
          scheduled: upcoming.filter((r) => r.key === def.key).map((r) => ({ kind: r.kind, value: r.kind === 'set' ? r.value : null, scopeNodeId: r.scopeNodeId, validFrom: r.validFrom })),
        };
      }),
    };
  }

  async history(actor: Actor, key: string, scopeNodeId: string | null) {
    if (!settingDefinition(key)) throw notFound('Setting');
    await this.access.require(actor, 'settings:read', scopeNodeId);
    const { rows } = await this.db.pool.query(
      `select v.id, v.kind, v.value, v.valid_from as "validFrom", v.note, v.created_at as "createdAt",
              c.name as "changedBy", a.name as "approvedBy", v.approval_id as "approvalId"
         from settings.values v left join identity.persons c on c.id = v.created_by left join identity.persons a on a.id = v.approved_by
        where v.key = $1 and v.scope_node_id is not distinct from $2 order by v.valid_from desc, v.created_at desc limit 200`,
      [key, scopeNodeId],
    );
    return { key, scopeNodeId, data: rows };
  }

  /** Changes a setting: applied now when safe, or sent for approval when the setting is risky. */
  async change(actor: Actor, meta: RequestMeta, change: SettingChange) {
    const def = settingDefinition(change.key);
    if (!def) throw notFound('Setting');
    if (!change.reset) {
      const problem = valueProblem(def, change.value);
      if (problem) throw badRequest(`value ${problem}.`, [{ field: 'value', message: problem }]);
    }
    return this.db.tx(async (client) => {
      const level = await this.scopeLevel(client, change.scopeNodeId);
      if (!def.scopes.includes(level)) throw badRequest(`${def.label} can be set at: ${def.scopes.join(', ')}; not at a ${level}.`);
      await this.access.require(actor, 'settings:change', change.scopeNodeId, client);
      const stored: StoredChange = {
        key: change.key, scopeNodeId: change.scopeNodeId, value: change.reset ? null : change.value, reset: !!change.reset,
        validFrom: (change.validFrom ?? new Date()).toISOString(), note: change.note ?? null,
      };
      if (def.risky) {
        const what = change.reset ? 'reset to inherited value' : JSON.stringify(change.value);
        return this.approvals.create(client, actor, meta, {
          kind: 'settings.change', summary: `${def.label}: ${what}${change.validFrom ? ` from ${stored.validFrom}` : ''}`,
          payload: stored as unknown as Record<string, unknown>, scopeNodeId: change.scopeNodeId, requiredPermission: 'settings:change',
        });
      }
      return this.apply(client, actor, meta, stored, null);
    });
  }

  /**
   * Break-glass change from the server command line (shell access is the trust anchor): applied at once, without a
   * second person, and audited as such. For when the only administrator must change a risky setting.
   */
  async changeFromServer(meta: RequestMeta, change: { key: string; scopeNodeId: string | null; value: unknown }) {
    const def = settingDefinition(change.key);
    if (!def) throw badRequest(`No setting ${change.key}.`);
    const problem = valueProblem(def, change.value);
    if (problem) throw badRequest(`value ${problem}.`, [{ field: 'value', message: problem }]);
    return this.db.tx(async (client) => {
      const level = await this.scopeLevel(client, change.scopeNodeId);
      if (!def.scopes.includes(level)) throw badRequest(`${def.label} can be set at: ${def.scopes.join(', ')}; not at a ${level}.`);
      return this.apply(client, { system: 'system:cli' }, meta, {
        key: change.key, scopeNodeId: change.scopeNodeId, value: change.value, reset: false, validFrom: new Date().toISOString(), note: 'break-glass: server command line',
      }, null);
    });
  }

  private async apply(client: PoolClient, actor: AnyActor, meta: RequestMeta, change: StoredChange, approval: ApprovalRequest | null) {
    // Rows are never edited: a change or reset is a new row on the scope's timeline, so later schedules stay intact.
    const validFrom = new Date(change.validFrom) < new Date() ? new Date() : new Date(change.validFrom);
    const id = uuidv7();
    await client.query(
      `insert into settings.values (id, key, scope_node_id, kind, value, valid_from, note, created_by, approved_by, approval_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, change.key, change.scopeNodeId, change.reset ? 'reset' : 'set', JSON.stringify(change.reset ? null : change.value), validFrom, change.note,
        approval ? approval.makerId : 'personId' in actor ? actor.personId : null, approval && 'personId' in actor ? actor.personId : null, approval?.id ?? null],
    );
    await this.audit.write(client, actor, meta, {
      action: change.reset ? 'settings.value.reset' : 'settings.value.changed', subjectType: 'settings.value', subjectId: change.key,
      scopeNodeId: change.scopeNodeId, detail: { value: change.value, validFrom: validFrom.toISOString(), approvalId: approval?.id ?? null, note: change.note },
    });
    return { applied: true as const, id, key: change.key, scopeNodeId: change.scopeNodeId, reset: change.reset, value: change.value, validFrom };
  }

  private async scopeLevel(db: Db, nodeId: string | null): Promise<ScopeLevel> {
    if (nodeId === null) return 'platform';
    const { rows } = await db.query<{ level: ScopeLevel }>('select level from geography.nodes where id = $1', [nodeId]);
    if (!rows.length) throw notFound('Geography node');
    return rows[0].level;
  }

  /** Setting keys and labels matching a search, for the console's global search. */
  search(actor: Actor, q: string) {
    if (!scopesFor(actor.assignments, 'settings:read').length) return [];
    const needle = q.toLowerCase();
    return SETTINGS.filter((s) => s.key.includes(needle) || s.label.toLowerCase().includes(needle)).slice(0, 10).map((s) => ({ key: s.key, label: s.label, group: s.group }));
  }
}

interface StoredChange {
  key: string;
  scopeNodeId: string | null;
  value: unknown;
  reset: boolean;
  validFrom: string;
  note: string | null;
}
