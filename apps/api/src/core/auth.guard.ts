/**
 * Global authentication guard: every route needs a valid session unless marked @Public().
 *
 * Why it exists: no hidden or forgotten route may skip login (AGENTS.md: "no bypass, no hidden admin routes");
 *   staff must pass the second factor before touching data when the setting requires it.
 * Purpose: read `Authorization: Bearer <token>`, resolve the actor, attach it to the request; refuse staff without a
 *   verified second factor except on routes marked @AllowPendingMfa().
 * Must never: accept tokens from query strings or cookies set by other sites, or let an error grant access.
 * Dependencies: @nestjs/core Reflector, auth.service. Consumers: app.module (APP_GUARD).
 */
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService } from '../identity/auth.service';
import { PENDING_MFA_ROUTE, PUBLIC_ROUTE, type ActorRequest } from './actor';
import { forbidden, unauthorised } from './errors';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, targets)) return true;
    const request = context.switchToHttp().getRequest<ActorRequest>();
    const header = request.header('authorization') ?? '';
    const match = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(header);
    if (!match) throw unauthorised();
    const actor = await this.auth.actorFor(match[1]);
    if (!actor) throw unauthorised('Your session has expired. Log in again.');
    request.actor = actor;
    if (actor.isStaff && !actor.mfaVerified && !this.reflector.getAllAndOverride<boolean>(PENDING_MFA_ROUTE, targets) && (await this.auth.staffMfaRequired())) {
      throw forbidden('Confirm the code from your authenticator app first.', 'mfa_required');
    }
    return true;
  }
}
