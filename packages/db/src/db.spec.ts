/**
 * Tests for the migration runner. File checks always run; database checks run when GETITALL_TEST_DATABASE_URL
 * points to a disposable PostgreSQL database (CI provides one). Must never: point at a real database.
 */
import { strict as assert } from 'node:assert';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPool, libpqEnv, migrate, readMigrations, resetTestDatabase, shellExports, uuidv7 } from './index';

const databaseUrl = process.env.GETITALL_TEST_DATABASE_URL;

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'getitall-migrations-'));
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
  return dir;
}

test('migration files must be NNN_words.sql with unique numbers', () => {
  assert.equal(readMigrations(folder({ '002_b.sql': 'select 2', '001_a.sql': 'select 1' }))[0].name, '001_a.sql');
  assert.throws(() => readMigrations(folder({ '1-a.sql': '' })), /NNN_words/);
  assert.throws(() => readMigrations(folder({ '001_a.sql': '', '001_b.sql': '' })), /used twice/);
});

test('the repository migrations are well formed', () => {
  const migrations = readMigrations(join(__dirname, '..', '..', '..', 'db', 'migrations'));
  assert.ok(migrations.length >= 1);
});

test('migrations apply once, in order, and an edited migration is refused', { skip: !databaseUrl && 'GETITALL_TEST_DATABASE_URL not set' }, async () => {
  const pool = createPool(databaseUrl!, 'getitall-test');
  try {
    await resetTestDatabase(pool);
    const dir = folder({ '001_a.sql': 'create table a (id int)', '002_b.sql': 'create table b (id int)' });
    assert.deepEqual((await migrate(pool, dir)).applied, ['001_a.sql', '002_b.sql']);
    assert.deepEqual(await migrate(pool, dir), { applied: [], alreadyApplied: 2 });
    writeFileSync(join(dir, '002_b.sql'), 'create table b (id bigint)');
    await assert.rejects(migrate(pool, dir), /edited after it was applied/);

    const broken = folder({ '001_a.sql': 'create table a (id int)', '002_b.sql': 'create table b (id int)', '003_c.sql': 'create table nope (' });
    await assert.rejects(migrate(pool, broken), /003_c.sql failed/);
    const { rows } = await pool.query('select count(*)::int as n from schema_migrations');
    assert.equal(rows[0].n, 2, 'a failed migration leaves nothing behind');

    await resetTestDatabase(pool);
    const real = join(__dirname, '..', '..', '..', 'db', 'migrations');
    const result = await migrate(pool, real);
    assert.ok(result.applied.includes('001_platform_foundation.sql'));
  } finally {
    await pool.end();
  }
});

test('uuidv7 is version 7, variant 10 and sorts by time', () => {
  const a = uuidv7(1_700_000_000_000);
  const b = uuidv7(1_700_000_000_001);
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.ok(a < b);
});

test('server-major prints the PostgreSQL major version (the deploy picks pg_dump with it)', { skip: !databaseUrl && 'GETITALL_TEST_DATABASE_URL not set' }, async () => {
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, [join(__dirname, 'cli.js'), 'server-major'], { env: { ...process.env, DATABASE_URL: databaseUrl }, encoding: 'utf8' });
  assert.match(out.trim(), /^1[4-9]$|^[2-9][0-9]$/);
});

test('libpq-env hands pg_dump the same connection the application uses, even with "@" in the password', async () => {
  assert.deepEqual(libpqEnv('postgresql://getitall:abc@8888@127.0.0.1:5435/getitall'),
    { PGHOST: '127.0.0.1', PGPORT: '5435', PGUSER: 'getitall', PGPASSWORD: 'abc@8888', PGDATABASE: 'getitall' });
  assert.equal(libpqEnv('postgresql://u:p%40ss%2Fx@db.example:5432/app?sslmode=require').PGPASSWORD, 'p@ss/x');
  assert.equal(libpqEnv('postgresql://u:p@db.example/app?sslmode=require').PGSSLMODE, 'require');
  const { execFileSync } = await import('node:child_process');
  const tricky = `it's $HOME \`x\` "q" @#!`;
  const script = `${shellExports({ PGPASSWORD: tricky })}\nprintf %s "$PGPASSWORD"`;
  assert.equal(execFileSync('bash', ['-c', script], { encoding: 'utf8' }), tricky, 'no value is interpreted by the shell');
  const out = execFileSync(process.execPath, [join(__dirname, 'cli.js'), 'libpq-env'], { env: { ...process.env, DATABASE_URL: 'postgresql://getitall:abc@8888@127.0.0.1:5435/getitall' }, encoding: 'utf8' });
  assert.match(out, /^export PGHOST='127\.0\.0\.1'$/m);
  assert.match(out, /^export PGPASSWORD='abc@8888'$/m);
});
