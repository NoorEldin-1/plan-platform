import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedRequest } from './auth.types.js';
import { PORTAL_ROUTE_KEY } from './decorators.js';

export const PORTAL_ONLY = 'PORTAL_ONLY';
export const STAFF_ONLY = 'STAFF_ONLY';

/**
 * Keeps external client accounts inside the client portal, whatever the route's own permission rules say.
 *
 * A client membership (every grant is a client role) may call ONLY routes marked `@PortalRoute()`; those routes
 * answer to clients only. Without this, an internal route that happens to authorize on a project-scoped permission
 * a client role carries (`comment.create`, `file.read`, ...) would be reachable by a client. Runs after `AuthGuard`
 * (it needs the organization principal) and before `PermissionsGuard`. Routes without an organization context
 * (`/me`, the public health checks) are not affected: they never expose organization data.
 */
@Injectable()
export class ClientLockoutGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;
    const principal = context.switchToHttp().getRequest<AuthenticatedRequest>().auth
      ?.organization?.principal;
    if (!principal) return true;
    const portalRoute =
      this.reflector.getAllAndOverride<boolean | undefined>(PORTAL_ROUTE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) === true;
    const client = principal.membershipType === 'client';
    if (client && !portalRoute) {
      throw new ForbiddenException({
        code: PORTAL_ONLY,
        message: 'Client accounts can only use the client portal',
      });
    }
    if (!client && portalRoute) {
      throw new ForbiddenException({
        code: STAFF_ONLY,
        message: 'The client portal is for client accounts',
      });
    }
    return true;
  }
}
