/**
 * Approvals module: maker-checker for every change that needs a second person.
 *
 * Why it exists: money movements, permission changes, partner activation and risky settings must never rest on one
 *   person (AGENTS.md guardrail; requirements "Rules the access design must enforce").
 * Purpose: record a request with its exact payload; let a different person who holds approvals:decide and the
 *   request's own permission in its scope approve or reject it; on approval, run the owning module's applier in the
 *   same transaction; let the maker cancel. Every step is audited.
 * Must never: let the maker decide their own request while another eligible person exists (a sole administrator may
 *   decide alone only when asked explicitly, with a reason, audited as `approvals.request.decided_alone`), apply a
 *   payload other than the one recorded, or apply twice.
 * Dependencies: core (db, access, errors), audit. Consumers: identity and settings services (register appliers and
 *   create requests), approvals.controller.
 */
import { Injectable } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import { allows, scopesFor } from '@getitall/permissions';
import type { PoolClient } from 'pg';
import type { Actor, RequestMeta } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService } from '../core/db.service';
import { badRequest, conflict, forbidden, notFound } from '../core/errors';
import { AuditService } from '../audit/audit.service';

export interface ApprovalRequest {
  id: string;
  kind: string;
  summary: string;
  payload: Record<string, unknown>;
  scopeNodeId: string | null;
  requiredPermission: string;
  makerId: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'failed';
  checkerId: string | null;
}

export type Applier = (client: PoolClient, request: ApprovalRequest, checker: Actor, meta: RequestMeta) => Promise<unknown>;

const COLUMNS = `r.id, r.kind, r.summary, r.payload, r.scope_node_id as "scopeNodeId", r.required_permission as "requiredPermission",
  r.maker_id as "makerId", m.name as "makerName", r.status, r.checker_id as "checkerId", c.name as "checkerName",
  r.decided_at as "decidedAt", r.reason, r.decided_alone as "decidedAlone", r.created_at as "createdAt"`;
const FROM = `approvals.requests r join identity.persons m on m.id = r.maker_id left join identity.persons c on c.id = r.checker_id`;

@Injectable()
export class ApprovalsService {
  private readonly appliers = new Map<string, Applier>();

  constructor(private readonly db: DbService, private readonly access: AccessService, private readonly audit: AuditService) {}

  register(kind: string, applier: Applier): void {
    if (this.appliers.has(kind)) throw new Error(`approval kind ${kind} registered twice`);
    this.appliers.set(kind, applier);
  }

  async create(client: PoolClient, maker: Actor, meta: RequestMeta, request: { kind: string; summary: string; payload: Record<string, unknown>; scopeNodeId: string | null; requiredPermission: string }) {
    if (!this.appliers.has(request.kind)) throw new Error(`no applier for ${request.kind}`);
    const id = uuidv7();
    await client.query(
      `insert into approvals.requests (id, kind, summary, payload, scope_node_id, required_permission, maker_id) values ($1, $2, $3, $4, $5, $6, $7)`,
      [id, request.kind, request.summary, request.payload, request.scopeNodeId, request.requiredPermission, maker.personId],
    );
    await this.audit.write(client, maker, meta, {
      action: 'approvals.request.created', subjectType: 'approvals.request', subjectId: id, scopeNodeId: request.scopeNodeId,
      detail: { kind: request.kind, summary: request.summary },
    });
    return { approvalRequired: true as const, approvalId: id, status: 'pending' as const, summary: request.summary };
  }

  async list(actor: Actor, filter: { status?: string; limit: number }) {
    const scopes = scopesFor(actor.assignments, 'approvals:read');
    if (!scopes.length) throw forbidden();
    const params: unknown[] = [filter.status ?? 'pending'];
    let scopeSql = '';
    if (!scopes.includes(null)) {
      params.push(scopes);
      scopeSql = `and r.scope_node_id in (select id from geography.nodes where path && $${params.length}::uuid[])`;
    }
    params.push(filter.limit);
    const { rows } = await this.db.pool.query(
      `select ${COLUMNS} from ${FROM} where r.status = $1 ${scopeSql} order by r.created_at desc limit $${params.length}`,
      params,
    );
    return { data: rows.map((row) => ({ ...row, canDecide: row.makerId !== actor.personId })) };
  }

  async get(actor: Actor, id: string) {
    const { rows } = await this.db.pool.query(`select ${COLUMNS} from ${FROM} where r.id = $1`, [id]);
    if (!rows.length) throw notFound('Approval request');
    const target = await this.access.target(rows[0].scopeNodeId);
    if (!allows(actor.assignments, 'approvals:read', target)) throw notFound('Approval request');
    const row = rows[0];
    // A maker who could decide and has nobody else to ask may decide alone (sole administrator).
    const canDecideAlone = row.status === 'pending' && row.makerId === actor.personId
      && allows(actor.assignments, 'approvals:decide', target) && allows(actor.assignments, row.requiredPermission, target)
      && !(await this.access.anotherHolder(actor.personId, ['approvals:decide', row.requiredPermission], target));
    return { ...row, canDecideAlone };
  }

  async decide(checker: Actor, meta: RequestMeta, id: string, decision: 'approve' | 'reject', reason?: string, alone = false) {
    return this.db.tx(async (client) => {
      const request = await this.lock(client, id);
      const target = await this.access.target(request.scopeNodeId, client);
      if (!allows(checker.assignments, 'approvals:decide', target) || !allows(checker.assignments, request.requiredPermission, target)) {
        if (request.makerId === checker.personId) throw forbidden('You made this request; a different person must decide it.', 'maker_cannot_check');
        throw forbidden();
      }
      const ownRequest = request.makerId === checker.personId;
      if (ownRequest) {
        if (!alone || await this.access.anotherHolder(checker.personId, ['approvals:decide', request.requiredPermission], target, client)) {
          throw forbidden('You made this request; a different person must decide it.', 'maker_cannot_check');
        }
        if (!reason || reason.trim().length < 3) throw badRequest('Say why you are deciding your own request alone.', [{ field: 'reason', message: 'is required' }]);
      }
      let result: unknown = null;
      if (decision === 'approve') {
        const applier = this.appliers.get(request.kind);
        if (!applier) throw conflict(`This release cannot apply ${request.kind} requests.`);
        result = await applier(client, request, checker, meta);
      }
      const status = decision === 'approve' ? 'approved' : 'rejected';
      await client.query(`update approvals.requests set status = $2, checker_id = $3, decided_at = now(), reason = $4, decided_alone = $5 where id = $1`, [id, status, checker.personId, reason ?? null, ownRequest]);
      await this.audit.write(client, checker, meta, {
        action: `approvals.request.${status}`, subjectType: 'approvals.request', subjectId: id, scopeNodeId: request.scopeNodeId,
        detail: { kind: request.kind, summary: request.summary, reason: reason ?? null, decidedAlone: ownRequest },
      });
      if (ownRequest) {
        await this.audit.write(client, checker, meta, {
          action: 'approvals.request.decided_alone', subjectType: 'approvals.request', subjectId: id, scopeNodeId: request.scopeNodeId,
          detail: { kind: request.kind, decision: status, reason, why: 'no other person holds the permissions to decide' },
        });
      }
      return { id, status, result, decidedAlone: ownRequest };
    });
  }

  async cancel(maker: Actor, meta: RequestMeta, id: string) {
    return this.db.tx(async (client) => {
      const request = await this.lock(client, id);
      if (request.makerId !== maker.personId) throw forbidden('Only the person who made a request can cancel it.');
      await client.query(`update approvals.requests set status = 'cancelled', decided_at = now() where id = $1`, [id]);
      await this.audit.write(client, maker, meta, {
        action: 'approvals.request.cancelled', subjectType: 'approvals.request', subjectId: id, scopeNodeId: request.scopeNodeId, detail: { kind: request.kind },
      });
      return { id, status: 'cancelled' };
    });
  }

  private async lock(client: PoolClient, id: string): Promise<ApprovalRequest> {
    const { rows } = await client.query(
      `select id, kind, summary, payload, scope_node_id as "scopeNodeId", required_permission as "requiredPermission", maker_id as "makerId", status, checker_id as "checkerId"
         from approvals.requests where id = $1 for update`,
      [id],
    );
    if (!rows.length) throw notFound('Approval request');
    if (rows[0].status !== 'pending') throw conflict(`This request is already ${rows[0].status}.`, 'already_decided');
    return rows[0];
  }
}
