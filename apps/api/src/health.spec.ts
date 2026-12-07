/**
 * Tests for the API shell: /health, security headers, the /api/v1 prefix. Runs the real HTTP server on a random
 * local port. Database cases run when GETITALL_TEST_DATABASE_URL is set. Must never: reach a real database.
 */
import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { loadEnv } from '@getitall/env';
import { createApp } from './main';

const release = { project: 'getitall-platform', version: '9.9.9', revision: 'test-revision' } as const;

async function serve(vars: NodeJS.ProcessEnv) {
  const app = await createApp(loadEnv({ GETITALL_ENV: 'test', LOG_LEVEL: 'error', ...vars }), release);
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address() as { port: number };
  return { app, url: `http://127.0.0.1:${address.port}` };
}

test('health reports the exact release and no database when none is configured', async () => {
  const { app, url } = await serve({});
  try {
    const response = await fetch(`${url}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      project: 'getitall-platform', version: '9.9.9', revision: 'test-revision', environment: 'test', status: 'ok', checks: { database: 'not_configured' },
    });
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('x-powered-by'), null);
    assert.match(response.headers.get('x-request-id') ?? '', /^[\w-]{8,64}$/);
  } finally {
    await app.close();
  }
});

test('business routes live under /api/v1; unknown routes are 404', async () => {
  const { app, url } = await serve({});
  try {
    assert.equal((await fetch(`${url}/api/v1/health`)).status, 404);
    assert.equal((await fetch(`${url}/nothing-here`)).status, 404);
  } finally {
    await app.close();
  }
});

test('a required database that is down makes health answer 503', async () => {
  const { app, url } = await serve({ DATABASE_URL: 'postgresql://nobody:x@127.0.0.1:1/none', DATABASE_REQUIRED: 'true' });
  try {
    const response = await fetch(`${url}/health`);
    assert.equal(response.status, 503);
    assert.deepEqual(((await response.json()) as { checks: unknown }).checks, { database: 'error' });
  } finally {
    await app.close();
  }
});

test('a reachable database is reported ok', { skip: !process.env.GETITALL_TEST_DATABASE_URL && 'GETITALL_TEST_DATABASE_URL not set' }, async () => {
  const { app, url } = await serve({ DATABASE_URL: process.env.GETITALL_TEST_DATABASE_URL, DATABASE_REQUIRED: 'true' });
  try {
    const body = (await (await fetch(`${url}/health`)).json()) as { status: string; checks: { database: string } };
    assert.deepEqual([body.status, body.checks.database], ['ok', 'ok']);
  } finally {
    await app.close();
  }
});
