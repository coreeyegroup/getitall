/**
 * Tests for the API shell: /health, security headers, the /api/v1 prefix. Runs the real HTTP server on a random
 * local port. Database cases run when GETITALL_TEST_DATABASE_URL is set. Must never: reach a real database.
 */
import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadEnv } from '@getitall/env';
import { CONSOLE_CSP, createApp, type AppOptions } from './main';

const release = { project: 'getitall-platform', version: '9.9.9', revision: 'test-revision' } as const;

async function serve(vars: NodeJS.ProcessEnv, options: AppOptions = { consoleDir: null }) {
  const app = await createApp(loadEnv({ GETITALL_ENV: 'test', LOG_LEVEL: 'error', ...vars }), release, options);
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

test('the console is served at /console with a strict Content-Security-Policy, and / leads to it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'console-'));
  mkdirSync(join(dir, '_next', 'static'), { recursive: true });
  mkdirSync(join(dir, 'people'));
  writeFileSync(join(dir, 'index.html'), '<p>home</p>');
  writeFileSync(join(dir, 'people', 'index.html'), '<p>people</p>');
  writeFileSync(join(dir, '404.html'), '<p>missing</p>');
  writeFileSync(join(dir, '_next', 'static', 'app.js'), 'void 0');
  const { app, url } = await serve({}, { consoleDir: dir });
  try {
    const root = await fetch(`${url}/`, { redirect: 'manual' });
    assert.equal(root.status, 302);
    assert.equal(root.headers.get('location'), '/console/');
    const home = await fetch(`${url}/console/`);
    assert.equal(home.status, 200);
    assert.equal(await home.text(), '<p>home</p>');
    assert.equal(home.headers.get('content-security-policy'), CONSOLE_CSP);
    assert.match(CONSOLE_CSP, /frame-ancestors 'none'/);
    assert.equal(home.headers.get('cache-control'), 'no-cache');
    assert.equal(await (await fetch(`${url}/console/people/`)).text(), '<p>people</p>');
    const asset = await fetch(`${url}/console/_next/static/app.js`);
    assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    const missing = await fetch(`${url}/console/nope/`);
    assert.equal(missing.status, 404);
    assert.equal(await missing.text(), '<p>missing</p>');
    assert.equal((await fetch(`${url}/health`)).status, 200, 'the API is unaffected');
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('without a built console, /console is an ordinary 404', async () => {
  const { app, url } = await serve({});
  try {
    assert.equal((await fetch(`${url}/console/`)).status, 404);
  } finally {
    await app.close();
  }
});
