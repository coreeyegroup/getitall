/**
 * Identity module (login): phone one-time codes, sessions and the staff second factor.
 *
 * Why it exists: customers, partners and staff log in with their phone; staff additionally confirm an authenticator
 *   code; sessions must be revocable at once when someone leaves (requirements, joiner-mover-leaver).
 * Purpose: request and verify login codes with lifetimes, attempt and request limits from settings; create opaque
 *   session tokens (only their SHA-256 is stored); enrol, confirm and verify TOTP; resolve a token to an Actor.
 * Must never: reveal whether a phone number has an account, store codes or tokens in clear, accept a reused TOTP
 *   code, or let a disabled person keep a session.
 * Dependencies: core (db, access, errors, validate), settings, messaging, audit, totp, @getitall/env.
 *   Consumers: auth.controller, auth guard.
 */
import { Inject, Injectable } from '@nestjs/common';
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { uuidv7 } from '@getitall/db';
import type { RuntimeEnv } from '@getitall/env';
import { RUNTIME_ENV } from '../tokens';
import type { Actor, RequestMeta } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService } from '../core/db.service';
import { badRequest, conflict, forbidden, tooMany, unauthorised, unavailable } from '../core/errors';
import { maskPhone } from '../core/validate';
import { AuditService } from '../audit/audit.service';
import { MessagingService } from '../messaging/messaging.service';
import { SettingsService } from '../settings/settings.service';
import * as totp from './totp';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

@Injectable()
export class AuthService {
  constructor(
    @Inject(RUNTIME_ENV) private readonly env: RuntimeEnv,
    private readonly db: DbService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
  ) {}

  private key(): Buffer {
    if (!this.env.secretKey) throw unavailable('GETITALL_SECRET_KEY is not configured on this server.');
    return this.env.secretKey;
  }

  private codeHash(challengeId: string, code: string): string {
    return createHmac('sha256', this.key()).update(`${challengeId}:${code}`).digest('hex');
  }

  /** Sends a login code. Same answer whether or not the number has an account. */
  async requestCode(phone: string, meta: RequestMeta): Promise<{ sent: true; expiresInSeconds: number }> {
    this.key();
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
        action: 'identity.session.created', subjectType: 'identity.person', subjectId: person.id, detail: { sessionId },
      });
      const mfa = await this.mfaState(client, person.id, isStaff);
      return { ok: true as const, token, expiresAt: rows[0].expires_at, person: { id: person.id, name: person.name }, mfa };
    });
  }

  private async mfaState(db: import('pg').PoolClient | import('pg').Pool, personId: string, isStaff: boolean) {
    const required = isStaff && (await this.settings.value<boolean>('identity.staff_mfa_required', null, db));
    const factor = (await db.query(`select confirmed_at from identity.totp_factors where person_id = $1`, [personId])).rows[0];
    return { required, enrolled: !!factor?.confirmed_at };
  }

  /** Resolves a bearer token to the actor, or null when it is unknown, expired, revoked or the person is disabled. */
  async actorFor(token: string): Promise<Actor | null> {
    const { rows } = await this.db.pool.query(
      `update identity.sessions s set last_seen_at = now() from identity.persons p
        where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now() and p.id = s.person_id and p.status = 'active'
        returning s.id, s.person_id, s.mfa_verified, p.name`,
      [sha256(token)],
    );
    if (!rows.length) return null;
    const assignments = await this.access.assignmentsOf(rows[0].person_id);
    return { personId: rows[0].person_id, name: rows[0].name, sessionId: rows[0].id, assignments, isStaff: assignments.some((a) => !a.organisationId), mfaVerified: rows[0].mfa_verified };
  }

  async staffMfaRequired(): Promise<boolean> {
    return this.settings.value<boolean>('identity.staff_mfa_required');
  }

  async me(actor: Actor) {
    const mfa = await this.mfaState(this.db.pool, actor.personId, actor.isStaff);
    return {
      person: { id: actor.personId, name: actor.name },
      staff: actor.isStaff,
      mfa: { ...mfa, verified: actor.mfaVerified },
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
  async resetMfa(actor: Actor, meta: RequestMeta, personId: string) {
    if (!this.access.can(actor, 'identity:people:manage', { path: [] })) throw forbidden();
    if (personId === actor.personId) throw badRequest('Another administrator must reset your authenticator.');
    return this.db.tx(async (client) => {
      await client.query(`delete from identity.totp_factors where person_id = $1`, [personId]);
      await client.query(`update identity.sessions set revoked_at = now() where person_id = $1 and revoked_at is null`, [personId]);
      await this.audit.write(client, actor, meta, { action: 'identity.mfa.reset', subjectType: 'identity.person', subjectId: personId, detail: {} });
      return { reset: true };
    });
  }
}
