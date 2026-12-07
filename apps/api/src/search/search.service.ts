/**
 * Console global search across places, people, roles, products and services, and settings, limited to what the caller may read.
 *
 * Why it exists: staff find anything from one box (blueprint, console shell with global search).
 * Purpose: query each module's service with the caller's own access, return grouped top matches.
 * Must never: return a record the caller could not open directly; reveal full phone numbers to scoped readers.
 * Dependencies: geography, identity, settings and catalogue services. Consumers: search.controller.
 */
import { Injectable } from '@nestjs/common';
import { allows, PLATFORM } from '@getitall/permissions';
import type { Actor } from '../core/actor';
import { notFound } from '../core/errors';
import { GeographyService } from '../geography/geography.service';
import { IdentityService } from '../identity/identity.service';
import { SettingsService } from '../settings/settings.service';
import { CatalogueService } from '../catalogue/catalogue.service';

@Injectable()
export class SearchService {
  constructor(
    private readonly geography: GeographyService,
    private readonly identity: IdentityService,
    private readonly settings: SettingsService,
    private readonly catalogue: CatalogueService,
  ) {}

  async search(actor: Actor, q: string) {
    if (!(await this.settings.value<boolean>('feature.console_global_search'))) throw notFound('Search');
    const [places, people, roles, items] = await Promise.all([
      this.geography.list(actor, { q, limit: 10 }).then((r) => r.data.map((n) => ({ id: n.id, level: n.level, code: n.code, name: n.name, status: n.status }))),
      this.identity.listPeople(actor, { q, limit: 10 }).then((r) => r.data.map((p) => ({ id: p.id, name: p.name, phone: p.phone, status: p.status })), () => []),
      allows(actor.assignments, 'identity:roles:read', PLATFORM)
        ? this.identity.listRoles(actor).then((r) => r.data.filter((role) => `${role.code} ${role.name} ${role.departmentName}`.toLowerCase().includes(q.toLowerCase())).slice(0, 10))
        : Promise.resolve([]),
      this.catalogue.search(actor, q),
    ]);
    return { q, places, people, roles, items, settings: this.settings.search(actor, q) };
  }
}
