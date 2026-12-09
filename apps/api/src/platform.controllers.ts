/**
 * HTTP endpoints of the platform core under /api/v1: auth, geography, identity, approvals, settings, audit, search.
 *
 * Why it exists: the console, apps and partner systems use one versioned API (docs/rebuild/API_CONTRACT.md).
 * Purpose: parse and validate input, call the owning module's service with the caller and request metadata, return
 *   JSON. Business rules and permission checks live in the services, never here.
 * Must never: query the database directly, skip input validation, or return a token or code except the session
 *   token to its owner at login.
 * Dependencies: services, core (actor, validate, errors). Consumers: app.module.
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { LEVELS as ROLE_LEVELS, PERMISSIONS } from '@getitall/permissions';
import { AllowPasswordChange, AllowPendingMfa, CurrentActor, Meta, Public, type Actor, type RequestMeta } from './core/actor';
import { unauthorised } from './core/errors';
import { Input, normalisePhone } from './core/validate';
import { clearSessionCookie, setSessionCookie } from './core/session-cookie';
import { AuditService } from './audit/audit.service';
import { ApprovalsService } from './approvals/approvals.service';
import { CENTRE_TYPES, GeographyService, LEVELS, STATUSES, type NodeLevel } from './geography/geography.service';
import { validGeometry, type Geometry } from './geography/polygon';
import { AuthService } from './identity/auth.service';
import { IdentityService } from './identity/identity.service';
import { SearchService } from './search/search.service';
import { SettingsService } from './settings/settings.service';

const CODE = /^[A-Z0-9][A-Z0-9-]{0,39}$/;
const PINCODE = /^[1-9][0-9]{5}$/;
/** The console asks for an HttpOnly cookie instead of a token its scripts could read. */
function sessionKind(input: Input): boolean {
  const cookie = input.raw('session') === 'cookie';
  if (input.raw('session') !== undefined && !cookie) input.problem('session', "must be 'cookie' when given");
  return cookie;
}
const limitOf = (input: Input, max = 200) => input.integer('limit', { min: 1, max }) ?? 50;

function phoneOf(input: Input): string {
  const raw = input.required('phone', { max: 20 });
  const phone = raw ? normalisePhone(raw) : undefined;
  if (raw && !phone) input.problem('phone', 'must be a mobile number such as 9876543210 or +919876543210');
  return phone as string;
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** Which login methods are on, so login screens show only those. */
  @Public() @Get('methods')
  methods() { return this.auth.loginMethods(); }

  @Public() @Post('password/login') @HttpCode(200)
  async passwordLogin(@Body() body: unknown, @Meta() meta: RequestMeta, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const input = new Input(body);
    const loginId = input.required('loginId', { max: 40 });
    const password = input.secret('password', 128);
    const cookie = sessionKind(input);
    input.done();
    const { token, ...session } = await this.auth.loginWithPassword(loginId, password, meta);
    if (!cookie) return { token, ...session };
    setSessionCookie(request, response, token, new Date(session.expiresAt));
    return session;
  }

  @AllowPasswordChange() @Post('password/change') @HttpCode(200)
  changePassword(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const current = input.secret('currentPassword', 128);
    const next = input.secret('newPassword', 128);
    input.done();
    return this.auth.changePassword(actor, meta, current, next);
  }

  @Public() @Post('otp/request') @HttpCode(202)
  request(@Body() body: unknown, @Meta() meta: RequestMeta) {
    const input = new Input(body);
    const phone = phoneOf(input);
    input.done();
    return this.auth.requestCode(phone, meta);
  }

  @Public() @Post('otp/verify') @HttpCode(200)
  async verify(@Body() body: unknown, @Meta() meta: RequestMeta, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const input = new Input(body);
    const phone = phoneOf(input);
    const code = input.required('code', { pattern: /^\d{6}$/, patternHint: 'must be 6 digits' });
    const cookie = sessionKind(input);
    input.done();
    const result = await this.auth.verifyCode(phone, code, meta);
    if (!result.ok) throw unauthorised('The code is wrong or has expired.');
    const { ok: _ok, token, ...session } = result;
    if (!cookie) return { token, ...session };
    setSessionCookie(request, response, token, new Date(session.expiresAt));
    return session;
  }

  @AllowPendingMfa() @Get('me')
  me(@CurrentActor() actor: Actor) { return this.auth.me(actor); }

  @AllowPendingMfa() @Post('logout') @HttpCode(200)
  logout(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    clearSessionCookie(request, response);
    return this.auth.logout(actor, meta);
  }

  @AllowPendingMfa() @Post('mfa/enrol') @HttpCode(200)
  enrol(@CurrentActor() actor: Actor) { return this.auth.enrolMfa(actor); }

  @AllowPendingMfa() @Post('mfa/verify') @HttpCode(200)
  mfa(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const code = input.required('code', { pattern: /^\d{6}$/, patternHint: 'must be 6 digits' });
    input.done();
    return this.auth.verifyMfa(actor, meta, code);
  }

  /** Remove my own authenticator (a current code proves it is mine); refused when my role requires one. */
  @Post('mfa/remove') @HttpCode(200)
  removeMfa(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const code = input.required('code', { pattern: /^\d{6}$/, patternHint: 'must be 6 digits' });
    input.done();
    return this.auth.removeOwnMfa(actor, meta, code);
  }
}

@Controller('geography')
export class GeographyController {
  constructor(private readonly geography: GeographyService) {}

  @Get('nodes')
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = { parentId: input.uuid('parentId'), level: input.oneOf('level', LEVELS), status: input.oneOf('status', STATUSES), q: input.string('q', { max: 60 }), limit: limitOf(input, 500) };
    input.done();
    return this.geography.list(actor, filter);
  }

  @Get('nodes/:id')
  get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.geography.get(actor, id); }

  @Post('nodes')
  create(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const node = {
      level: input.oneOf('level', LEVELS.filter((l) => l !== 'country') as NodeLevel[], true) as NodeLevel,
      parentId: input.uuid('parentId', true) as string,
      code: input.required('code', { pattern: CODE, patternHint: 'must be capital letters, digits and dashes (e.g. KA, BLR, HSR-LAYOUT)' }),
      name: input.required('name', { max: 120 }),
      status: input.oneOf('status', STATUSES),
      gstStateCode: input.string('gstStateCode', { pattern: /^[0-9]{2}$/, patternHint: 'must be 2 digits' }),
      pincodes: input.stringArray('pincodes', { pattern: PINCODE, max: 500 }),
      polygon: this.polygon(input),
      centreType: input.oneOf('centreType', CENTRE_TYPES),
      timezone: input.string('timezone', { max: 64 }),
    };
    input.done();
    return this.geography.create(actor, meta, node);
  }

  @Patch('nodes/:id')
  update(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = {
      version: input.integer('version', { required: true, min: 1 }) as number,
      name: input.string('name', { max: 120 }),
      status: input.oneOf('status', STATUSES),
      gstStateCode: input.string('gstStateCode', { pattern: /^[0-9]{2}$/ }),
      pincodes: input.stringArray('pincodes', { pattern: PINCODE, max: 500 }),
      polygon: input.raw('polygon') === null ? null : this.polygon(input),
      centreType: input.oneOf('centreType', CENTRE_TYPES),
      timezone: input.string('timezone', { max: 64 }),
    };
    input.done();
    return this.geography.update(actor, meta, id, change);
  }

  @Get('centres/:centreId/areas')
  centreAreas(@CurrentActor() actor: Actor, @Param('centreId', ParseUUIDPipe) centreId: string) { return this.geography.centreAreas(actor, centreId); }

  @Put('centres/:centreId/areas/:areaId')
  link(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('centreId', ParseUUIDPipe) centreId: string, @Param('areaId', ParseUUIDPipe) areaId: string, @Body() body: unknown) {
    const input = new Input(body);
    const limits = { maxDistanceM: input.integer('maxDistanceM', { min: 1, max: 500000 }), maxMinutes: input.integer('maxMinutes', { min: 1, max: 1440 }) };
    input.done();
    return this.geography.linkCentreToArea(actor, meta, centreId, areaId, limits);
  }

  @Get('resolve')
  resolve(@Query() query: unknown) {
    const input = new Input(query);
    const pincode = input.string('pincode', { pattern: PINCODE, patternHint: 'must be a 6-digit pincode' });
    const lat = Number(input.string('lat', { pattern: /^-?\d+(\.\d+)?$/ }) ?? NaN);
    const lng = Number(input.string('lng', { pattern: /^-?\d+(\.\d+)?$/ }) ?? NaN);
    if (!pincode && (Number.isNaN(lat) || Number.isNaN(lng))) input.problem('pincode', 'give a pincode, or lat and lng');
    input.done();
    return this.geography.resolveArea({ pincode, lat: Number.isNaN(lat) ? undefined : lat, lng: Number.isNaN(lng) ? undefined : lng });
  }

  private polygon(input: Input): Geometry | undefined {
    const value = input.raw('polygon');
    if (value === undefined) return undefined;
    if (!validGeometry(value)) { input.problem('polygon', 'must be a GeoJSON Polygon or MultiPolygon'); return undefined; }
    return value;
  }
}

@Controller('identity')
export class IdentityController {
  constructor(private readonly identity: IdentityService, private readonly auth: AuthService) {}

  @Get('people')
  people(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = { q: input.string('q', { max: 60 }), limit: limitOf(input) };
    input.done();
    return this.identity.listPeople(actor, filter);
  }

  @Get('people/:id')
  person(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.identity.getPerson(actor, id); }

  @Post('people')
  createPerson(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const person = { name: input.required('name', { max: 120 }), phone: phoneOf(input), email: input.string('email', { max: 200, pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ }) };
    input.done();
    return this.identity.createPerson(actor, meta, person);
  }

  @Patch('people/:id')
  updatePerson(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = {
      version: input.integer('version', { required: true, min: 1 }) as number,
      name: input.string('name', { max: 120 }),
      email: input.raw('email') === null ? null : input.string('email', { max: 200, pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ }),
      status: input.oneOf('status', ['active', 'disabled'] as const),
    };
    input.done();
    return this.identity.updatePerson(actor, meta, id, change);
  }

  /** Give a person a user ID and a first password; they choose their own at next login. */
  @Put('people/:id/login')
  setLogin(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const loginId = input.required('loginId', { max: 40 });
    const password = input.secret('password', 128);
    input.done();
    return this.auth.adminSetCredentials(actor, meta, id, loginId, password);
  }

  @Post('people/:id/mfa-reset') @HttpCode(200)
  resetMfa(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.auth.resetMfa(actor, meta, id); }

  /** The permission catalogue, so the console can show and pick permissions without a copy of the list. */
  @Get('permissions')
  permissions() { return { data: PERMISSIONS }; }

  @Get('departments')
  departments(@CurrentActor() actor: Actor) { return this.identity.listDepartments(actor); }

  @Post('departments')
  createDepartment(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const department = { code: input.required('code', { pattern: /^[a-z][a-z0-9_]{1,39}$/, patternHint: 'must be lower-case letters, digits and _' }), name: input.required('name', { max: 120 }) };
    input.done();
    return this.identity.createDepartment(actor, meta, department);
  }

  @Patch('departments/:id')
  updateDepartment(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const change = { version: input.integer('version', { required: true, min: 1 }) as number, name: input.string('name', { max: 120 }), status: input.oneOf('status', ['active', 'retired'] as const) };
    input.done();
    return this.identity.updateDepartment(actor, meta, id, change);
  }

  @Get('roles')
  roles(@CurrentActor() actor: Actor) { return this.identity.listRoles(actor); }

  @Post('roles')
  createRole(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const role = {
      departmentCode: input.required('departmentCode', { max: 40 }),
      code: input.required('code', { pattern: /^[a-z][a-z0-9_]{1,59}$/, patternHint: 'must be lower-case letters, digits and _' }),
      name: input.required('name', { max: 120 }),
      level: input.oneOf('level', ROLE_LEVELS, true)!,
      permissions: input.stringArray('permissions', { max: 100 }) ?? [],
    };
    input.done();
    return this.identity.createRole(actor, meta, role);
  }

  @Put('roles/:id/permissions')
  rolePermissions(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const permissions = input.stringArray('permissions', { max: 100 });
    if (!permissions) input.problem('permissions', 'is required');
    input.done();
    return this.identity.changeRolePermissions(actor, meta, id, permissions!);
  }

  @Post('assignments')
  assign(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const request = {
      personId: input.uuid('personId', true) as string,
      roleCode: input.required('roleCode', { max: 60 }),
      scopeNodeId: input.raw('scopeNodeId') === null ? null : (input.uuid('scopeNodeId') ?? null),
      validTo: input.date('validTo'),
    };
    input.done();
    return this.identity.requestAssignment(actor, meta, request);
  }

  @Post('assignments/:id/revoke') @HttpCode(200)
  revoke(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.identity.revokeAssignment(actor, meta, id); }
}

@Controller('approvals')
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = { status: input.oneOf('status', ['pending', 'approved', 'rejected', 'cancelled'] as const), limit: limitOf(input) };
    input.done();
    return this.approvals.list(actor, filter);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.approvals.get(actor, id); }

  @Post(':id/approve') @HttpCode(200)
  approve(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const reason = input.string('reason', { max: 500 });
    const alone = input.boolean('alone') ?? false;
    input.done();
    return this.approvals.decide(actor, meta, id, 'approve', reason, alone);
  }

  @Post(':id/reject') @HttpCode(200)
  reject(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = new Input(body);
    const reason = input.required('reason', { max: 500 });
    const alone = input.boolean('alone') ?? false;
    input.done();
    return this.approvals.decide(actor, meta, id, 'reject', reason, alone);
  }

  @Post(':id/cancel') @HttpCode(200)
  cancel(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Param('id', ParseUUIDPipe) id: string) { return this.approvals.cancel(actor, meta, id); }
}

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get('effective')
  effective(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const nodeId = input.uuid('nodeId') ?? null;
    input.done();
    return this.settings.effective(actor, nodeId);
  }

  @Get('history/:key')
  history(@CurrentActor() actor: Actor, @Param('key') key: string, @Query() query: unknown) {
    const input = new Input(query);
    const scopeNodeId = input.uuid('scopeNodeId') ?? null;
    input.done();
    return this.settings.history(actor, key, scopeNodeId);
  }

  @Post('changes')
  change(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Body() body: unknown) {
    const input = new Input(body);
    const change = {
      key: input.required('key', { max: 100 }),
      scopeNodeId: input.raw('scopeNodeId') === null ? null : (input.uuid('scopeNodeId') ?? null),
      value: input.raw('value'),
      reset: input.raw('reset') === true,
      validFrom: input.date('validFrom'),
      note: input.string('note', { max: 500 }),
    };
    if (!change.reset && change.value === undefined) input.problem('value', 'is required (or send reset: true)');
    input.done();
    return this.settings.change(actor, meta, change);
  }
}

@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const filter = {
      subjectType: input.string('subjectType', { max: 60 }), subjectId: input.string('subjectId', { max: 100 }), actorId: input.uuid('actorId'),
      action: input.string('action', { max: 80 }), before: input.date('before'), limit: limitOf(input, 500),
    };
    input.done();
    return this.audit.list(actor, filter);
  }
}

@Controller('search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get()
  find(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = new Input(query);
    const q = input.required('q', { max: 60 });
    if (q && q.length < 2) input.problem('q', 'must be at least 2 characters');
    input.done();
    return this.search.search(actor, q);
  }
}
