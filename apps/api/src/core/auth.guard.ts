/**
 * Global authentication guard: every route needs a valid session unless marked @Public().
 *
 * Why it exists: no hidden or forgotten route may skip login (AGENTS.md: "no bypass, no hidden admin routes");
 *   people must pass the second factor before touching data when they set one up or a setting requires it.
 * Purpose: read `Authorization: Bearer <token>` (apps) or the console's HttpOnly session cookie, resolve the actor,
 *   attach it to the request; refuse cookie requests that change data without the console header (CSRF); refuse people
 *   who need the second factor and have not passed it except on routes marked @AllowPendingMfa(); then refuse people who must replace
 *   a password someone else set, except on routes marked @AllowPasswordChange().
 * Must never: accept tokens from query strings, accept the cookie for a state-changing request without the console
 *   header, or let an error grant access.
 * Dependencies: @nestjs/core Reflector, auth.service, session-cookie. Consumers: app.module (APP_GUARD).
 */
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService } from '../identity/auth.service';
import { PASSWORD_CHANGE_ROUTE, PENDING_MFA_ROUTE, PUBLIC_ROUTE, type ActorRequest } from './actor';
import { forbidden, unauthorised } from './errors';
import { cookieRequestAllowed, sessionCookie } from './session-cookie';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, targets)) return true;
    const request = context.switchToHttp().getRequest<ActorRequest>();
    const header = request.header('authorization');
    let token: string | undefined;
    if (header !== undefined) {
      token = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(header)?.[1];
    } else {
      token = sessionCookie(request);
      if (token && !cookieRequestAllowed(request)) throw forbidden('This request did not come from the console.', 'csrf');
    }
    if (!token) throw unauthorised();
    const actor = await this.auth.actorFor(token);
    if (!actor) throw unauthorised('Your session has expired. Log in again.');
    request.actor = actor;
    if (this.reflector.getAllAndOverride<boolean>(PENDING_MFA_ROUTE, targets)) return true;
    if (!actor.mfaVerified && (await this.auth.mfaRequiredFor(actor))) {
      throw forbidden('Confirm the code from your authenticator app first.', 'mfa_required');
    }
    if (actor.passwordChangeRequired && !this.reflector.getAllAndOverride<boolean>(PASSWORD_CHANGE_ROUTE, targets)) {
      throw forbidden('Choose a new password first.', 'password_change_required');
    }
    return true;
  }
}
