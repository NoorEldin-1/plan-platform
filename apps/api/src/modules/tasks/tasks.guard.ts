import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  SetMetadata,
  UseGuards,
  applyDecorators,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { isGrantExpired, type Permission, type Principal } from '@plan/permissions';
import { SkipPermissionCheck, SupportReadable } from '@plan/permissions/nest';
import { unauthenticated } from '../../auth/auth.errors.js';
import type { AuthenticatedRequest } from '../../auth/auth.types.js';
import { forbidden } from '../organizations/errors.js';

const KEY = 'plan:tasks:any-scope';

/** True when a grant gives the permission outright OR on tasks the holder participates in (participantOnly). */
export function holdsOrParticipates(principal: Principal, permission: Permission): boolean {
  if (principal.status !== 'active' || principal.membershipType === 'client') return false;
  const now = Date.now();
  return principal.grants.some(
    (g) =>
      !isGrantExpired(g, now) &&
      (g.role.permissions.includes(permission) ||
        (g.role.participantOnly ?? []).includes(permission)),
  );
}

/**
 * Coarse gate for task routes: the caller must hold one of the permissions at SOME scope, possibly as a
 * participant-only grant (employees edit the tasks they are assigned to). The service then evaluates the exact
 * scope AND the task's participants, so a participant-only grant never reaches another person's task.
 */
@Injectable()
export class TaskScopeGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const permissions =
      this.reflector.getAllAndOverride<Permission[] | undefined>(KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    const principal = context.switchToHttp().getRequest<AuthenticatedRequest>().auth
      ?.organization?.principal;
    if (!principal) throw unauthenticated();
    if (permissions.length === 0 || !permissions.some((p) => holdsOrParticipates(principal, p)))
      throw forbidden();
    return true;
  }
}

/** Like `RequireAnyScope`, but participant-only grants count. Still deny-by-default. */
export function RequireTaskScope(...permissions: Permission[]): MethodDecorator & ClassDecorator {
  return applyDecorators(
    SkipPermissionCheck(),
    SupportReadable(), // the guard below checks the permission
    SetMetadata(KEY, permissions),
    UseGuards(TaskScopeGuard),
  ) as MethodDecorator & ClassDecorator;
}
