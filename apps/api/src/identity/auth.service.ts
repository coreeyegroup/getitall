/**
 * Identity module (login): user ID and password, phone one-time codes, sessions and the staff second factor.
 *
 * Why it exists: staff and partners log in with a user ID and password (the main method, DEC-32); phone codes stay
 *   available behind a setting for when an SMS provider is connected; staff additionally confirm an authenticator
 *   code; sessions must be revocable at once when someone leaves (requirements, joiner-mover-leaver).
 * Purpose: which login methods are on (settings, with user ID as the failsafe); password login with lockout; set,
 *   reset and change passwords; request and verify login codes with limits from settings; create opaque session
 *   tokens (only their SHA-256 is stored); enrol, confirm and verify TOTP; resolve a token to an Actor.
 * Must never: reveal whether a phone number has an account, store passwords, codes or tokens in clear, accept a
 *   reused TOTP code, let a disabled person keep a session, or leave every login method switched off.
 * Dependencies: core (db, access, errors, validate), settings, messaging, audit, totp, @getitall/env.
 *   Consumers: auth.controller, auth guard.
 */
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { uuidv7 } from '@getitall/db';
import type { RuntimeEnv } from '@getitall/env';
import type { PoolClient } from 'pg';
import { RUNTIME_ENV } from '../tokens';
import type { Actor, RequestMeta } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService } from '../core/db.service';
import { badRequest, conflict, forbidden, tooMany, unauthorised, unavailable } from '../core/errors';
import { maskPhone } from '../core/validate';
import { isSystem, type AnyActor } from '../core/actor';
import { burnPasswordCheck, hashPassword, LOGIN_ID, passwordProblems, verifyPassword } from './password';
import { ApprovalsService } from '../approvals/approvals.service';
import { AuditService } from '../audit/audit.service';
import { MessagingService } from '../messaging/messaging.service';
import { SettingsService } from '../settings/settings.service';
import * as totp from './totp';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

@Injectable()
export class AuthService implements OnModuleInit {
  constructor(
    @Inject(RUNTIME_ENV) private readonly env: RuntimeEnv,
    private readonly db: DbService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit(): void {
    // Recovering an account that holds roles needs a second person, so one administrator cannot take over another.
    this.approvals.register('identity.login.reset', async (client, request, checker, meta) => {
      const p = request.payload as { personId: string; loginId: string; passwordHash: string };
      return this.writeCredentials(client, checker, meta, p.personId, p.loginId, p.passwordHash, true, { makerId: request.makerId, approvalId: request.id });
    });
    this.approvals.register('identity.mfa.reset', async (client, request, checker, meta) => {
      const p = request.payload as { personId: string };
      return this.removeAuthenticator(client, checker, meta, p.personId, { makerId: request.makerId, approvalId: request.id });
    });
  }

  private key(): Buffer {
    if (!this.env.secretKey) throw unavailable('GETITALL_SECRET_KEY is not configured on this server.');
    return this.env.secretKey;
  }

  private codeHash(challengeId: string, code: string): string {
    return createHmac('sha256', this.key()).update(`${challengeId}:${code}`).digest('hex');
  }

  /** Login methods switched on. User ID stays on whenever every method is off, so nobody is ever locked out. */
  async loginMethods(): Promise<{ userId: boolean; phoneCode: boolean; email: boolean }> {
    const phoneCode = await this.settings.value<boolean>('identity.login.phone_code_enabled');
    const userId = (await this.settings.value<boolean>('identity.login.user_id_enabled')) || !phoneCode;
    return { userId, phoneCode, email: false };
  }

  private async requireMethod(method: 'userId' | 'phoneCode'): Promise<void> {
    if (!(await this.loginMethods())[method]) {
      throw forbidden(method === 'phoneCode' ? 'Login with a mobile code is switched off. Log in with your user ID.' : 'Login with a user ID is switched off.', 'login_method_disabled');
    }
  }

  /** Sends a login code. Same answer whether or not the number has an account. */
  async requestCode(phone: string, meta: RequestMeta): Promise<{ sent: true; expiresInSeconds: number }> {
    this.key();
    await this.requireMethod('phoneCode');
    const ttl = await this.settings.value<number>('identity.otp.ttl_seconds');
    const maxRequests = await this.settings.value<number>('identity.otp.max_requests_per_15_min');
    const recent = (await this.db.pool.query(`select count(*)::int as n from identity.otp_challenges where phone = $1 and created_at > now() - interval '15 minutes'`, [phone])).rows[0].n;
    if (recent >= maxRequests) throw tooMany('Too many codes requested for this number. Try again in 15 minutes.');
    const person = (await this.db.pool.query(`select status from identity.persons where phone = $1`, [phone])).rows[0];
    const signup = await this.settings.value<boolean>('identity.customer_signup_enabled');
    const id = uuidv7();
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.db.pool.query(
      `insert into identity.otp_challenges (id, phone, code_hash, expires_at) values ($1, $2, $3, now() + make_interval(secs => $4))`,
      [id, phone, this.codeHash(id, code), ttl],
    );
    if (person ? person.status === 'active' : signup) {
      await this.messaging.send({ channel: 'sms', to: phone, template: 'login_code', params: { code }, text: `${code} is your GETITALL login code. It expires in ${Math.round(ttl / 60)} minutes. Never share it.` });
    }
    void meta;
    return { sent: true, expiresInSeconds: ttl };
  }

  async verifyCode(phone: string, code: string, meta: RequestMeta) {
    await this.requireMethod('phoneCode');
    const maxAttempts = await this.settings.value<number>('identity.otp.max_attempts');
    return this.db.tx(async (client) => {
      const challenge = (await client.query(
        `select id, code_hash, attempts from identity.otp_challenges where phone = $1 and consumed_at is null and expires_at > now()
          order by created_at desc limit 1 for update`,
        [phone],
      )).rows[0];
      if (!challenge) throw unauthorised('The code is wrong or has expired. Request a new one.');
      if (challenge.attempts >= maxAttempts) throw tooMany('Too many wrong codes. Request a new one.');
      const expected = Buffer.from(challenge.code_hash, 'hex');
      const given = Buffer.from(this.codeHash(challenge.id, code), 'hex');
      if (!/^\d{6}$/.test(code) || !timingSafeEqual(expected, given)) {
        await client.query(`update identity.otp_challenges set attempts = attempts + 1 where id = $1`, [challenge.id]);
        return { ok: false as const };
      }
      await client.query(`update identity.otp_challenges set consumed_at = now() where id = $1`, [challenge.id]);
      let person = (await client.query(`select id, name, status from identity.persons where phone = $1`, [phone])).rows[0];
      if (!person) {
        if (!(await this.settings.value<boolean>('identity.customer_signup_enabled', null, client))) throw forbidden('This number has no account.', 'no_account');
        const id = uuidv7();
        await client.query(`insert into identity.persons (id, name, phone) values ($1, $2, $3)`, [id, 'Customer', phone]);
        await this.audit.write(client, { system: 'system:signup' }, meta, { action: 'identity.person.signed_up', subjectType: 'identity.person', subjectId: id, detail: { phone: maskPhone(phone) } });
        person = { id, name: 'Customer', status: 'active' };
      }
      if (person.status !== 'active') throw forbidden('This account is disabled.', 'account_disabled');
      return { ok: true as const, ...(await this.openSession(client, person, meta, 'phone_code')) };
    });
  }

  /** Creates a session for a person who just proved who they are; returns the token once (only its hash is kept). */
  private async openSession(client: import('pg').PoolClient, person: { id: string; name: string }, meta: RequestMeta, method: 'phone_code' | 'password') {
      const assignments = await this.access.assignmentsOf(person.id, client);
      const isStaff = assignments.some((a) => !a.organisationId);
      const ttlHours = await this.settings.value<number>(isStaff ? 'identity.session.staff_ttl_hours' : 'identity.session.customer_ttl_hours', null, client);
      const token = randomBytes(32).toString('base64url');
      const sessionId = uuidv7();
      const { rows } = await client.query(
        `insert into identity.sessions (id, person_id, token_hash, expires_at, ip, user_agent) values ($1, $2, $3, now() + make_interval(hours => $4), $5, $6) returning expires_at`,
        [sessionId, person.id, sha256(token), ttlHours, meta.ip ?? null, meta.userAgent ?? null],
      );
      await this.audit.write(client, { personId: person.id, name: person.name, sessionId, assignments, isStaff, mfaVerified: false }, meta, {
        action: 'identity.session.created', subjectType: 'identity.person', subjectId: person.id, detail: { sessionId, method },
      });
      const mfa = await this.mfaState(client, person.id, isStaff, assignments.map((a) => a.roleCode));
      const passwordChangeRequired = !!(await client.query(`select must_change from identity.password_credentials where person_id = $1`, [person.id])).rows[0]?.must_change;
      return { token, expiresAt: rows[0].expires_at as Date, person: { id: person.id, name: person.name }, mfa, passwordChangeRequired };
  }

  /**
   * User ID and password login. Wrong passwords count per user ID in their own transaction; reaching the limit locks
   * the user ID for the lock time. An unknown user ID costs the same time and gets the same answer as a wrong password.
   */
  async loginWithPassword(rawLoginId: string, password: string, meta: RequestMeta) {
    await this.requireMethod('userId');
    const loginId = rawLoginId.trim().toLowerCase();
    const [maxFailures, lockMinutes] = [await this.settings.value<number>('identity.password.max_failures'), await this.settings.value<number>('identity.password.lock_minutes')];
    const outcome = await this.db.tx(async (client) => {
      const row = (await client.query(
        `select c.person_id, c.password_hash, c.failed_attempts, c.locked_until > now() as locked, p.name, p.status
           from identity.password_credentials c join identity.persons p on p.id = c.person_id where c.login_id = $1 for update of c`,
        [loginId],
      )).rows[0];
      if (!row) { await burnPasswordCheck(password); return { kind: 'wrong' as const }; }
      if (row.locked) return { kind: 'locked' as const };
      if (!(await verifyPassword(password, row.password_hash))) {
        const failures = row.failed_attempts + 1;
        const lock = failures >= maxFailures;
        await client.query(
          `update identity.password_credentials set failed_attempts = $2, locked_until = case when $3 then now() + make_interval(mins => $4) else locked_until end where person_id = $1`,
          [row.person_id, lock ? 0 : failures, lock, lockMinutes],
        );
        if (lock) await this.audit.write(client, { system: 'system:login' }, meta, { action: 'identity.password.locked', subjectType: 'identity.person', subjectId: row.person_id, detail: { minutes: lockMinutes } });
        return { kind: lock ? ('locked' as const) : ('wrong' as const) };
      }
      if (row.status !== 'active') return { kind: 'disabled' as const };
      await client.query(`update identity.password_credentials set failed_attempts = 0, locked_until = null where person_id = $1`, [row.person_id]);
      return { kind: 'ok' as const, session: await this.openSession(client, { id: row.person_id, name: row.name }, meta, 'password') };
    });
    if (outcome.kind === 'locked') throw tooMany(`Too many wrong passwords. Try again in ${lockMinutes} minutes, or ask an administrator to reset your password.`);
    if (outcome.kind === 'disabled') throw forbidden('This account is disabled.', 'account_disabled');
    if (outcome.kind !== 'ok') throw unauthorised('The user ID or password is wrong.');
    return outcome.session;
  }

  /** Checks a user ID and password against the rules and returns the normalised ID and the password's hash. */
  private async checkCredentials(rawLoginId: string, password: string) {
    const loginId = rawLoginId.trim().toLowerCase();
    const problems: Array<{ field: string; message: string }> = [];
    if (!LOGIN_ID.test(loginId)) problems.push({ field: 'loginId', message: 'must be 3 to 40 lower-case letters, digits, dots, dashes or underscores, starting with a letter' });
    for (const message of passwordProblems(password, await this.settings.value<number>('identity.password.min_length'), loginId)) problems.push({ field: 'password', message });
    if (problems.length) throw badRequest('Some fields are invalid.', problems);
    return { loginId, hash: await hashPassword(password) };
  }

  /** Stores a user ID and password hash and ends every session of that person (an old session must not outlive a reset). */
  private async writeCredentials(client: PoolClient, actor: AnyActor, meta: RequestMeta, personId: string, loginId: string, hash: string, mustChange: boolean, extra: Record<string, unknown> = {}) {
    const person = (await client.query(`select id from identity.persons where id = $1 for update`, [personId])).rows[0];
    if (!person) throw badRequest('No such person.');
    const taken = (await client.query(`select person_id from identity.password_credentials where login_id = $1 and person_id <> $2`, [loginId, personId])).rows[0];
    if (taken) throw conflict(`The user ID ${loginId} is already taken.`, 'login_id_taken');
    await client.query(
      `insert into identity.password_credentials (person_id, login_id, password_hash, must_change, changed_by) values ($1, $2, $3, $4, $5)
       on conflict (person_id) do update set login_id = excluded.login_id, password_hash = excluded.password_hash, must_change = excluded.must_change,
         failed_attempts = 0, locked_until = null, changed_at = now(), changed_by = excluded.changed_by`,
      [personId, loginId, hash, mustChange, isSystem(actor) ? null : actor.personId],
    );
    await client.query(`update identity.sessions set revoked_at = now() where person_id = $1 and revoked_at is null`, [personId]);
    await this.audit.write(client, actor, meta, { action: 'identity.password.set', subjectType: 'identity.person', subjectId: personId, detail: { loginId, mustChange, ...extra } });
    return { personId, loginId, mustChange };
  }

  private async removeAuthenticator(client: PoolClient, actor: AnyActor, meta: RequestMeta, personId: string, extra: Record<string, unknown> = {}) {
    await client.query(`delete from identity.totp_factors where person_id = $1`, [personId]);
    await client.query(`update identity.sessions set revoked_at = now() where person_id = $1 and revoked_at is null`, [personId]);
    await this.audit.write(client, actor, meta, { action: 'identity.mfa.reset', subjectType: 'identity.person', subjectId: personId, detail: extra });
    return { reset: true };
  }

  /**
   * Sets a person's user ID and password at once and ends their sessions. Used by the server command line (the owner's
   * own password, or recovery by someone with server access); the console goes through adminSetCredentials.
   */
  async setCredentials(actor: AnyActor, meta: RequestMeta, personId: string, rawLoginId: string, password: string, options: { mustChange: boolean }) {
    const { loginId, hash } = await this.checkCredentials(rawLoginId, password);
    return this.db.tx((client) => this.writeCredentials(client, actor, meta, personId, loginId, hash, options.mustChange));
  }

  /**
   * An administrator gives someone a user ID and a first password (they choose their own at next login). Replacing
   * the password of someone who already has a login or an authenticator and holds a role is a recovery: it waits for
   * a second person, because a password plus an authenticator reset would otherwise let one administrator become
   * another and approve their own requests.
   */
  async adminSetCredentials(actor: Actor, meta: RequestMeta, personId: string, rawLoginId: string, password: string) {
    if (!this.access.can(actor, 'identity:people:manage', { path: [] })) throw forbidden();
    if (personId === actor.personId) throw badRequest('Change your own password under "Change password".');
    const { loginId, hash } = await this.checkCredentials(rawLoginId, password);
    return this.db.tx(async (client) => {
      const person = (await client.query(
        `select p.name, exists (select 1 from identity.password_credentials c where c.person_id = p.id) as has_login,
                exists (select 1 from identity.totp_factors f where f.person_id = p.id and f.confirmed_at is not null) as has_factor
           from identity.persons p where p.id = $1`,
        [personId],
      )).rows[0];
      if (!person) throw badRequest('No such person.');
      if ((person.has_login || person.has_factor) && (await this.recoveryNeedsSecondPerson(client, personId))) {
        const taken = (await client.query(`select 1 from identity.password_credentials where login_id = $1 and person_id <> $2`, [loginId, personId])).rows[0];
        if (taken) throw conflict(`The user ID ${loginId} is already taken.`, 'login_id_taken');
        return this.approvals.create(client, actor, meta, {
          kind: 'identity.login.reset', summary: `Reset ${person.name}'s password (user ID ${loginId})`,
          payload: { personId, loginId, passwordHash: hash }, scopeNodeId: null, requiredPermission: 'identity:people:manage',
        });
      }
      return this.writeCredentials(client, actor, meta, personId, loginId, hash, true);
    });
  }

  /** The signed-in person changes their own password; their other sessions end. */
  async changePassword(actor: Actor, meta: RequestMeta, current: string, next: string) {
    const row = (await this.db.pool.query(`select login_id, password_hash from identity.password_credentials where person_id = $1`, [actor.personId])).rows[0];
    if (!row) throw badRequest('You have no user ID yet. Ask an administrator to set one.');
    if (!(await verifyPassword(current, row.password_hash))) throw unauthorised('Your current password is wrong.');
    if (current === next) throw badRequest('Choose a password different from the current one.', [{ field: 'newPassword', message: 'must differ from the current password' }]);
    const problems = passwordProblems(next, await this.settings.value<number>('identity.password.min_length'), row.login_id);
    if (problems.length) throw badRequest('Some fields are invalid.', problems.map((message) => ({ field: 'newPassword', message })));
    const hash = await hashPassword(next);
    await this.db.tx(async (client) => {
      await client.query(`update identity.password_credentials set password_hash = $2, must_change = false, failed_attempts = 0, locked_until = null, changed_at = now(), changed_by = $1 where person_id = $1`, [actor.personId, hash]);
      await client.query(`update identity.sessions set revoked_at = now() where person_id = $1 and id <> $2 and revoked_at is null`, [actor.personId, actor.sessionId]);
      await this.audit.write(client, actor, meta, { action: 'identity.password.changed', subjectType: 'identity.person', subjectId: actor.personId, detail: {} });
    });
    return { changed: true };
  }

  /**
   * Whether this person must pass the authenticator (0.22.0: optional by default). It is required when they set one up
   * themselves, when staff must all use one (setting), or when they hold a role listed as needing one (setting).
   */
  private async mfaState(db: import('pg').PoolClient | import('pg').Pool, personId: string, isStaff: boolean, roleCodes: readonly string[]) {
    const factor = (await db.query(`select confirmed_at from identity.totp_factors where person_id = $1`, [personId])).rows[0];
    const enrolled = !!factor?.confirmed_at;
    const policy = await this.mfaPolicy(isStaff, roleCodes, db);
    return { required: enrolled || policy, enrolled, requiredByPolicy: policy };
  }

  private async mfaPolicy(isStaff: boolean, roleCodes: readonly string[], db: import('pg').PoolClient | import('pg').Pool = this.db.pool) {
    if (isStaff && (await this.settings.value<boolean>('identity.staff_mfa_required', null, db))) return true;
    const listed = (await this.settings.value<string>('identity.mfa_required_roles', null, db)).split(',').filter(Boolean);
    return roleCodes.some((code) => listed.includes(code));
  }

  /** Resolves a bearer token to the actor, or null when it is unknown, expired, revoked or the person is disabled. */
  async actorFor(token: string): Promise<Actor | null> {
    const { rows } = await this.db.pool.query(
      `update identity.sessions s set last_seen_at = now() from identity.persons p
        where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now() and p.id = s.person_id and p.status = 'active'
        returning s.id, s.person_id, s.mfa_verified, p.name,
          coalesce((select c.must_change from identity.password_credentials c where c.person_id = p.id), false) as must_change,
          exists (select 1 from identity.totp_factors f where f.person_id = p.id and f.confirmed_at is not null) as mfa_enrolled`,
      [sha256(token)],
    );
    if (!rows.length) return null;
    const assignments = await this.access.assignmentsOf(rows[0].person_id);
    return {
      personId: rows[0].person_id, name: rows[0].name, sessionId: rows[0].id, assignments, isStaff: assignments.some((a) => !a.organisationId),
      mfaVerified: rows[0].mfa_verified, mfaEnrolled: rows[0].mfa_enrolled, passwordChangeRequired: rows[0].must_change,
    };
  }

  /** The guard's question: must this session pass the authenticator before using data? */
  async mfaRequiredFor(actor: Actor): Promise<boolean> {
    if (actor.mfaEnrolled) return true;
    return this.mfaPolicy(actor.isStaff, actor.assignments.map((a) => a.roleCode));
  }

  /**
   * Removes my own authenticator after a fresh code from it; refused when a setting or my role requires one (then an
   * administrator resets it, with approval).
   */
  async removeOwnMfa(actor: Actor, meta: RequestMeta, code: string) {
    if (await this.mfaPolicy(actor.isStaff, actor.assignments.map((a) => a.roleCode))) {
      throw forbidden('An authenticator is required for your role, so it cannot be removed. An administrator can reset it if it is lost.', 'mfa_required_by_policy');
    }
    await this.verifyMfa(actor, meta, code);
    return this.db.tx(async (client) => {
      await client.query(`delete from identity.totp_factors where person_id = $1`, [actor.personId]);
      await client.query(`update identity.sessions set revoked_at = now() where person_id = $1 and id <> $2 and revoked_at is null`, [actor.personId, actor.sessionId]);
      await this.audit.write(client, actor, meta, { action: 'identity.mfa.removed_by_self', subjectType: 'identity.person', subjectId: actor.personId, detail: {} });
      return { removed: true };
    });
  }

  async me(actor: Actor) {
    const mfa = await this.mfaState(this.db.pool, actor.personId, actor.isStaff, actor.assignments.map((a) => a.roleCode));
    return {
      person: { id: actor.personId, name: actor.name },
      staff: actor.isStaff,
      mfa: { ...mfa, verified: actor.mfaVerified },
      loginId: (await this.db.pool.query(`select login_id from identity.password_credentials where person_id = $1`, [actor.personId])).rows[0]?.login_id ?? null,
      passwordChangeRequired: !!actor.passwordChangeRequired,
      assignments: actor.assignments.map((a) => ({ roleCode: a.roleCode, level: a.level, scopeNodeId: a.scopeNodeId, organisationId: a.organisationId, permissions: [...a.permissions].sort() })),
    };
  }

  async logout(actor: Actor, meta: RequestMeta) {
    await this.db.tx(async (client) => {
      await client.query(`update identity.sessions set revoked_at = now() where id = $1`, [actor.sessionId]);
      await this.audit.write(client, actor, meta, { action: 'identity.session.ended', subjectType: 'identity.person', subjectId: actor.personId, detail: { sessionId: actor.sessionId } });
    });
    return { loggedOut: true };
  }

  async enrolMfa(actor: Actor) {
    return this.db.tx(async (client) => {
      const existing = (await client.query(`select confirmed_at from identity.totp_factors where person_id = $1 for update`, [actor.personId])).rows[0];
      if (existing?.confirmed_at) throw conflict('An authenticator is already set up. Ask an administrator to reset it.');
      const secret = totp.newSecret();
      await client.query(
        `insert into identity.totp_factors (person_id, secret_encrypted) values ($1, $2)
         on conflict (person_id) do update set secret_encrypted = excluded.secret_encrypted, created_at = now()`,
        [actor.personId, totp.encrypt(this.key(), secret)],
      );
      const phone = (await client.query(`select phone from identity.persons where id = $1`, [actor.personId])).rows[0].phone;
      return { secret, otpauthUri: totp.otpauthUri(secret, phone) };
    });
  }

  /**
   * Confirms enrolment (first code) or verifies the second factor for this session. Wrong codes count per person
   * (across sessions) in their own transaction; reaching the limit locks the factor and ends every session.
   */
  async verifyMfa(actor: Actor, meta: RequestMeta, code: string) {
    const maxFailures = await this.settings.value<number>('identity.mfa.max_failures');
    const lockMinutes = await this.settings.value<number>('identity.mfa.lock_minutes');
    const outcome = await this.db.tx(async (client) => {
      const factor = (await client.query(
        `select secret_encrypted, confirmed_at, last_used_step, failed_attempts, locked_until > now() as locked from identity.totp_factors where person_id = $1 for update`,
        [actor.personId],
      )).rows[0];
      if (!factor) throw badRequest('Set up an authenticator first.');
      if (factor.locked) throw tooMany('Too many wrong authenticator codes. Try again later or ask an administrator.');
      const step = totp.verify(totp.decrypt(this.key(), factor.secret_encrypted), code);
      if (step === null || (factor.last_used_step !== null && step <= Number(factor.last_used_step))) {
        const failures = factor.failed_attempts + 1;
        const lock = failures >= maxFailures;
        await client.query(
          `update identity.totp_factors set failed_attempts = $2, locked_until = case when $3 then now() + make_interval(mins => $4) else locked_until end where person_id = $1`,
          [actor.personId, lock ? 0 : failures, lock, lockMinutes],
        );
        if (lock) {
          await client.query(`update identity.sessions set revoked_at = now() where person_id = $1 and revoked_at is null`, [actor.personId]);
          await this.audit.write(client, actor, meta, { action: 'identity.mfa.locked', subjectType: 'identity.person', subjectId: actor.personId, detail: { failures } });
        }
        return { ok: false as const, lock };
      }
      await client.query(`update identity.totp_factors set last_used_step = $2, failed_attempts = 0, confirmed_at = coalesce(confirmed_at, now()) where person_id = $1`, [actor.personId, step]);
      await client.query(`update identity.sessions set mfa_verified = true where id = $1`, [actor.sessionId]);
      await this.audit.write(client, actor, meta, {
        action: factor.confirmed_at ? 'identity.mfa.verified' : 'identity.mfa.enrolled', subjectType: 'identity.person', subjectId: actor.personId, detail: {},
      });
      return { ok: true as const, lock: false };
    });
    if (outcome.lock) throw tooMany('Too many wrong authenticator codes. You have been logged out; try again later.');
    if (!outcome.ok) throw unauthorised('The authenticator code is wrong or was already used.');
    return { verified: true };
  }

  /** A login code issued from the server command line (break-glass), for when no SMS provider is connected. */
  async issueCodeFromServer(phone: string): Promise<{ code: string; expiresInSeconds: number }> {
    if (!(await this.loginMethods()).phoneCode) throw badRequest('Login with a mobile code is switched off (setting identity.login.phone_code_enabled). Log in with your user ID; set it with: admin set-login PHONE USER_ID');
    const ttl = await this.settings.value<number>('identity.otp.ttl_seconds');
    return this.db.tx(async (client) => {
      const person = (await client.query(`select id, status from identity.persons where phone = $1`, [phone])).rows[0];
      if (!person || person.status !== 'active') throw badRequest('No active person with that phone number.');
      const id = uuidv7();
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      await client.query(
        `insert into identity.otp_challenges (id, phone, code_hash, expires_at) values ($1, $2, $3, now() + make_interval(secs => $4))`,
        [id, phone, this.codeHash(id, code), ttl],
      );
      await this.audit.write(client, { system: 'system:cli' }, { requestId: `cli-${process.pid}` }, {
        action: 'identity.login_code.issued_on_server', subjectType: 'identity.person', subjectId: person.id, detail: { breakGlass: true },
      });
      return { code, expiresInSeconds: ttl };
    });
  }

  /** Administrators reset a lost authenticator; the person enrols again at next login. */
  /** Recovery of someone who holds a role waits for a second person, unless the owner switched that off (a risky setting). */
  private async recoveryNeedsSecondPerson(client: PoolClient, personId: string) {
    if (!(await this.settings.value<boolean>('identity.recovery.second_person_required', null, client))) return false;
    return (await this.access.assignmentsOf(personId, client)).length > 0;
  }

  /** Removes someone's authenticator. For a person who holds a role this waits for a second person (see adminSetCredentials). */
  async resetMfa(actor: Actor, meta: RequestMeta, personId: string) {
    if (!this.access.can(actor, 'identity:people:manage', { path: [] })) throw forbidden();
    if (personId === actor.personId) throw badRequest('Another administrator must reset your authenticator.');
    return this.db.tx(async (client) => {
      const person = (await client.query(`select name from identity.persons where id = $1`, [personId])).rows[0];
      if (!person) throw badRequest('No such person.');
      if (await this.recoveryNeedsSecondPerson(client, personId)) {
        return this.approvals.create(client, actor, meta, {
          kind: 'identity.mfa.reset', summary: `Remove ${person.name}'s authenticator`,
          payload: { personId }, scopeNodeId: null, requiredPermission: 'identity:people:manage',
        });
      }
      return this.removeAuthenticator(client, actor, meta, personId);
    });
  }

}
