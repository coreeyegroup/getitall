/**
 * Server administration command line (`bash ./getitall platform admin ...`): break-glass actions for the server owner.
 *
 * Why it exists: the very first owner cannot be approved by a second person who does not exist yet, and an owner who
 *   loses their phone or authenticator must not be locked out for good. Shell access to the server is the trust
 *   anchor for these few actions; every one is audited as "system:cli" and marked break-glass.
 * Purpose: bootstrap-owner (only while no active owner exists), grant (role to a person, optional scope), staff
 *   (list people holding roles), setting (show or change a setting at once), set-login (user ID and password; the password comes on standard input), reset-mfa, login-code (prints a code
 *   on this terminal only, never to a log).
 * Must never: run over HTTP, print one-time codes or tokens, or bootstrap a second owner silently.
 * Dependencies: app.module services, @getitall/env. Consumers: release bin/admin wrapper (scripts/deploy.sh).
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { loadEnv, loadRelease } from '@getitall/env';
import { AppModule } from './app.module';
import { DbService } from './core/db.service';
import { normalisePhone } from './core/validate';
import { AuditService } from './audit/audit.service';
import { IdentityService } from './identity/identity.service';
import { AuthService } from './identity/auth.service';
import { SettingsService } from './settings/settings.service';
import { settingDefinition } from './settings/registry';

const USAGE = `Usage:
  admin bootstrap-owner "Full Name" PHONE     first owner (only while there is none)
  admin grant PHONE ROLE_CODE [NODE_ID]       give a role (break-glass; normally use the console with approval)
  admin staff                                  list people holding roles
  admin set-login PHONE USER_ID                set a user ID and password (password read from standard input;
                                               use bash ./getitall platform admin set-login, which asks twice)
  admin reset-mfa PHONE                        remove a lost authenticator (the person enrols again)
  admin login-code PHONE                       print a login code here (until an SMS provider is connected)
  admin setting KEY [VALUE [PLACE_ID]]         show a setting, or change it at once (break-glass, audited; for
                                               risky settings while there is no second administrator)`;

const meta = { requestId: `cli-${process.pid}` };
const actor = { system: 'system:cli' };

async function main(args: string[]): Promise<number> {
  const [command, ...rest] = args;
  if (!command || command === 'help' || command === '--help') { console.log(USAGE); return command ? 0 : 2; }
  const app = await NestFactory.createApplicationContext(AppModule.forRoot(loadEnv(), loadRelease()), { logger: ['error'] });
  // Every branch awaits its work: returning a bare promise would let `finally` close the pool underneath it.
  try {
    const db = app.get(DbService);
    const ready = (await db.pool.query(`select to_regclass('identity.persons') is not null as ok`)).rows[0].ok;
    if (!ready) throw new Error('The database has no platform tables yet. Run "bash ./getitall platform update" first (it applies the migrations).');
    const identity = app.get(IdentityService);
    const audit = app.get(AuditService);
    const phoneOf = (raw: string | undefined) => {
      const phone = raw ? normalisePhone(raw) : undefined;
      if (!phone) throw new Error('Give a mobile number such as 9876543210 or +919876543210.');
      return phone;
    };

    if (command === 'bootstrap-owner') {
      const [name, rawPhone] = rest;
      if (!name || rest.length !== 2) throw new Error(USAGE);
      const phone = phoneOf(rawPhone);
      return await db.tx(async (client) => {
        await client.query(`lock table identity.role_assignments in share row exclusive mode`);
        const owners = (await client.query(
          `select count(*)::int as n from identity.role_assignments a join identity.roles r on r.id = a.role_id where r.code = 'owner' and a.status = 'active'`,
        )).rows[0].n;
        if (owners > 0) throw new Error('An owner already exists. Use the console (with approval) or "admin grant" for further people.');
        let person = (await client.query(`select id from identity.persons where phone = $1`, [phone])).rows[0];
        if (!person) person = await identity.createPerson(actor, meta, { name, phone }, client);
        const role = (await client.query(`select id from identity.roles where code = 'owner'`)).rows[0];
        await identity.insertAssignment(client, actor, meta, { personId: person.id, roleId: role.id, scopeNodeId: null, breakGlass: true });
        console.log(`Owner ${name} (${phone}) created. Next: bash ./getitall platform admin set-login ${rawPhone} YOUR_USER_ID`);
        return 0;
      });
    }

    if (command === 'grant') {
      const [rawPhone, roleCode, nodeId] = rest;
      if (!roleCode || rest.length > 3) throw new Error(USAGE);
      const phone = phoneOf(rawPhone);
      return await db.tx(async (client) => {
        const person = (await client.query(`select id, name from identity.persons where phone = $1`, [phone])).rows[0];
        if (!person) throw new Error('No person with that phone number. Add them in the console first.');
        const role = (await client.query(`select id from identity.roles where code = $1 and status = 'active'`, [roleCode])).rows[0];
        if (!role) throw new Error(`No active role ${roleCode}.`);
        if (nodeId && !(await client.query(`select 1 from geography.nodes where id = $1`, [nodeId])).rows.length) throw new Error('No geography node with that ID.');
        await identity.insertAssignment(client, actor, meta, { personId: person.id, roleId: role.id, scopeNodeId: nodeId ?? null, breakGlass: true });
        console.log(`${person.name} now holds ${roleCode}${nodeId ? ` in ${nodeId}` : ' platform-wide'} (recorded as break-glass in the audit log).`);
        return 0;
      });
    }

    if (command === 'staff') {
      const { rows } = await db.pool.query(
        `select p.name, p.phone, p.status, r.code as role, coalesce(n.name, 'platform') as scope, coalesce(c.login_id, '(no user ID)') as login
           from identity.role_assignments a join identity.persons p on p.id = a.person_id join identity.roles r on r.id = a.role_id
           left join geography.nodes n on n.id = a.scope_node_id left join identity.password_credentials c on c.person_id = p.id
          where a.status = 'active' order by p.name, r.code`,
      );
      for (const row of rows) console.log(`${row.name}\t${row.login}\t${row.phone}\t${row.status}\t${row.role}\t${row.scope}`);
      if (!rows.length) console.log('Nobody holds a role yet. Run: admin bootstrap-owner "Full Name" PHONE');
      return 0;
    }

    if (command === 'reset-mfa') {
      const phone = phoneOf(rest[0]);
      return await db.tx(async (client) => {
        const person = (await client.query(`select id, name from identity.persons where phone = $1`, [phone])).rows[0];
        if (!person) throw new Error('No person with that phone number.');
        await client.query(`delete from identity.totp_factors where person_id = $1`, [person.id]);
        await client.query(`update identity.sessions set revoked_at = now() where person_id = $1 and revoked_at is null`, [person.id]);
        await audit.write(client, actor, meta, { action: 'identity.mfa.reset', subjectType: 'identity.person', subjectId: person.id, detail: { breakGlass: true } });
        console.log(`Authenticator removed for ${person.name}; they set it up again at next login.`);
        return 0;
      });
    }

    if (command === 'set-login') {
      const [rawPhone, loginId] = rest;
      if (!loginId || rest.length !== 2) throw new Error(USAGE);
      const phone = phoneOf(rawPhone);
      const person = (await db.pool.query(`select id, name from identity.persons where phone = $1`, [phone])).rows[0];
      if (!person) throw new Error('No person with that phone number. Add them in the console first.');
      const password = await readPassword();
      try {
        const set = await app.get(AuthService).setCredentials(actor, meta, person.id, loginId, password, { mustChange: false });
        console.log(`${person.name} can now log in with user ID ${set.loginId} and that password (recorded in the audit log).`);
      } catch (error) {
        const problems = (error as { fieldErrors?: Array<{ field: string; message: string }> }).fieldErrors;
        if (problems?.length) throw new Error(problems.map((p) => `${p.field === 'loginId' ? 'User ID' : 'Password'} ${p.message}.`).join('\n'));
        throw error;
      }
      return 0;
    }

    if (command === 'setting') {
      const [key, raw, placeId] = rest;
      if (!key || rest.length > 3) throw new Error(USAGE);
      const settings = app.get(SettingsService);
      const def = settingDefinition(key);
      if (!def) throw new Error(`No setting ${key}. Settings are listed in the console under Settings.`);
      if (raw === undefined) {
        console.log(`${def.label} (${key}) = ${JSON.stringify(await settings.value(key))}  [default ${JSON.stringify(def.default)}${def.risky ? ', risky' : ''}]`);
        return 0;
      }
      // Booleans and numbers are typed as JSON (true, 5); anything else is taken as text.
      let value: unknown = raw;
      if (def.type !== 'string') { try { value = JSON.parse(raw); } catch { value = raw; } }
      try {
        await settings.changeFromServer(meta, { key, scopeNodeId: placeId ?? null, value });
      } catch (error) {
        const detail = (error as { getResponse?: () => { detail?: string } }).getResponse?.().detail;
        throw new Error(detail ?? String(error));
      }
      console.log(`${def.label} is now ${JSON.stringify(value)}${placeId ? ` at ${placeId}` : ' for the whole platform'} (recorded in the audit log as break-glass).`);
      return 0;
    }

    if (command === 'login-code') {
      const issued = await app.get(AuthService).issueCodeFromServer(phoneOf(rest[0]));
      console.log(`Login code ${issued.code} (valid ${Math.round(issued.expiresInSeconds / 60)} minutes, once). Recorded in the audit log.`);
      return 0;
    }

    throw new Error(USAGE);
  } finally {
    await app.close();
  }
}

/** The password arrives on standard input (one line) so it never appears in the process list or shell history. */
async function readPassword(): Promise<string> {
  if (process.stdin.isTTY) throw new Error('Run it as: bash ./getitall platform admin set-login PHONE USER_ID (it asks for the password).');
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const password = Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  if (!password) throw new Error('No password given.');
  return password;
}

// exitCode, not exit(): output written to a pipe must be flushed before the process ends.
main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (error: Error & { getResponse?: () => unknown }) => {
    // API errors carry their human message in the problem detail.
    const detail = (error.getResponse?.() as { detail?: string } | undefined)?.detail;
    console.error(detail ?? error.message);
    process.exitCode = 1;
  },
);
