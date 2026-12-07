/**
 * Permission matrix tests: every combination of scope, permission and organisation. Must never: depend on a database.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { PERMISSIONS, PLATFORM, allows, rolePermissionProblems, scopesFor, type Assignment } from './index';

const india = 'IN', karnataka = 'KA', bengaluru = 'BLR', koramangala = 'KOR', hsr = 'HSR', mysuru = 'MYS';
const koramangalaPath = [india, karnataka, bengaluru, koramangala];
const hsrPath = [india, karnataka, bengaluru, hsr];
const mysuruPath = [india, karnataka, mysuru];

const assignment = (permissions: string[], scopeNodeId: string | null, organisationId: string | null = null): Assignment => ({
  roleCode: 'r', level: 'L3', permissions: new Set(permissions), scopeNodeId, organisationId,
});

test('a city manager acts in every area of their city and nowhere else', () => {
  const cityManager = [assignment(['geography:manage'], bengaluru)];
  assert.equal(allows(cityManager, 'geography:manage', { path: koramangalaPath }), true);
  assert.equal(allows(cityManager, 'geography:manage', { path: hsrPath }), true);
  assert.equal(allows(cityManager, 'geography:manage', { path: mysuruPath }), false);
  assert.equal(allows(cityManager, 'geography:manage', { path: [india, karnataka] }), false, 'not the state above');
  assert.equal(allows(cityManager, 'geography:manage', PLATFORM), false, 'not platform-wide data');
});

test('an area manager sees only their area', () => {
  const areaManager = [assignment(['geography:read'], koramangala)];
  assert.equal(allows(areaManager, 'geography:read', { path: koramangalaPath }), true);
  assert.equal(allows(areaManager, 'geography:read', { path: hsrPath }), false);
});

test('platform-wide assignments cover everything; nothing is allowed by default', () => {
  const admin = [assignment(['identity:roles:manage', 'geography:read'], null)];
  assert.equal(allows(admin, 'identity:roles:manage', PLATFORM), true);
  assert.equal(allows(admin, 'geography:read', { path: mysuruPath }), true);
  assert.equal(allows([], 'geography:read', { path: mysuruPath }), false);
  assert.equal(allows(admin, 'geography:manage', { path: mysuruPath }), false, 'permission not held');
  assert.equal(allows(admin, 'made:up', PLATFORM), false, 'unknown permission');
});

test('partner assignments are limited to their own organisation', () => {
  const partnerAdmin = [assignment(['identity:people:manage'], null, 'org-a')];
  assert.equal(allows(partnerAdmin, 'identity:people:manage', { path: hsrPath, organisationId: 'org-a' }), true);
  assert.equal(allows(partnerAdmin, 'identity:people:manage', { path: hsrPath, organisationId: 'org-b' }), false);
  assert.equal(allows(partnerAdmin, 'identity:people:manage', { path: hsrPath }), false, 'not Core Eye records');
  assert.deepEqual(scopesFor(partnerAdmin, 'identity:people:manage'), [], 'partner scope never widens staff lists');
});

test('several assignments combine; scopesFor collapses to everywhere', () => {
  const both = [assignment(['settings:read'], koramangala), assignment(['settings:read'], mysuru)];
  assert.equal(allows(both, 'settings:read', { path: mysuruPath }), true);
  assert.deepEqual(scopesFor(both, 'settings:read').sort(), [koramangala, mysuru].sort());
  assert.deepEqual(scopesFor([...both, assignment(['settings:read'], null)], 'settings:read'), [null]);
});

test('viewer roles may hold only read permissions; unknown permissions are refused', () => {
  assert.deepEqual(rolePermissionProblems('viewer', ['audit:read', 'geography:read']), []);
  assert.deepEqual(rolePermissionProblems('viewer', ['geography:manage']), ['viewer roles cannot hold geography:manage']);
  assert.deepEqual(rolePermissionProblems('L2', ['nope']), ['unknown permission nope']);
  for (const p of PERMISSIONS) assert.match(p.key, /^[a-z]+(:[a-z]+)+$/);
});
