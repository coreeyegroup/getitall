/**
 * GETITALL background worker entry point.
 *
 * Why it exists: slow or scheduled work (notifications, reconciliation, payouts, search indexing, reports) must not
 *   run inside customer requests. From Phase 1 the job queue and scheduled jobs run here, from the same code base as
 *   the API (blueprint: "worker").
 * Purpose (Phase 0): start with the same validated settings, report a heartbeat (with the database state when one is
 *   configured) at WORKER_INTERVAL_MS, and stop cleanly on SIGTERM, so deploy and rollback cover both services.
 * Must never: process customer or money work before its module, tests and maker-checker exist; log secrets.
 * Dependencies: @getitall/env, @getitall/db. Consumers: infra/systemd/getitall-worker.service.
 */
import { loadEnv, loadRelease, type RuntimeEnv } from '@getitall/env';
import { createPool, ping } from '@getitall/db';
import type { Pool } from 'pg';

export async function heartbeat(pool: Pool | null): Promise<'ok' | 'error' | 'not_configured'> {
  if (!pool) return 'not_configured';
  return ping(pool).then(() => 'ok' as const, () => 'error' as const);
}

export function startWorker(env: RuntimeEnv, log: (entry: object) => void = (entry) => console.log(JSON.stringify(entry))) {
  const release = loadRelease();
  const pool = env.databaseUrl ? createPool(env.databaseUrl, 'getitall-worker') : null;
  let stopped = false;
  const beat = async () => log({ level: 'log', message: 'worker heartbeat', version: release.version, database: await heartbeat(pool) });
  const timer = setInterval(() => void beat(), env.workerIntervalMs);
  log({ level: 'log', message: 'worker ready', ...release, environment: env.environment });
  void beat();
  return async function stop(): Promise<void> {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    await pool?.end();
    log({ level: 'log', message: 'worker stopped' });
  };
}

if (require.main === module) {
  try {
    const stop = startWorker(loadEnv());
    for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => void stop().then(() => process.exit(0)));
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
