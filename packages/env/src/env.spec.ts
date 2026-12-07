/**
 * Tests for @getitall/env. Must never: depend on the machine's own environment variables.
 */
import { strict as assert } from 'node:assert';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { EnvError, loadEnv, loadRelease, redactUrl } from './index';

test('defaults are safe: localhost, port 18990, no database required in development', () => {
  const env = loadEnv({});
  assert.equal(env.environment, 'development');
  assert.equal(env.host, '127.0.0.1');
  assert.equal(env.port, 18990);
  assert.equal(env.databaseRequired, false);
});

test('production requires the database once one is configured (auto)', () => {
  assert.equal(loadEnv({ GETITALL_ENV: 'production' }).databaseRequired, false);
  assert.equal(loadEnv({ GETITALL_ENV: 'production', DATABASE_URL: 'postgresql://a@b/c' }).databaseRequired, true);
});

test('every invalid setting is reported at once', () => {
  assert.throws(
    () => loadEnv({ GETITALL_ENV: 'prod', PORT: '0', DATABASE_URL: 'mysql://x', DATABASE_REQUIRED: 'maybe' }),
    (error: unknown) => error instanceof EnvError && error.problems.length === 4,
  );
  assert.throws(() => loadEnv({ DATABASE_REQUIRED: 'true' }), /DATABASE_URL is required/);
});

test('release info comes from VERSION and REVISION', () => {
  const dir = mkdtempSync(join(tmpdir(), 'getitall-env-'));
  writeFileSync(join(dir, 'VERSION'), '1.2.3\n');
  assert.deepEqual(loadRelease(dir, {}), { project: 'getitall-platform', version: '1.2.3', revision: 'development' });
  writeFileSync(join(dir, 'REVISION'), 'abc\n');
  assert.equal(loadRelease(dir, {}).revision, 'abc');
});

test('passwords are removed before logging', () => {
  assert.equal(redactUrl('postgresql://user:secret@host:5432/db'), 'postgresql://user:***@host:5432/db');
});

test('secret key and messaging settings are validated', () => {
  assert.equal(loadEnv({ GETITALL_SECRET_KEY: Buffer.alloc(32, 1).toString('base64') }).secretKey?.length, 32);
  assert.throws(() => loadEnv({ GETITALL_SECRET_KEY: 'c2hvcnQ=' }), /32 bytes/);
  assert.throws(() => loadEnv({ MESSAGING_PROVIDER: 'memory' }), /tests only/);
  assert.equal(loadEnv({ GETITALL_ENV: 'test', MESSAGING_PROVIDER: 'memory' }).messagingProvider, 'memory');
  assert.throws(() => loadEnv({ MESSAGING_PROVIDER: 'webhook', MESSAGING_WEBHOOK_URL: 'http://x' }), /https/);
});
