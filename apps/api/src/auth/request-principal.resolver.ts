import type { ExecutionContext } from '@nestjs/common';
import type { Principal } from '@plan/permissions';
import type { PrincipalResolver } from '@plan/permissions/nest';
import type { AuthenticatedRequest } from './auth.types.js';

/**
 * Hands the principal that `AuthGuard` already built (validated active membership of
 * the selected organization) to `PermissionsGuard`. It never builds one itself, so
 * the permission layer cannot be reached with an unvalidated organization.
 */
export class RequestPrincipalResolver implements PrincipalResolver {
  resolve(context: ExecutionContext): Principal | undefined {
    return context.switchToHttp().getRequest<AuthenticatedRequest>().auth?.organization?.principal;
  }
}
