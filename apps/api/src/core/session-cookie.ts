/**
 * The console's session cookie: how the browser console holds its login without JavaScript ever seeing the token.
 *
 * Why it exists: a token kept in browser storage can be stolen by any injected script; an HttpOnly, SameSite=Strict
 *   cookie cannot be read by scripts and is never sent by other sites. Apps and partner systems keep using
 *   `Authorization: Bearer`.
 * Purpose: name, read, set and clear the cookie; decide whether a cookie-authenticated request is safe from
 *   cross-site request forgery (unsafe methods must carry the console header, which other sites cannot send).
 * Must never: set the cookie without HttpOnly and SameSite=Strict, send it beyond /api/v1, or accept it for a
 *   state-changing request that lacks the console header.
 * Dependencies: express types. Consumers: auth.guard, AuthController.
 */
import type { Request, Response } from 'express';

export const SESSION_COOKIE = 'getitall_session';
export const CONSOLE_HEADER = 'x-getitall-client';
const PATH = '/api/v1';
const TOKEN = /^[A-Za-z0-9_-]{20,100}$/;

export function sessionCookie(request: Request): string | undefined {
  for (const part of (request.header('cookie') ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === SESSION_COOKIE) {
      const value = rest.join('=');
      return TOKEN.test(value) ? value : undefined;
    }
  }
  return undefined;
}

/** Unsafe methods sent with the cookie must also carry `X-GetItAll-Client: console` (a custom header forces a CORS preflight that other sites fail). */
export function cookieRequestAllowed(request: Request): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return true;
  return request.header(CONSOLE_HEADER) === 'console';
}

export function setSessionCookie(request: Request, response: Response, token: string, expiresAt: Date): void {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  response.append('Set-Cookie', `${SESSION_COOKIE}=${token}; Path=${PATH}; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${request.secure ? '; Secure' : ''}`);
}

export function clearSessionCookie(request: Request, response: Response): void {
  response.append('Set-Cookie', `${SESSION_COOKIE}=; Path=${PATH}; Max-Age=0; HttpOnly; SameSite=Strict${request.secure ? '; Secure' : ''}`);
}
