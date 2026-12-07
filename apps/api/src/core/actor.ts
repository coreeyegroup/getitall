/**
 * Who is calling: the actor attached to each request by the authentication guard, and route markers.
 *
 * Why it exists: services need the caller's identity, role assignments and session facts to check permission and to
 *   write the audit log; routes must declare when they are public or reachable before the second factor.
 * Purpose: Actor type; @Public(), @AllowPendingMfa(), @AllowPasswordChange() markers; @CurrentActor() and @RequestMeta() parameter decorators.
 * Must never: be trusted from client input; only the guard sets it.
 * Dependencies: @nestjs/common, @getitall/permissions. Consumers: guard, controllers, services.
 */
import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Assignment } from '@getitall/permissions';
import type { Request } from 'express';

export interface Actor {
  readonly personId: string;
  readonly name: string;
  readonly sessionId: string;
  readonly assignments: readonly Assignment[];
  /** Holds any active Core Eye role assignment (staff); customers hold none. */
  readonly isStaff: boolean;
  readonly mfaVerified: boolean;
  /** A confirmed authenticator exists: then it is always asked, whatever the settings say. */
  readonly mfaEnrolled?: boolean;
  /** Someone else set this person's password: they must choose their own before doing anything else. */
  readonly passwordChangeRequired?: boolean;
}

/** System actors (admin command line, deploy) write audit rows without a person. */
export interface SystemActor {
  readonly system: string;
}

export type AnyActor = Actor | SystemActor;

export const isSystem = (actor: AnyActor): actor is SystemActor => 'system' in actor;

export interface RequestMeta {
  readonly requestId?: string;
  readonly ip?: string;
  readonly userAgent?: string;
}

export const PUBLIC_ROUTE = 'getitall:public';
export const PENDING_MFA_ROUTE = 'getitall:pending-mfa';
export const PASSWORD_CHANGE_ROUTE = 'getitall:password-change';
export const Public = () => SetMetadata(PUBLIC_ROUTE, true);
export const AllowPendingMfa = () => SetMetadata(PENDING_MFA_ROUTE, true);
/** Reachable (after the second factor) while the person must still replace a password someone else set. */
export const AllowPasswordChange = () => SetMetadata(PASSWORD_CHANGE_ROUTE, true);

export type ActorRequest = Request & { actor?: Actor };

export const CurrentActor = createParamDecorator((_: unknown, context: ExecutionContext): Actor => {
  const actor = context.switchToHttp().getRequest<ActorRequest>().actor;
  if (!actor) throw new Error('CurrentActor used on a public route');
  return actor;
});

export const Meta = createParamDecorator((_: unknown, context: ExecutionContext): RequestMeta => {
  const request = context.switchToHttp().getRequest<Request>();
  return {
    requestId: request.res?.getHeader('X-Request-Id') as string | undefined,
    ip: request.ip,
    userAgent: request.header('user-agent')?.slice(0, 200),
  };
});
