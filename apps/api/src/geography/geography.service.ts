/**
 * Geography module: the country > state > city > area > centre tree, area pincodes and polygons, statuses.
 *
 * Why it exists: what a customer can buy or book, prices, delivery promises and staff access are all decided by
 *   place, and launching a new state, city or area must be data, never code (requirements, geography rules 1–9).
 * Purpose: create, change, list and read nodes within the caller's scope; resolve a pincode or a point to exactly one
 *   area; link centres to the areas they serve. Every change is audited in the same transaction.
 * Must never: hard-code a place, let a node move under a different parent (it would silently change who may see it),
 *   or let a caller act outside their scope.
 * Dependencies: core (db, access, errors), audit. Consumers: geography.controller, settings, identity, search.
 */
import { Injectable } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import { scopesFor } from '@getitall/permissions';
import type { Actor, RequestMeta } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService } from '../core/db.service';
import { badRequest, conflict, notFound, stale } from '../core/errors';
import { AuditService } from '../audit/audit.service';
import { geometryArea, pointInGeometry, validGeometry, type Geometry } from './polygon';

export const LEVELS = ['country', 'state', 'city', 'area', 'centre'] as const;
export type NodeLevel = (typeof LEVELS)[number];
export const STATUSES = ['planned', 'pre_launch', 'pilot', 'live', 'paused', 'closed'] as const;
export const CENTRE_TYPES = ['warehouse', 'dark_store', 'partner_shop', 'service_hub', 'salon', 'training_centre', 'other'] as const;

export interface NodeInput {
  level: NodeLevel;
  parentId: string;
  code: string;
  name: string;
  status?: (typeof STATUSES)[number];
  gstStateCode?: string;
  pincodes?: string[];
  polygon?: Geometry;
  centreType?: (typeof CENTRE_TYPES)[number];
  timezone?: string;
}

export interface NodeChange {
  version: number;
  name?: string;
  status?: (typeof STATUSES)[number];
  gstStateCode?: string | null;
  pincodes?: string[];
  polygon?: Geometry | null;
  centreType?: (typeof CENTRE_TYPES)[number];
  timezone?: string | null;
}

const COLUMNS = `id, level, parent_id as "parentId", path, code, name, status, gst_state_code as "gstStateCode", pincodes,
  polygon, centre_type as "centreType", timezone, version, created_at as "createdAt", updated_at as "updatedAt"`;

@Injectable()
export class GeographyService {
  constructor(private readonly db: DbService, private readonly access: AccessService, private readonly audit: AuditService) {}

  async get(actor: Actor, id: string) {
    const { rows } = await this.db.pool.query(`select ${COLUMNS} from geography.nodes where id = $1`, [id]);
    if (!rows.length || !this.access.can(actor, 'geography:read', { path: rows[0].path })) throw notFound('Geography node');
    return rows[0];
  }

  async list(actor: Actor, filter: { parentId?: string; level?: NodeLevel; status?: string; q?: string; limit: number }) {
    const scopes = scopesFor(actor.assignments, 'geography:read');
    if (!scopes.length) return { data: [] };
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => { params.push(value); where.push(sql.replaceAll('?', `$${params.length}`)); };
    // In scope: the node lies inside an assigned subtree, or is an ancestor of one (so the tree can be navigated).
    if (!scopes.includes(null)) add('(path && ?::uuid[] or id in (select unnest(path) from geography.nodes where id = any(?::uuid[])))', scopes);
    if (filter.parentId) add('parent_id = ?', filter.parentId);
    if (filter.level) add('level = ?', filter.level);
    if (filter.status) add('status = ?', filter.status);
    if (filter.q) add('(name ilike ? or code ilike ?)', `%${filter.q.replace(/[%_]/g, '')}%`);
    params.push(filter.limit);
    const { rows } = await this.db.pool.query(
      `select ${COLUMNS} from geography.nodes ${where.length ? 'where ' + where.join(' and ') : ''}
        order by array_length(path, 1), name limit $${params.length}`,
      params,
    );
    return { data: rows };
  }

  async create(actor: Actor, meta: RequestMeta, input: NodeInput) {
    return this.db.tx(async (client) => {
      const parent = (await client.query(`select id, level, path from geography.nodes where id = $1 for update`, [input.parentId])).rows[0];
      if (!parent) throw notFound('Parent node');
      await this.access.require(actor, 'geography:manage', parent.id, client);
      const expected = LEVELS[LEVELS.indexOf(parent.level) + 1];
      if (input.level !== expected) throw badRequest(`A ${parent.level} can only hold a ${expected ?? 'nothing'}.`);
      this.checkFields(input.level, input);
      const id = uuidv7();
      const { rows } = await client.query(
        `insert into geography.nodes (id, level, parent_id, path, code, name, status, gst_state_code, pincodes, polygon, centre_type, timezone, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13) returning ${COLUMNS}`,
        [id, input.level, parent.id, [...parent.path, id], input.code, input.name, input.status ?? 'planned', input.gstStateCode ?? null,
          input.pincodes ?? [], input.polygon ?? null, input.centreType ?? null, input.timezone ?? null, actor.personId],
      ).catch((error) => { throw error.code === '23505' ? conflict(`Code ${input.code} is already used under this parent.`) : error; });
      await this.checkPincodesUnique(client, id, input.pincodes ?? []);
      await this.audit.write(client, actor, meta, {
        action: 'geography.node.created', subjectType: 'geography.node', subjectId: id, scopeNodeId: id,
        detail: { level: input.level, code: input.code, name: input.name, status: input.status ?? 'planned' },
      });
      return rows[0];
    });
  }

  async update(actor: Actor, meta: RequestMeta, id: string, change: NodeChange) {
    return this.db.tx(async (client) => {
      const current = (await client.query(`select ${COLUMNS} from geography.nodes where id = $1 for update`, [id])).rows[0];
      if (!current) throw notFound('Geography node');
      await this.access.require(actor, 'geography:manage', id, client);
      if (current.version !== change.version) throw stale();
      const next = { ...current, ...Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined)) };
      this.checkFields(current.level, next);
      const { rows } = await client.query(
        `update geography.nodes set name = $2, status = $3, gst_state_code = $4, pincodes = $5, polygon = $6, centre_type = $7,
                timezone = $8, version = version + 1, updated_at = now(), updated_by = $9 where id = $1 returning ${COLUMNS}`,
        [id, next.name, next.status, next.gstStateCode ?? null, next.pincodes ?? [], next.polygon ?? null, next.centreType ?? null, next.timezone ?? null, actor.personId],
      );
      if (change.pincodes) await this.checkPincodesUnique(client, id, change.pincodes);
      const changed = Object.keys(change).filter((k) => k !== 'version' && JSON.stringify(current[k]) !== JSON.stringify(next[k]));
      await this.audit.write(client, actor, meta, {
        action: change.status && change.status !== current.status ? 'geography.node.status_changed' : 'geography.node.updated',
        subjectType: 'geography.node', subjectId: id, scopeNodeId: id,
        detail: { changed, before: pick(current, changed), after: pick(next, changed) },
      });
      return rows[0];
    });
  }

  /** Areas a centre serves, with their limits (the centre must be readable by the caller). */
  async centreAreas(actor: Actor, centreId: string) {
    await this.access.require(actor, 'geography:read', centreId);
    const { rows } = await this.db.pool.query(
      `select l.area_id as "areaId", n.name as "areaName", n.code as "areaCode", l.max_distance_m as "maxDistanceM", l.max_minutes as "maxMinutes"
         from geography.centre_service_areas l join geography.nodes n on n.id = l.area_id where l.centre_id = $1 order by n.name`,
      [centreId],
    );
    return { data: rows };
  }

  async linkCentreToArea(actor: Actor, meta: RequestMeta, centreId: string, areaId: string, limits: { maxDistanceM?: number; maxMinutes?: number }) {
    return this.db.tx(async (client) => {
      const nodes = (await client.query(`select id, level from geography.nodes where id = any($1::uuid[])`, [[centreId, areaId]])).rows;
      if (nodes.find((n) => n.id === centreId)?.level !== 'centre') throw badRequest('centreId must be a centre.');
      if (nodes.find((n) => n.id === areaId)?.level !== 'area') throw badRequest('areaId must be an area.');
      await this.access.require(actor, 'geography:manage', centreId, client);
      await this.access.require(actor, 'geography:manage', areaId, client);
      await client.query(
        `insert into geography.centre_service_areas (centre_id, area_id, max_distance_m, max_minutes, created_by) values ($1, $2, $3, $4, $5)
         on conflict (centre_id, area_id) do update set max_distance_m = excluded.max_distance_m, max_minutes = excluded.max_minutes`,
        [centreId, areaId, limits.maxDistanceM ?? null, limits.maxMinutes ?? null, actor.personId],
      );
      await this.audit.write(client, actor, meta, {
        action: 'geography.centre.serves_area', subjectType: 'geography.node', subjectId: centreId, scopeNodeId: centreId, detail: { areaId, ...limits },
      });
      return { centreId, areaId, ...limits };
    });
  }

  /**
   * Resolves a customer location to exactly one area (requirements rule 1): pincode first, then polygon; when several
   * polygons contain the point, the smallest wins. Only areas that are not closed are considered.
   */
  async resolveArea(input: { pincode?: string; lat?: number; lng?: number }) {
    if (input.pincode) {
      const { rows } = await this.db.pool.query(`select ${COLUMNS} from geography.nodes where level = 'area' and status <> 'closed' and $1 = any(pincodes)`, [input.pincode]);
      if (rows.length === 1) return { area: rows[0], matchedBy: 'pincode' as const };
    }
    if (input.lat !== undefined && input.lng !== undefined) {
      const { rows } = await this.db.pool.query(`select ${COLUMNS} from geography.nodes where level = 'area' and status <> 'closed' and polygon is not null`);
      const hits = rows.filter((row) => pointInGeometry([input.lng!, input.lat!], row.polygon));
      hits.sort((a, b) => geometryArea(a.polygon) - geometryArea(b.polygon));
      if (hits.length) return { area: hits[0], matchedBy: 'polygon' as const };
    }
    return { area: null, matchedBy: null };
  }

  private checkFields(level: NodeLevel, input: Partial<NodeInput> & { gstStateCode?: string | null; polygon?: Geometry | null; centreType?: string | null }) {
    if (input.gstStateCode && level !== 'state') throw badRequest('Only a state has a GST state code.');
    if ((input.pincodes?.length || input.polygon) && level !== 'area') throw badRequest('Only an area has pincodes or a polygon.');
    if (level === 'centre' && !input.centreType) throw badRequest('A centre needs a centre type.');
    if (level !== 'centre' && input.centreType) throw badRequest('Only a centre has a centre type.');
    if (input.polygon && !validGeometry(input.polygon)) throw badRequest('polygon must be a GeoJSON Polygon or MultiPolygon with closed rings of [longitude, latitude].');
  }

  /** A pincode may belong to only one open area, so rule 1 always resolves to exactly one. */
  private async checkPincodesUnique(client: import('pg').PoolClient, id: string, pincodes: string[]) {
    if (!pincodes.length) return;
    const { rows } = await client.query(
      `select code, p from geography.nodes, unnest(pincodes) p where level = 'area' and status <> 'closed' and id <> $1 and p = any($2::text[]) limit 5`,
      [id, pincodes],
    );
    if (rows.length) throw conflict(`Pincode ${rows.map((r) => `${r.p} (area ${r.code})`).join(', ')} already belongs to another open area.`);
  }
}

function pick(row: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(keys.map((k) => [k, row[k]]));
}
