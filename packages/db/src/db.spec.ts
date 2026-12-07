/**
 * Tests for the migration runner. File checks always run; database checks run when GETITALL_TEST_DATABASE_URL
 * points to a disposable PostgreSQL database (CI provides one). Must never: point at a real database.
 */
import { strict as assert } from 'node:assert';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPool, migrate, readMigrations } from './index';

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
    await pool.query('drop schema public cascade; create schema public');
    const dir = folder({ '001_a.sql': 'create table a (id int)', '002_b.sql': 'create table b (id int)' });
    assert.deepEqual((await migrate(pool, dir)).applied, ['001_a.sql', '002_b.sql']);
    assert.deepEqual(await migrate(pool, dir), { applied: [], alreadyApplied: 2 });
    writeFileSync(join(dir, '002_b.sql'), 'create table b (id bigint)');
    await assert.rejects(migrate(pool, dir), /edited after it was applied/);

    const broken = folder({ '001_a.sql': 'create table a (id int)', '002_b.sql': 'create table b (id int)', '003_c.sql': 'create table nope (' });
    await assert.rejects(migrate(pool, broken), /003_c.sql failed/);
    const { rows } = await pool.query('select count(*)::int as n from schema_migrations');
    assert.equal(rows[0].n, 2, 'a failed migration leaves nothing behind');

    await pool.query('drop schema public cascade; create schema public');
    const real = join(__dirname, '..', '..', '..', 'db', 'migrations');
    const result = await migrate(pool, real);
    assert.ok(result.applied.includes('001_platform_foundation.sql'));
  } finally {
    await pool.end();
  }
});
