/**
 * Tests for password hashing and rules. Must never: use a real password.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { burnPasswordCheck, hashPassword, LOGIN_ID, passwordProblems, verifyPassword } from './password';

test('scrypt hashes verify only the right password and never repeat', async () => {
  const a = await hashPassword('correct horse battery');
  const b = await hashPassword('correct horse battery');
  assert.match(a, /^scrypt\$32768\$8\$1\$[\w-]{22}\$[\w-]{43}$/);
  assert.notEqual(a, b, 'salted');
  assert.equal(await verifyPassword('correct horse battery', a), true);
  assert.equal(await verifyPassword('correct horse batterY', a), false);
  assert.equal(await verifyPassword('anything', 'plain-text'), false, 'malformed hashes never match');
  await burnPasswordCheck('x');
});

test('password and user ID rules', () => {
  assert.deepEqual(passwordProblems('short', 12), ['must be at least 12 characters']);
  assert.deepEqual(passwordProblems('aaaaaaaaaaaaaa', 12), ['must not repeat one character']);
  assert.deepEqual(passwordProblems('yatheesh-2026-secure', 12, 'Yatheesh'), ['must not contain the user ID']);
  assert.deepEqual(passwordProblems('a long passphrase here', 12, 'owner'), []);
  assert.ok(LOGIN_ID.test('yatheesh') && LOGIN_ID.test('city.lead-2') && !LOGIN_ID.test('Ya') && !LOGIN_ID.test('9abc') && !LOGIN_ID.test('a b c'));
});
