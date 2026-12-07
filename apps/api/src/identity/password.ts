/**
 * Password hashing and rules for user ID login (DEC-32).
 *
 * Why it exists: passwords must be stored so that a stolen database does not reveal them, and checked in constant time.
 * Purpose: scrypt hashes (N=2^15, r=8, p=1, 32-byte key, 16-byte salt; OWASP-listed parameters) in the self-describing
 *   form `scrypt$N$r$p$salt$hash`; verification; password and user ID rules; a fixed dummy hash so an unknown user ID
 *   costs the same time as a wrong password.
 * Must never: log or return a password or hash, compare hashes with ===, or accept a password shorter than the setting.
 * Dependencies: node:crypto. Consumers: auth.service, tests.
 */
import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

const N = 32768;
const R = 8;
const P = 1;
const KEY_LENGTH = 32;
const MAX_MEMORY = 128 * N * R * 2;

export const LOGIN_ID = /^[a-z][a-z0-9._-]{2,39}$/;
export const MAX_PASSWORD_LENGTH = 128;

function derive(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  const options: ScryptOptions = { N: n, r, p, maxmem: Math.max(MAX_MEMORY, 128 * n * r * 2) };
  return new Promise((resolve, reject) => scrypt(password.normalize('NFKC'), salt, KEY_LENGTH, options, (error, key) => (error ? reject(error) : resolve(key))));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [n, r, p] = parts.slice(1, 4).map(Number);
  if (![n, r, p].every((x) => Number.isInteger(x) && x > 0) || n > 1 << 20) return false;
  const expected = Buffer.from(parts[5], 'base64url');
  const key = await derive(password, Buffer.from(parts[4], 'base64url'), n, r, p);
  return key.length === expected.length && timingSafeEqual(key, expected);
}

let dummy: Promise<string> | undefined;
/** Spends the same time as a real check, for user IDs that do not exist. */
export async function burnPasswordCheck(password: string): Promise<void> {
  dummy ??= hashPassword(randomBytes(12).toString('base64url'));
  await verifyPassword(password, await dummy);
}

/** Problems with a proposed password (empty when it is acceptable). */
export function passwordProblems(password: string, minLength: number, loginId?: string): string[] {
  const problems: string[] = [];
  if ([...password].length < minLength) problems.push(`must be at least ${minLength} characters`);
  if (password.length > MAX_PASSWORD_LENGTH) problems.push(`must be at most ${MAX_PASSWORD_LENGTH} characters`);
  if (/^(.)\1*$/su.test(password)) problems.push('must not repeat one character');
  if (loginId && password.toLowerCase().includes(loginId.toLowerCase())) problems.push('must not contain the user ID');
  return problems;
}
