/**
 * Identity module (administration): people, departments, roles, role permissions and scoped role assignments.
 *
 * Why it exists: login access is department role × geography scope × level (× organisation for partners), and every
 *   role and permission is data an admin changes without a developer (requirements, "Departments, roles and access").
 * Purpose: manage people (add, change, disable); departments and roles; send role-permission changes and role
 *   grants through maker-checker; revoke assignments at once. Nobody may request a role holding permissions they do
 *   not hold themselves in that scope. Every change is audited.
 * Must never: grant access without a second person, let a viewer role hold a write permission, or delete history
 *   (assignments are revoked, roles and departments retired).
 * Dependencies: core (db, access, errors), audit, approvals, @getitall/permissions. Consumers: identity.controller,
 *   admin command line, search.
 */
import { Injectable, OnModuleInit } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import { allows, LEVELS, PLATFORM, rolePermissionProblems, scopesFor, type Level } from '@getitall/permissions';
import type { PoolClient } from 'pg';
import type { Actor, AnyActor, RequestMeta } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService, type Db } from '../core/db.service';
import { badRequest, conflict, forbidden, notFound, stale } from '../core/errors';
import { maskPhone } from '../core/validate';
import { AuditService } from '../audit/audit.service';
import { ApprovalsService } from '../approvals/approvals.service';

const PERSON = `p.id, p.name, p.phone, p.email, p.status, p.version, p.created_at as "createdAt",
  (select c.login_id from identity.password_credentials c where c.person_id = p.id) as "loginId"`;

@Injectable()
export class IdentityService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit(): void {
    this.approvals.register('identity.assignment.grant', async (client, request, checker, meta) => {
      const p = request.payload as { personId: string; roleId: string; scopeNodeId: string | null; validTo: string | null };
      return this.insertAssignment(client, checker, meta, { ...p, makerId: request.makerId, approvalId: request.id });
    });
    this.approvals.register('identity.role.permissions', async (client, request, checker, meta) => {
      const p = request.payload as { roleId: string; permissions: string[] };
      const role = (await client.query(`select level from identity.roles where id = $1 for update`, [p.roleId])).rows[0];
      if (!role) throw notFound('Role');
      const problems = rolePermissionProblems(role.level, p.permissions);
      if (problems.length) throw badRequest(problems.join('; '));
      await client.query(`delete from identity.role_permissions where role_id = $1`, [p.roleId]);
      if (p.permissions.length) await client.query(`insert into identity.role_permissions (role_id, permission) select $1, unnest($2::text[])`, [p.roleId, p.permissions]);
      await client.query(`update identity.roles set version = version + 1, updated_at = now() where id = $1`, [p.roleId]);
      await this.audit.write(client, checker, meta, {
        action: 'identity.role.permissions_changed', subjectType: 'identity.role', subjectId: p.roleId, detail: { permissions: p.permissions, approvalId: request.id },
      });
      return { roleId: p.roleId, permissions: p.permissions };
    });
  }

  // ── people ────────────────────────────────────────────────────────────────────────────────────────────────────
  async listPeople(actor: Actor, filter: { q?: string; limit: number }) {
    const scopes = scopesFor(actor.assignments, 'identity:people:read');
    if (!scopes.length) throw forbidden();
    const params: unknown[] = [];
    const where: string[] = [];
    if (!scopes.includes(null)) {
      params.push(scopes);
      where.push(`p.id in (select a.person_id from identity.role_assignments a join geography.nodes n on n.id = a.scope_node_id
                            where a.status = 'active' and n.path && $${params.length}::uuid[])`);
    }
    if (filter.q) {
      params.push(`%${filter.q.replace(/[%_]/g, '')}%`);
      where.push(`(p.name ilike $${params.length} or p.phone like $${params.length} or p.email ilike $${params.length})`);
    }
    params.push(filter.limit);
    const { rows } = await this.db.pool.query(
      `select ${PERSON} from identity.persons p ${where.length ? 'where ' + where.join(' and ') : ''} order by p.name limit $${params.length}`,
      params,
    );
    const platformReader = scopes.includes(null);
    return { data: rows.map((r) => (platformReader ? r : { ...r, phone: maskPhone(r.phone), email: r.email ? '***' : null })) };
  }

  async getPerson(actor: Actor, id: string) {
    const person = (await this.db.pool.query(`select ${PERSON} from identity.persons p where p.id = $1`, [id])).rows[0];
    if (!person) throw notFound('Person');
    const assignments = await this.assignmentRows(this.db.pool, id);
    const visible = allows(actor.assignments, 'identity:people:read', PLATFORM) ||
      (await Promise.all(assignments.filter((a) => a.scopeNodeId).map(async (a) => allows(actor.assignments, 'identity:people:read', await this.access.target(a.scopeNodeId))))).some(Boolean) ||
      actor.personId === id;
    if (!visible) throw notFound('Person');
    const fullContact = allows(actor.assignments, 'identity:people:read', PLATFORM) || actor.personId === id;
    return { ...person, ...(fullContact ? {} : { phone: maskPhone(person.phone), email: person.email ? '***' : null }), assignments };
  }

  async createPerson(actor: AnyActor, meta: RequestMeta, input: { name: string; phone: string; email?: string }, db?: PoolClient) {
    if ('personId' in actor && !allows(actor.assignments, 'identity:people:manage', PLATFORM)) throw forbidden();
    const run = async (client: PoolClient) => {
      const id = uuidv7();
      const { rows } = await client.query(
        `insert into identity.persons (id, name, phone, email, created_by, updated_by) values ($1, $2, $3, $4, $5, $5) returning *`,
        [id, input.name, input.phone, input.email ?? null, 'personId' in actor ? actor.personId : null],
      ).catch((error) => { throw error.code === '23505' ? conflict('A person with this phone number already exists.') : error; });
      await this.audit.write(client, actor, meta, { action: 'identity.person.created', subjectType: 'identity.person', subjectId: id, detail: { name: input.name, phone: maskPhone(input.phone) } });
      return { id, name: rows[0].name, phone: rows[0].phone, email: rows[0].email, status: rows[0].status, version: rows[0].version };
    };
    return db ? run(db) : this.db.tx(run);
  }

  async updatePerson(actor: Actor, meta: RequestMeta, id: string, change: { version: number; name?: string; email?: string | null; status?: 'active' | 'disabled' }) {
    if (!allows(actor.assignments, 'identity:people:manage', PLATFORM)) throw forbidden();
    if (change.status === 'disabled' && id === actor.personId) throw badRequest('You cannot disable yourself.');
    return this.db.tx(async (client) => {
      const current = (await client.query(`select * from identity.persons where id = $1 for update`, [id])).rows[0];
      if (!current) throw notFound('Person');
      if (current.version !== change.version) throw stale();
      const next = { name: change.name ?? current.name, email: change.email === undefined ? current.email : change.email, status: change.status ?? current.status };
      await client.query(
        `update identity.persons set name = $2, email = $3, status = $4, version = version + 1, updated_at = now(), updated_by = $5 where id = $1`,
        [id, next.name, next.email, next.status, actor.personId],
      );
      if (next.status === 'disabled') await client.query(`update identity.sessions set revoked_at = now() where person_id = $1 and revoked_at is null`, [id]);
      await this.audit.write(client, actor, meta, {
        action: next.status !== current.status ? `identity.person.${next.status === 'disabled' ? 'disabled' : 'enabled'}` : 'identity.person.updated',
        subjectType: 'identity.person', subjectId: id, detail: { name: next.name, status: next.status },
      });
      return { id, ...next, version: current.version + 1 };
    });
  }

  // ── departments and roles ────────────────────────────────────────────────────────────────────────────────────
  async listDepartments(actor: Actor) {
    if (!allows(actor.assignments, 'identity:roles:read', PLATFORM)) throw forbidden();
    const { rows } = await this.db.pool.query(`select id, code, name, status, version from identity.departments order by name`);
    return { data: rows };
  }

  async createDepartment(actor: Actor, meta: RequestMeta, input: { code: string; name: string }) {
    if (!allows(actor.assignments, 'identity:roles:manage', PLATFORM)) throw forbidden();
    return this.db.tx(async (client) => {
      const id = uuidv7();
      await client.query(`insert into identity.departments (id, code, name) values ($1, $2, $3)`, [id, input.code, input.name])
        .catch((error) => { throw error.code === '23505' ? conflict(`Department code ${input.code} is taken.`) : error; });
      await this.audit.write(client, actor, meta, { action: 'identity.department.created', subjectType: 'identity.department', subjectId: id, detail: input });
      return { id, ...input, status: 'active', version: 1 };
    });
  }

  async updateDepartment(actor: Actor, meta: RequestMeta, id: string, change: { version: number; name?: string; status?: 'active' | 'retired' }) {
    if (!allows(actor.assignments, 'identity:roles:manage', PLATFORM)) throw forbidden();
    return this.db.tx(async (client) => {
      const current = (await client.query(`select * from identity.departments where id = $1 for update`, [id])).rows[0];
      if (!current) throw notFound('Department');
      if (current.version !== change.version) throw stale();
      const next = { name: change.name ?? current.name, status: change.status ?? current.status };
      await client.query(`update identity.departments set name = $2, status = $3, version = version + 1, updated_at = now() where id = $1`, [id, next.name, next.status]);
      await this.audit.write(client, actor, meta, { action: 'identity.department.updated', subjectType: 'identity.department', subjectId: id, detail: next });
      return { id, code: current.code, ...next, version: current.version + 1 };
    });
  }

  async listRoles(actor: Actor) {
    if (!allows(actor.assignments, 'identity:roles:read', PLATFORM)) throw forbidden();
    const { rows } = await this.db.pool.query(
      `select r.id, r.code, r.name, r.level, r.status, r.version, d.code as "departmentCode", d.name as "departmentName",
              coalesce(array_agg(rp.permission order by rp.permission) filter (where rp.permission is not null), '{}') as permissions
         from identity.roles r join identity.departments d on d.id = r.department_id left join identity.role_permissions rp on rp.role_id = r.id
        group by r.id, d.code, d.name order by d.name, r.level, r.name`,
    );
    return { data: rows };
  }

  /** Creates a role without permissions and requests its permissions through maker-checker. */
  async createRole(actor: Actor, meta: RequestMeta, input: { departmentCode: string; code: string; name: string; level: Level; permissions: string[] }) {
    if (!allows(actor.assignments, 'identity:roles:manage', PLATFORM)) throw forbidden();
    const problems = rolePermissionProblems(input.level, input.permissions);
    if (problems.length) throw badRequest(problems.join('; '));
    return this.db.tx(async (client) => {
      const department = (await client.query(`select id from identity.departments where code = $1 and status = 'active'`, [input.departmentCode])).rows[0];
      if (!department) throw badRequest(`No active department ${input.departmentCode}.`);
      const id = uuidv7();
      await client.query(`insert into identity.roles (id, department_id, code, name, level) values ($1, $2, $3, $4, $5)`, [id, department.id, input.code, input.name, input.level])
        .catch((error) => { throw error.code === '23505' ? conflict(`Role code ${input.code} is taken.`) : error; });
      await this.audit.write(client, actor, meta, { action: 'identity.role.created', subjectType: 'identity.role', subjectId: id, detail: { ...input } });
      const approval = input.permissions.length ? await this.requestPermissions(client, actor, meta, id, input.name, input.permissions) : null;
      return { id, code: input.code, name: input.name, level: input.level, permissions: [], pendingPermissions: approval };
    });
  }

  async changeRolePermissions(actor: Actor, meta: RequestMeta, roleId: string, permissions: string[]) {
    if (!allows(actor.assignments, 'identity:roles:manage', PLATFORM)) throw forbidden();
    return this.db.tx(async (client) => {
      const role = (await client.query(`select name, level from identity.roles where id = $1`, [roleId])).rows[0];
      if (!role) throw notFound('Role');
      const problems = rolePermissionProblems(role.level, permissions);
      if (problems.length) throw badRequest(problems.join('; '));
      return this.requestPermissions(client, actor, meta, roleId, role.name, permissions);
    });
  }

  private requestPermissions(client: PoolClient, actor: Actor, meta: RequestMeta, roleId: string, roleName: string, permissions: string[]) {
    return this.approvals.create(client, actor, meta, {
      kind: 'identity.role.permissions', summary: `Role ${roleName}: permissions ${permissions.join(', ') || '(none)'}`,
      payload: { roleId, permissions }, scopeNodeId: null, requiredPermission: 'identity:roles:manage',
    });
  }

  // ── role assignments ─────────────────────────────────────────────────────────────────────────────────────────
  /** Requests a role for a person in a scope; a second person approves. */
  async requestAssignment(actor: Actor, meta: RequestMeta, input: { personId: string; roleCode: string; scopeNodeId: string | null; validTo?: Date }) {
    return this.db.tx(async (client) => {
      await this.access.require(actor, 'identity:assignments:manage', input.scopeNodeId, client);
      const person = (await client.query(`select name, status from identity.persons where id = $1`, [input.personId])).rows[0];
      if (!person) throw notFound('Person');
      if (person.status !== 'active') throw badRequest('This person is disabled.');
      const role = (await client.query(
        `select r.id, r.name, coalesce(array_agg(rp.permission) filter (where rp.permission is not null), '{}') as permissions
           from identity.roles r left join identity.role_permissions rp on rp.role_id = r.id where r.code = $1 and r.status = 'active' group by r.id`,
        [input.roleCode],
      )).rows[0];
      if (!role) throw badRequest(`No active role ${input.roleCode}.`);
      const target = await this.access.target(input.scopeNodeId, client);
      const beyond = (role.permissions as string[]).filter((p) => !allows(actor.assignments, p, target));
      if (beyond.length) throw forbidden(`You cannot grant permissions you do not hold here: ${beyond.join(', ')}.`, 'grant_exceeds_own_access');
      const place = input.scopeNodeId ? (await client.query(`select name, level from geography.nodes where id = $1`, [input.scopeNodeId])).rows[0] : null;
      return this.approvals.create(client, actor, meta, {
        kind: 'identity.assignment.grant',
        summary: `${person.name} as ${role.name} in ${place ? `${place.name} (${place.level})` : 'the whole platform'}`,
        payload: { personId: input.personId, roleId: role.id, scopeNodeId: input.scopeNodeId, validTo: input.validTo?.toISOString() ?? null },
        scopeNodeId: input.scopeNodeId, requiredPermission: 'identity:assignments:manage',
      });
    });
  }

  async revokeAssignment(actor: Actor, meta: RequestMeta, id: string) {
    return this.db.tx(async (client) => {
      const row = (await client.query(`select person_id, scope_node_id, status from identity.role_assignments where id = $1 for update`, [id])).rows[0];
      if (!row) throw notFound('Role assignment');
      await this.access.require(actor, 'identity:assignments:manage', row.scope_node_id, client);
      if (row.status !== 'active') throw conflict('This assignment is already revoked.');
      await client.query(`update identity.role_assignments set status = 'revoked', revoked_at = now(), revoked_by = $2 where id = $1`, [id, actor.personId]);
      await this.audit.write(client, actor, meta, {
        action: 'identity.assignment.revoked', subjectType: 'identity.role_assignment', subjectId: id, scopeNodeId: row.scope_node_id, detail: { personId: row.person_id },
      });
      return { id, status: 'revoked' };
    });
  }

  /** Inserts an assignment (after approval, or by the break-glass command line). */
  async insertAssignment(client: PoolClient, actor: AnyActor, meta: RequestMeta, input: { personId: string; roleId: string; scopeNodeId: string | null; validTo?: string | null; makerId?: string | null; approvalId?: string | null; breakGlass?: boolean }) {
    const id = uuidv7();
    await client.query(
      `insert into identity.role_assignments (id, person_id, role_id, scope_node_id, valid_to, created_by, approved_by) values ($1, $2, $3, $4, $5, $6, $7)`,
      [id, input.personId, input.roleId, input.scopeNodeId, input.validTo ?? null, input.makerId ?? null, 'personId' in actor ? actor.personId : null],
    );
    await this.audit.write(client, actor, meta, {
      action: input.breakGlass ? 'identity.assignment.granted_break_glass' : 'identity.assignment.granted',
      subjectType: 'identity.role_assignment', subjectId: id, scopeNodeId: input.scopeNodeId,
      detail: { personId: input.personId, roleId: input.roleId, approvalId: input.approvalId ?? null },
    });
    return { id, personId: input.personId, roleId: input.roleId, scopeNodeId: input.scopeNodeId };
  }

  async assignmentRows(db: Db, personId: string) {
    const { rows } = await db.query(
      `select a.id, r.code as "roleCode", r.name as "roleName", r.level, d.name as "departmentName", a.scope_node_id as "scopeNodeId",
              n.name as "scopeName", n.level as "scopeLevel", a.valid_from as "validFrom", a.valid_to as "validTo", a.status
         from identity.role_assignments a join identity.roles r on r.id = a.role_id join identity.departments d on d.id = r.department_id
         left join geography.nodes n on n.id = a.scope_node_id
        where a.person_id = $1 order by a.status, a.valid_from desc`,
      [personId],
    );
    return rows;
  }

  isLevel(value: string): value is Level {
    return (LEVELS as readonly string[]).includes(value);
  }
}
