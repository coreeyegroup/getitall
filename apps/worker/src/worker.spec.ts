/**
 * Tests for the worker shell. Must never: reach a real database.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { loadEnv } from '@getitall/env';
import { heartbeat, startWorker } from './main';

test('worker starts, beats and stops cleanly without a database', async () => {
  const entries: Array<Record<string, unknown>> = [];
  const stop = startWorker(loadEnv({ GETITALL_ENV: 'test' }), (entry) => entries.push(entry as Record<string, unknown>));
  await new Promise((resolve) => setTimeout(resolve, 20));
  await stop();
  await stop();
  assert.deepEqual(entries.map((e) => e.message), ['worker ready', 'worker heartbeat', 'worker stopped']);
  assert.equal(entries[1].database, 'not_configured');
});

test('heartbeat reports an unreachable database as error', async () => {
  const { createPool } = await import('@getitall/db');
  const pool = createPool('postgresql://nobody:x@127.0.0.1:1/none', 'test');
  try {
    assert.equal(await heartbeat(pool), 'error');
  } finally {
    await pool.end();
  }
});
