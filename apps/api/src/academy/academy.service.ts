/**
 * Academy module: training modules and short tests per skill, attempts, and the skills each person holds.
 *
 * Why it exists: "academy basics: training modules and short tests per skill; passing grants the skill a service
 *   needs", and "a professional without the skill cannot be offered for the service; after passing the academy test
 *   they can" (Phase 2 specification, "Partner workspace" and the exit test).
 * Purpose: trainers write modules and tests (questions with options, a pass mark); a person takes a test and passes
 *   or fails it (answers are marked on the server; the right answers never leave it to the person taking the test);
 *   a pass grants the skill; a trainer can grant a skill by hand with a note (for example a recognised certificate)
 *   or revoke one with a reason; other modules ask which skills people hold (`skillsHeld`).
 * Must never: show a test's answers to someone taking it, grant a skill without a pass or a trainer, or let a failed
 *   attempt be retried before the wait in the settings.
 * Dependencies: core (db, access, errors), audit, settings. Consumers: academy.controller, partners (skill gating).
 */
import { Injectable } from '@nestjs/common';
import { uuidv7 } from '@getitall/db';
import { PLATFORM } from '@getitall/permissions';
import type { Actor, RequestMeta } from '../core/actor';
import { AccessService } from '../core/access.service';
import { DbService, type Db } from '../core/db.service';
import { badRequest, conflict, forbidden, notFound, stale, tooMany } from '../core/errors';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';

export interface Question { text: string; options: string[]; answer: number }
export interface TestInput { skillId: string; title: string; questions: Question[]; passMarkPct?: number }
export interface ModuleInput { skillId: string; title: string; body?: string; videoUrl?: string | null; sortOrder?: number }

/** Marks answers against the questions; returns the score in whole percent (rounded down). */
export function mark(questions: readonly Question[], answers: readonly number[]): number {
  const right = questions.filter((q, i) => answers[i] === q.answer).length;
  return questions.length ? Math.floor((right * 100) / questions.length) : 0;
}

export function questionProblems(questions: readonly Question[]): string[] {
  const problems: string[] = [];
  if (!questions.length || questions.length > 100) problems.push('A test has 1 to 100 questions.');
  questions.forEach((q, i) => {
    if (!q.text?.trim()) problems.push(`Question ${i + 1} has no text.`);
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 8) problems.push(`Question ${i + 1} needs 2 to 8 options.`);
    else if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer >= q.options.length) problems.push(`Question ${i + 1}: the right answer must be one of its options.`);
  });
  return problems;
}

@Injectable()
export class AcademyService {
  constructor(
    private readonly db: DbService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  private canRead(actor: Actor) { return this.access.holdsAnywhere(actor, 'academy:read'); }
  private requireManage(actor: Actor) { if (!this.access.can(actor, 'academy:manage', PLATFORM)) throw forbidden(); }

  /** Every active skill with its modules and tests (answers left out). Open to anyone logged in: it is the course list. */
  async catalogue() {
    const [skills, modules, tests] = await Promise.all([
      this.db.pool.query(`select id, code, name, description from catalogue.skills where status = 'active' order by name`),
      this.db.pool.query(`select id, skill_id as "skillId", title, body, video_url as "videoUrl", sort_order as "sortOrder", status, version from academy.modules where status = 'active' order by sort_order, title`),
      this.db.pool.query(`select id, skill_id as "skillId", title, jsonb_array_length(questions) as "questionCount", pass_mark_pct as "passMarkPct", status, version from academy.tests where status = 'active' order by title`),
    ]);
    return { data: skills.rows.map((s) => ({ ...s, modules: modules.rows.filter((m) => m.skillId === s.id), tests: tests.rows.filter((t) => t.skillId === s.id) })) };
  }

  /** A test to take: questions and options, never the answers. Trainers also get the answers. */
  async getTest(actor: Actor, id: string) {
    const test = (await this.db.pool.query(`select t.id, t.skill_id as "skillId", s.name as "skillName", t.title, t.questions, t.pass_mark_pct as "passMarkPct", t.status, t.version
                                              from academy.tests t join catalogue.skills s on s.id = t.skill_id where t.id = $1`, [id])).rows[0];
    if (!test) throw notFound('Test');
    const trainer = this.access.can(actor, 'academy:manage', PLATFORM);
    return { ...test, questions: (test.questions as Question[]).map((q) => (trainer ? q : { text: q.text, options: q.options })) };
  }

  async createModule(actor: Actor, meta: RequestMeta, input: ModuleInput) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      await this.activeSkill(client, input.skillId);
      const id = uuidv7();
      await client.query(`insert into academy.modules (id, skill_id, title, body, video_url, sort_order, created_by) values ($1, $2, $3, $4, $5, $6, $7)`,
        [id, input.skillId, input.title, input.body ?? '', input.videoUrl ?? null, input.sortOrder ?? 0, actor.personId]);
      await this.audit.write(client, actor, meta, { action: 'academy.module.created', subjectType: 'academy.module', subjectId: id, detail: { title: input.title, skillId: input.skillId } });
      return { id, ...input, status: 'active', version: 1 };
    });
  }

  async updateModule(actor: Actor, meta: RequestMeta, id: string, change: Partial<Omit<ModuleInput, 'skillId'>> & { version: number; status?: 'active' | 'retired' }) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      const row = (await client.query(`select version from academy.modules where id = $1 for update`, [id])).rows[0];
      if (!row) throw notFound('Module');
      if (row.version !== change.version) throw stale();
      await client.query(`update academy.modules set title = coalesce($2, title), body = coalesce($3, body), video_url = case when $4::boolean then $5 else video_url end,
                          sort_order = coalesce($6, sort_order), status = coalesce($7, status), version = version + 1, updated_at = now() where id = $1`,
        [id, change.title ?? null, change.body ?? null, change.videoUrl !== undefined, change.videoUrl ?? null, change.sortOrder ?? null, change.status ?? null]);
      await this.audit.write(client, actor, meta, { action: 'academy.module.changed', subjectType: 'academy.module', subjectId: id, detail: { ...change, body: undefined } });
      return { id, version: change.version + 1 };
    });
  }

  async createTest(actor: Actor, meta: RequestMeta, input: TestInput) {
    this.requireManage(actor);
    const problems = questionProblems(input.questions);
    if (problems.length) throw badRequest(problems.join(' '));
    return this.db.tx(async (client) => {
      await this.activeSkill(client, input.skillId);
      const id = uuidv7();
      await client.query(`insert into academy.tests (id, skill_id, title, questions, pass_mark_pct, created_by) values ($1, $2, $3, $4, $5, $6)`,
        [id, input.skillId, input.title, JSON.stringify(input.questions), input.passMarkPct ?? 80, actor.personId]);
      await this.audit.write(client, actor, meta, { action: 'academy.test.created', subjectType: 'academy.test', subjectId: id, detail: { title: input.title, skillId: input.skillId, questions: input.questions.length, passMarkPct: input.passMarkPct ?? 80 } });
      return { id, skillId: input.skillId, title: input.title, passMarkPct: input.passMarkPct ?? 80, status: 'active', version: 1 };
    });
  }

  async updateTest(actor: Actor, meta: RequestMeta, id: string, change: { version: number; title?: string; questions?: Question[]; passMarkPct?: number; status?: 'active' | 'retired' }) {
    this.requireManage(actor);
    if (change.questions) { const problems = questionProblems(change.questions); if (problems.length) throw badRequest(problems.join(' ')); }
    return this.db.tx(async (client) => {
      const row = (await client.query(`select version from academy.tests where id = $1 for update`, [id])).rows[0];
      if (!row) throw notFound('Test');
      if (row.version !== change.version) throw stale();
      await client.query(`update academy.tests set title = coalesce($2, title), questions = coalesce($3, questions), pass_mark_pct = coalesce($4, pass_mark_pct), status = coalesce($5, status),
                          version = version + 1, updated_at = now() where id = $1`,
        [id, change.title ?? null, change.questions ? JSON.stringify(change.questions) : null, change.passMarkPct ?? null, change.status ?? null]);
      await this.audit.write(client, actor, meta, { action: 'academy.test.changed', subjectType: 'academy.test', subjectId: id, detail: { title: change.title, questions: change.questions?.length, passMarkPct: change.passMarkPct, status: change.status } });
      return { id, version: change.version + 1 };
    });
  }

  /** The caller takes a test. A pass grants the skill to the caller. */
  async attempt(actor: Actor, meta: RequestMeta, testId: string, answers: number[]) {
    return this.db.tx(async (client) => {
      const test = (await client.query(`select t.id, t.skill_id, t.title, t.questions, t.pass_mark_pct, t.status, t.version, s.name as skill_name from academy.tests t join catalogue.skills s on s.id = t.skill_id where t.id = $1`, [testId])).rows[0];
      if (!test) throw notFound('Test');
      if (test.status !== 'active') throw badRequest('This test is retired.');
      const questions = test.questions as Question[];
      if (answers.length !== questions.length) throw badRequest(`Answer all ${questions.length} questions.`);
      await client.query(`select pg_advisory_xact_lock(hashtext($1))`, [`academy:${actor.personId}:${testId}`]);
      const wait = await this.settings.value<number>('academy.retake_wait_minutes', null, client);
      const lastFail = (await client.query(`select created_at from academy.attempts where test_id = $1 and person_id = $2 and not passed and created_at > now() - make_interval(mins => $3) order by created_at desc limit 1`,
        [testId, actor.personId, wait])).rows[0];
      if (lastFail) throw tooMany(`You can try this test again ${wait} minutes after your last attempt.`);
      const score = mark(questions, answers);
      const passed = score >= test.pass_mark_pct;
      const attemptId = uuidv7();
      await client.query(`insert into academy.attempts (id, test_id, test_version, person_id, answers, score_pct, passed) values ($1, $2, $3, $4, $5, $6, $7)`,
        [attemptId, testId, test.version, actor.personId, JSON.stringify(answers), score, passed]);
      let granted = false;
      if (passed) {
        const held = (await client.query(`select 1 from academy.skill_grants where person_id = $1 and skill_id = $2 and revoked_at is null and (expires_on is null or expires_on >= current_date)`, [actor.personId, test.skill_id])).rowCount;
        if (!held) {
          await client.query(`update academy.skill_grants set revoked_at = now(), revoke_reason = 'expired; renewed by a new pass' where person_id = $1 and skill_id = $2 and revoked_at is null`, [actor.personId, test.skill_id]);
          await client.query(`insert into academy.skill_grants (id, person_id, skill_id, source, attempt_id, granted_by) values ($1, $2, $3, 'test', $4, $2)`, [uuidv7(), actor.personId, test.skill_id, attemptId]);
          granted = true;
        }
      }
      await this.audit.write(client, actor, meta, { action: passed ? 'academy.test.passed' : 'academy.test.failed', subjectType: 'academy.test', subjectId: testId, detail: { title: test.title, score, passMarkPct: test.pass_mark_pct, skillGranted: granted ? test.skill_name : null } });
      return { attemptId, scorePct: score, passMarkPct: test.pass_mark_pct, passed, skillGranted: granted ? test.skill_name : null };
    });
  }

  async grant(actor: Actor, meta: RequestMeta, input: { personId: string; skillId: string; note: string; expiresOn?: string | null }) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      const skill = await this.activeSkill(client, input.skillId);
      const person = (await client.query(`select name from identity.persons where id = $1`, [input.personId])).rows[0];
      if (!person) throw notFound('Person');
      const id = uuidv7();
      await client.query(`insert into academy.skill_grants (id, person_id, skill_id, source, note, expires_on, granted_by) values ($1, $2, $3, 'trainer', $4, $5, $6)`,
        [id, input.personId, input.skillId, input.note, input.expiresOn ?? null, actor.personId])
        .catch((error: { code?: string }) => { throw error.code === '23505' ? conflict(`${person.name} already holds ${skill.name}.`) : error; });
      await this.audit.write(client, actor, meta, { action: 'academy.skill.granted', subjectType: 'academy.skill_grant', subjectId: id, detail: { person: person.name, skill: skill.name, note: input.note, expiresOn: input.expiresOn ?? null } });
      return { id, ...input, source: 'trainer' };
    });
  }

  async revoke(actor: Actor, meta: RequestMeta, grantId: string, reason: string) {
    this.requireManage(actor);
    return this.db.tx(async (client) => {
      const row = (await client.query(`select person_id, skill_id, revoked_at from academy.skill_grants where id = $1 for update`, [grantId])).rows[0];
      if (!row) throw notFound('Skill');
      if (row.revoked_at) return { id: grantId, revoked: true };
      await client.query(`update academy.skill_grants set revoked_at = now(), revoked_by = $2, revoke_reason = $3 where id = $1`, [grantId, actor.personId, reason]);
      await this.audit.write(client, actor, meta, { action: 'academy.skill.revoked', subjectType: 'academy.skill_grant', subjectId: grantId, detail: { personId: row.person_id, skillId: row.skill_id, reason } });
      return { id: grantId, revoked: true };
    });
  }

  /** Who holds which skill (trainers and readers), or one person's own skills and attempts (anyone, for themself). */
  async holders(actor: Actor, filter: { personId?: string; skillId?: string }) {
    const self = filter.personId === actor.personId;
    if (!self && !this.canRead(actor)) throw forbidden();
    const where: string[] = ['g.revoked_at is null'];
    const params: unknown[] = [];
    if (filter.personId) { params.push(filter.personId); where.push(`g.person_id = $${params.length}`); }
    if (filter.skillId) { params.push(filter.skillId); where.push(`g.skill_id = $${params.length}`); }
    const grants = (await this.db.pool.query(
      `select g.id, g.person_id as "personId", p.name as "personName", g.skill_id as "skillId", s.code as "skillCode", s.name as "skillName", g.source, g.note, g.expires_on::text as "expiresOn",
              (g.expires_on is not null and g.expires_on < current_date) as expired, g.granted_at as "grantedAt"
         from academy.skill_grants g join identity.persons p on p.id = g.person_id join catalogue.skills s on s.id = g.skill_id
        where ${where.join(' and ')} order by s.name, p.name limit 2000`, params)).rows;
    const attempts = filter.personId ? (await this.db.pool.query(
      `select a.id, a.test_id as "testId", t.title, a.score_pct as "scorePct", a.passed, a.created_at as "createdAt" from academy.attempts a join academy.tests t on t.id = a.test_id
        where a.person_id = $1 order by a.created_at desc limit 50`, [filter.personId])).rows : [];
    return { data: grants, attempts };
  }

  /** Active, unexpired skill codes held by each person (for skill gating). */
  async skillsHeld(db: Db, personIds: readonly string[]): Promise<Map<string, Set<string>>> {
    const map = new Map<string, Set<string>>();
    if (!personIds.length) return map;
    const rows = (await db.query(
      `select g.person_id as "personId", s.code from academy.skill_grants g join catalogue.skills s on s.id = g.skill_id
        where g.person_id = any($1::uuid[]) and g.revoked_at is null and (g.expires_on is null or g.expires_on >= current_date)`, [personIds])).rows;
    for (const r of rows) map.set(r.personId, (map.get(r.personId) ?? new Set()).add(r.code));
    return map;
  }

  private async activeSkill(db: Db, skillId: string) {
    const skill = (await db.query(`select name, status from catalogue.skills where id = $1`, [skillId])).rows[0];
    if (!skill) throw notFound('Skill');
    if (skill.status !== 'active') throw badRequest('The skill is retired.');
    return skill as { name: string };
  }
}
