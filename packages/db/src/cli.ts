/**
 * Database command line for deploys and developers: `node packages/db/dist/cli.js migrate|status`.
 *
 * Why it exists: scripts/deploy.sh must apply migrations before the new release starts, and stop the deploy if they
 *   fail, without starting the API.
 * Purpose: `migrate` applies pending migrations and records the release; `status` lists applied and pending ones.
 *   With no DATABASE_URL it says so and exits 0, so the Phase 0 hello-world release deploys before a database exists.
 * Must never: print the database password or apply migrations outside the advisory lock in migrate().
 * Dependencies: @getitall/env, ./index. Consumers: scripts/deploy.sh, npm run migrate.
 */
import { join } from 'node:path';
import { loadEnv, loadRelease, redactUrl, releaseRoot } from '@getitall/env';
import { createPool, migrate, readMigrations, recordRelease } from './index';

async function main(command: string | undefined): Promise<number> {
  if (command !== 'migrate' && command !== 'status') {
    console.error('Usage: cli.js migrate|status');
    return 2;
  }
  const env = loadEnv();
  const root = releaseRoot();
  const dir = join(root, 'db', 'migrations');
  if (!env.databaseUrl) {
    console.log('No DATABASE_URL configured: nothing to migrate.');
    return 0;
  }
  const pool = createPool(env.databaseUrl, 'getitall-migrate');
  try {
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

main(process.argv[2]).then(
  (code) => process.exit(code),
  (error: Error) => {
    console.error(error.message);
    process.exit(1);
  },
);
