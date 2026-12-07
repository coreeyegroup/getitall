/**
 * Tests for TOTP and secret sealing (RFC 6238 vectors). Must never: use real secrets.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { base32Decode, base32Encode, codeAt, decrypt, encrypt, verify } from './totp';

const secret = base32Encode(Buffer.from('12345678901234567890'));

test('RFC 6238 SHA-1 vectors (last 6 digits)', () => {
  assert.equal(codeAt(secret, Math.floor(59 / 30)), '287082');
  assert.equal(codeAt(secret, Math.floor(1111111109 / 30)), '081804');
  assert.equal(codeAt(secret, Math.floor(1234567890 / 30)), '005924');
  assert.equal(base32Decode(secret).toString(), '12345678901234567890');
});

test('codes are accepted within one step either side only', () => {
  const now = 1234567890_000;
  const step = Math.floor(now / 30_000);
  assert.equal(verify(secret, codeAt(secret, step + 1), now), step + 1);
  assert.equal(verify(secret, codeAt(secret, step - 1), now), step - 1);
  assert.equal(verify(secret, codeAt(secret, step + 2), now), null);
  assert.equal(verify(secret, '12345', now), null);
});

test('secrets are sealed with AES-256-GCM and tampering is detected', () => {
  const key = Buffer.alloc(32, 3);
  const sealed = encrypt(key, secret);
  assert.notEqual(sealed.includes(secret), true);
  assert.equal(decrypt(key, sealed), secret);
  const parts = sealed.split('.');
  parts[3] = Buffer.from('tampered').toString('base64');
  assert.throws(() => decrypt(key, parts.join('.')));
  assert.throws(() => decrypt(Buffer.alloc(32, 4), sealed));
});
