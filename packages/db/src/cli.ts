/**
 * Database command line for deploys and developers: `node packages/db/dist/cli.js migrate|status`.
 *
 * Why it exists: scripts/deploy.sh must apply migrations before the new release starts, and stop the deploy if they
 *   fail, without starting the API.
 * Purpose: `migrate` applies pending migrations and records the release; `status` lists applied and pending ones;
 *   `server-major` prints the server's PostgreSQL major version (the deploy picks the matching pg_dump with it);
 *   `libpq-env` prints shell `export PG…=` lines for PostgreSQL's own tools (the deploy evals them for pg_dump, so a
 *   password with "@" or other special characters works the same as in the application).
 *   With no DATABASE_URL it says so and exits 0, so the Phase 0 hello-world release deploys before a database exists.
 * Must never: print the database password (except as `libpq-env` output that the deploy evals and never shows), or apply migrations outside the advisory lock in migrate().
 * Dependencies: @getitall/env, ./index. Consumers: scripts/deploy.sh, npm run migrate.
 */
import { join } from 'node:path';
import { loadEnv, loadRelease, redactUrl, releaseRoot } from '@getitall/env';
import { createPool, libpqEnv, migrate, readMigrations, recordRelease, shellExports } from './index';

async function main(command: string | undefined): Promise<number> {
  if (command !== 'migrate' && command !== 'status' && command !== 'server-major' && command !== 'libpq-env') {
    console.error('Usage: cli.js migrate|status|server-major|libpq-env');
    return 2;
  }
  const env = loadEnv();
  const root = releaseRoot();
  const dir = join(root, 'db', 'migrations');
  if (!env.databaseUrl) {
    console.log('No DATABASE_URL configured: nothing to migrate.');
    return 0;
  }
  if (command === 'libpq-env') {
    console.log(shellExports(libpqEnv(env.databaseUrl)));
    return 0;
  }
  const pool = createPool(env.databaseUrl, 'getitall-migrate');
  try {
    if (command === 'server-major') {
      const { rows } = await pool.query<{ v: string }>("select current_setting('server_version_num') as v");
      console.log(Math.floor(Number(rows[0].v) / 10000));
      return 0;
    }
    console.log(`Database: ${redactUrl(env.databaseUrl)}`);
    if (command === 'status') {
      const files = readMigrations(dir);
      const { rows } = await pool.query<{ number: number }>('select number from schema_migrations').catch(() => ({ rows: [] as { number: number }[] }));
      const applied = new Set(rows.map((row) => row.number));
      for (const file of files) console.log(`${applied.has(file.number) ? 'applied' : 'pending'}  ${file.name}`);
      return 0;
    }
    const result = await migrate(pool, dir, (line) => console.log(line));
    await recordRelease(pool, loadRelease(root), env.environment);
    console.log(`Migrations: ${result.applied.length} applied now, ${result.alreadyApplied} already applied.`);
    return 0;
  } finally {
    await pool.end();
  }
}

// exitCode, not exit(): output written to a pipe (the deploy reads server-major) must be flushed first.
main(process.argv[2]).then(
  (code) => { process.exitCode = code; },
  (error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  },
);
