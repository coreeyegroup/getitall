/**
 * @getitall/permissions · The permission catalogue and the one access check every API call uses.
 *
 * Why it exists: login access is built from department role (what), geography scope (where), level (how much) and,
 *   for partners, organisation (whose). One pure function decides, so the API, worker and console agree and the rule
 *   can be tested exhaustively without a database.
 * Purpose: list every permission modules declare; decide whether a caller's role assignments allow an action on a
 *   target in a geography scope; refuse write permissions on viewer roles.
 * Must never: grant access by default, treat a missing scope as "everywhere" for a scoped target, or read the
 *   database (callers load assignments and the target's geography path).
 * Dependencies: none. Consumers: apps/api access guard and services, tests.
 */

export interface PermissionDefinition {
  readonly key: string;
  readonly description: string;
  /** Read-only permissions may be held by viewer roles; write permissions may not. */
  readonly readOnly: boolean;
  /** True when the target is a geography-scoped record; false for platform-wide data (departments, roles). */
  readonly scoped: boolean;
}

const define = (key: string, description: string, readOnly: boolean, scoped: boolean): PermissionDefinition => ({ key, description, readOnly, scoped });

export const PERMISSIONS: readonly PermissionDefinition[] = [
  define('geography:read', 'See states, cities, areas and centres in scope', true, true),
  define('geography:manage', 'Create and change geography nodes, area pincodes and polygons, statuses', false, true),
  define('identity:people:read', 'See people and their role assignments in scope', true, true),
  define('identity:people:manage', 'Add people, change their details, disable them, reset a lost authenticator', false, false),
  define('identity:roles:read', 'See departments, roles and their permissions', true, false),
  define('identity:roles:manage', 'Create and change departments and roles; permission changes need approval', false, false),
  define('identity:assignments:manage', 'Request and revoke role assignments in scope (grants need approval)', false, true),
  define('settings:read', 'See settings and their history in scope', true, true),
  define('settings:change', 'Change settings and feature switches in scope (risky ones need approval)', false, true),
  define('approvals:read', 'See approval requests in scope', true, true),
  define('approvals:decide', 'Approve or reject requests made by someone else', false, true),
  define('audit:read', 'Read the audit log in scope', true, true),
  define('catalogue:read', 'See categories, attributes, brands, skills, products and services', true, false),
  define('catalogue:manage', 'Create and change categories, attributes, brands, skills, and draft products and services', false, false),
  define('catalogue:review', 'Publish products and services, and approve what others submit', false, false),
  define('catalogue:availability', 'Switch categories, products and services on or off in places in scope', false, true),
  define('pricing:read', 'See price lists, rules, price history and quotes, and ask which price applies', true, false),
  define('pricing:manage', 'Create and change price lists, lines and rules for places in scope (large changes need approval)', false, true),
  define('pricing:quotes', 'Create and send quotes for places in scope (large discounts need approval)', false, true),
  define('accounts:read', 'See business and institution accounts, buyer groups, sites and people in scope', true, true),
  define('accounts:manage', 'Create and change business and institution accounts, sites, people, agreements and buyer groups in scope', false, true),
  define('accounts:verify', 'Verify and activate business and institution accounts made by someone else', false, true),
  define('partners:read', 'See partners, their files, documents, offers and coverage in scope', true, true),
  define('partners:manage', 'Add partners and enter their details, tax IDs, bank accounts, documents, staff, categories, coverage and offers in scope', false, true),
  define('partners:verify', 'Verify or reject partner details and categories that someone else entered, in scope', false, true),
  define('partners:approve', 'Activate, suspend and close partners in scope (activation needs someone other than who asked)', false, true),
  define('partners:agreements', 'Write and publish partner agreement versions', false, false),
  define('academy:read', 'See training modules, tests, attempts and who holds which skill', true, false),
  define('academy:manage', 'Write training modules and tests, and grant or revoke skills', false, false),
  define('catalogue:import', 'Check and apply bulk imports of products, and revert them', false, false),
  define('inventory:read', 'See stock locations, stock levels, the stock ledger and reservations in scope', true, true),
  define('orders:read', 'See orders, checkouts and their history for places in scope', true, true),
  define('orders:manage', 'Act on orders for places in scope: cancel, accept, reject, pack, dispatch, track, and decide and receive returns', false, true),
  define('payments:read', 'See payments, gateway events, refunds and the money ledger for places in scope', true, true),
  define('payments:refund', 'Approve refunds above the limit, refund a payment that arrived too late, and record bank-transfer refunds, in scope', false, true),
  define('support:conversations:read', 'See customer and partner conversations (WhatsApp, Telegram) and their messages for places in scope', true, true),
  define('support:conversations:reply', 'Reply to conversations and write internal notes for places in scope', false, true),
  define('support:conversations:manage', 'Assign, hand back to the bot and resolve conversations for places in scope', false, true),
  define('support:channels:manage', 'Add, change, switch on or off and delete the WhatsApp and Telegram connections, including their keys', false, false),
  define('inventory:manage', 'Create stock locations, receive, adjust and write off stock in scope (large write-offs need approval)', false, true),
];

const BY_KEY = new Map(PERMISSIONS.map((p) => [p.key, p]));

export function isPermission(key: string): boolean {
  return BY_KEY.has(key);
}

export function definition(key: string): PermissionDefinition {
  const found = BY_KEY.get(key);
  if (!found) throw new Error(`unknown permission ${key}`);
  return found;
}

export type Level = 'L1' | 'L2' | 'L3' | 'L4' | 'viewer';
export const LEVELS: readonly Level[] = ['L1', 'L2', 'L3', 'L4', 'viewer'];

/** Problems with a role's permission list: unknown keys, or write permissions on a viewer role. */
export function rolePermissionProblems(level: Level, permissions: readonly string[]): string[] {
  const problems: string[] = [];
  for (const key of permissions) {
    const found = BY_KEY.get(key);
    if (!found) problems.push(`unknown permission ${key}`);
    else if (level === 'viewer' && !found.readOnly) problems.push(`viewer roles cannot hold ${key}`);
  }
  return problems;
}

export interface Assignment {
  readonly roleCode: string;
  readonly level: Level;
  readonly permissions: ReadonlySet<string>;
  /** Geography node the assignment covers; null covers the whole platform. */
  readonly scopeNodeId: string | null;
  readonly organisationId: string | null;
}

export interface Target {
  /** Ancestors of the target from the country down to the target itself; empty for platform-wide data. */
  readonly path: readonly string[];
  readonly organisationId?: string | null;
}

export const PLATFORM: Target = { path: [] };

/** Whether one assignment covers the target's place and organisation. */
export function covers(assignment: Assignment, target: Target): boolean {
  if (assignment.organisationId && assignment.organisationId !== (target.organisationId ?? null)) return false;
  if (assignment.scopeNodeId === null) return true;
  return target.path.includes(assignment.scopeNodeId);
}

/** The access check: some active assignment holds the permission and covers the target. */
export function allows(assignments: readonly Assignment[], permission: string, target: Target): boolean {
  if (!BY_KEY.has(permission)) return false;
  return assignments.some((a) => a.permissions.has(permission) && covers(a, target));
}

/** Geography nodes at which the caller holds the permission (null = everywhere), for filtering lists. */
export function scopesFor(assignments: readonly Assignment[], permission: string): Array<string | null> {
  const scopes = new Set<string | null>();
  for (const a of assignments) if (a.permissions.has(permission) && !a.organisationId) scopes.add(a.scopeNodeId);
  return scopes.has(null) ? [null] : [...scopes];
}
