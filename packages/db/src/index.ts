/**
 * @getitall/db · PostgreSQL connection and the migration runner for the new platform.
 *
 * Why it exists: every module stores its data in one PostgreSQL database (the source of truth). Schema changes must
 *   be applied in order, once, by one process at a time, and must never be edited after they reach main.
 * Purpose: open a connection pool; check the database is reachable; apply db/migrations/NNN_words.sql in number
 *   order, each in its own transaction, under an advisory lock, recording a SHA-256 checksum so an edited file is
 *   refused instead of silently skipped.
 * Must never: roll a migration back automatically, drop or rewrite data, or log the database password. Migrations
 *   are additive so the previous release still runs on the new schema (AGENTS.md section 4).
 * Dependencies: pg, node:crypto, node:fs. Consumers: apps/api (health), apps/worker, cli.ts, scripts/deploy.sh.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { parse as parseConnectionString } from 'pg-connection-string';

export const MIGRATION_PATTERN = /^(\d{3})_[a-z0-9_]+\.sql$/;
/** Arbitrary constant: one migration run at a time across every server sharing the database. */
const LOCK_KEY = 44_181_803;

export function createPool(databaseUrl: string, applicationName: string): Pool {
  return new Pool({ connectionString: databaseUrl, application_name: applicationName, max: 10, connectionTimeoutMillis: 5000 });
}

export async function ping(pool: Pool): Promise<void> {
  await pool.query('select 1');
}

export interface Migration {
  readonly number: number;
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}

export function readMigrations(dir: string): Migration[] {
  const files = readdirSync(dir).filter((file) => file.endsWith('.sql')).sort();
  const seen = new Set<number>();
  return files.map((name) => {
    const match = MIGRATION_PATTERN.exec(name);
    if (!match) throw new Error(`${name} is not named NNN_words.sql`);
    const number = Number(match[1]);
    if (seen.has(number)) throw new Error(`migration number ${match[1]} is used twice`);
    seen.add(number);
    const sql = readFileSync(join(dir, name), 'utf8');
    return { number, name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
  });
}

export interface MigrationResult {
  readonly applied: string[];
  readonly alreadyApplied: number;
}

async function ensureTable(client: PoolClient): Promise<void> {
  await client.query(`create table if not exists schema_migrations (
    number integer primary key,
    name text not null,
    checksum text not null,
    applied_at timestamptz not null default now()
  )`);
}

export async function migrate(pool: Pool, dir: string, log: (line: string) => void = () => {}): Promise<MigrationResult> {
  const migrations = readMigrations(dir);
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [LOCK_KEY]);
    await ensureTable(client);
    const { rows } = await client.query<{ number: number; name: string; checksum: string }>('select number, name, checksum from schema_migrations');
    const done = new Map(rows.map((row) => [row.number, row]));
    for (const row of rows) {
      const file = migrations.find((m) => m.number === row.number);
      if (!file) throw new Error(`migration ${row.name} is applied in the database but missing from this release`);
      if (file.checksum !== row.checksum) throw new Error(`migration ${row.name} was edited after it was applied; add a new migration instead`);
    }
    const applied: string[] = [];
    for (const migration of migrations) {
      if (done.has(migration.number)) continue;
      log(`applying ${migration.name}`);
      await client.query('begin');
      try {
        await client.query(migration.sql);
        await client.query('insert into schema_migrations (number, name, checksum) values ($1, $2, $3)', [migration.number, migration.name, migration.checksum]);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw new Error(`migration ${migration.name} failed: ${(error as Error).message}`);
      }
      applied.push(migration.name);
    }
    return { applied, alreadyApplied: done.size };
  } finally {
    await client.query('select pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => undefined);
    client.release();
  }
}

/** Notes which release ran against the database (table from migration 001), for audits and rollback decisions. */
export async function recordRelease(pool: Pool, release: { version: string; revision: string }, environment: string): Promise<void> {
  await pool.query('insert into platform_release_log (version, revision, environment) values ($1, $2, $3)', [release.version, release.revision, environment]);
}

/** UUID version 7 (RFC 9562): 48-bit Unix time in milliseconds, then random bits; sorts by creation time. */
export function uuidv7(now: number = Date.now()): string {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(now, 0, 6);
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Runs fn inside one transaction; commits on success, rolls back on any error. */
export async function transaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Module schemas created by the migrations; used by tests to start from an empty database. Never call in production. */
/**
 * The libpq environment (PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE, PGSSLMODE …) for a DATABASE_URL, parsed
 * exactly as the application's driver parses it. PostgreSQL's own tools (pg_dump, pg_restore, psql) stop at the
 * first "@" of a password that is not percent-encoded, while the driver accepts it; handing them the parts instead of
 * the URL makes both agree.
 */
export function libpqEnv(databaseUrl: string): Record<string, string> {
  const parsed = parseConnectionString(databaseUrl) as Record<string, unknown>;
  const map: Record<string, string> = {
    host: 'PGHOST', port: 'PGPORT', user: 'PGUSER', password: 'PGPASSWORD', database: 'PGDATABASE',
    sslmode: 'PGSSLMODE', sslrootcert: 'PGSSLROOTCERT', sslcert: 'PGSSLCERT', sslkey: 'PGSSLKEY',
    application_name: 'PGAPPNAME', options: 'PGOPTIONS', connect_timeout: 'PGCONNECT_TIMEOUT',
  };
  const out: Record<string, string> = {};
  for (const [key, name] of Object.entries(map)) {
    const value = parsed[key];
    if (typeof value === 'string' && value !== '') out[name] = value;
  }
  return out;
}

/** `export NAME='value'` lines that a POSIX shell can eval without any value being interpreted. */
export function shellExports(vars: Record<string, string>): string {
  return Object.entries(vars).map(([name, value]) => `export ${name}='${value.replace(/'/g, `'\\''`)}'`).join('\n');
}

export const MODULE_SCHEMAS = ['audit', 'geography', 'identity', 'approvals', 'settings', 'notifications', 'catalogue', 'accounts', 'pricing', 'partners', 'academy', 'imports', 'inventory', 'cart', 'orders', 'payments', 'fulfilment', 'invoicing', 'jobs', 'conversations'] as const;

export async function resetTestDatabase(pool: Pool): Promise<void> {
  const { rows } = await pool.query<{ db: string }>('select current_database() as db');
  if (!/test/.test(rows[0].db)) throw new Error(`refusing to reset database ${rows[0].db}: its name must contain "test"`);
  await pool.query(`drop schema if exists ${MODULE_SCHEMAS.join(', ')} cascade; drop schema public cascade; create schema public`);
}
