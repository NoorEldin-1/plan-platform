import {
  CanActivate,
  type ExecutionContext,
  Injectable,
  SetMetadata,
  UseGuards,
  applyDecorators,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  can,
  isGrantExpired,
  orgResource,
  type Permission,
  type Principal,
  type ResourceContext,
} from '@plan/permissions';
import { SkipPermissionCheck, SupportReadable } from '@plan/permissions/nest';
import type { AuthenticatedRequest } from '../../auth/auth.types.js';
import { unauthenticated } from '../../auth/auth.errors.js';
import { forbidden } from './errors.js';

/** Resource for something that lives in a department (or directly in the organization when null). */
export function departmentResource(
  organizationId: string,
  departmentId: string | null | undefined,
): ResourceContext {
  return departmentId
    ? { organizationId, scopes: [{ type: 'department', id: departmentId }] }
    : orgResource(organizationId);
}

/** True when the principal holds `permission` in at least one grant, at any scope. */
export function holdsAnywhere(principal: Principal, permission: Permission): boolean {
  if (principal.status !== 'active' || principal.membershipType === 'client') return false;
  const now = Date.now();
  return principal.grants.some(
    (g) => !isGrantExpired(g, now) && g.role.permissions.includes(permission),
  );
}

/** Authoritative, scope-aware check. 403 when denied. */
export function authorize(
  principal: Principal,
  permission: Permission,
  resource: ResourceContext,
): void {
  if (!can(principal, permission, resource)) throw forbidden();
}

export type Visibility = 'all' | { departmentIds: string[] };

/**
 * What the principal may see for `permission`: everything (org-level grant), or only
 * the listed departments (department-scoped grants), or nothing (empty list).
 */
export function visibleDepartments(
  principal: Principal,
  permissions: readonly Permission[],
): Visibility {
  const ids = new Set<string>();
  for (const permission of permissions) {
    if (can(principal, permission, orgResource(principal.organizationId))) return 'all';
    for (const g of principal.grants) {
      if (g.scopeType !== 'department') continue;
      if (can(principal, permission, departmentResource(principal.organizationId, g.scopeId)))
        ids.add(g.scopeId);
    }
  }
  return { departmentIds: [...ids] };
}

const ANY_SCOPE_KEY = 'plan:org-access:any-scope';

/** Coarse gate: the caller must hold one of the permissions at SOME scope. The service then checks the exact scope. */
@Injectable()
export class AnyScopeGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const permissions =
      this.reflector.getAllAndOverride<Permission[] | undefined>(ANY_SCOPE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    const principal = context.switchToHttp().getRequest<AuthenticatedRequest>().auth
      ?.organization?.principal;
    if (!principal) throw unauthenticated();
    if (permissions.length === 0 || !permissions.some((p) => holdsAnywhere(principal, p)))
      throw forbidden();
    return true;
  }
}

/**
 * Declares which permissions (any one) are needed at some scope. Replaces
 * `@RequirePermission` for routes whose exact scope depends on a stored row
 * (member -> department, team -> department): the service performs the exact check.
 * Still deny-by-default: no permission held anywhere means 403 before the handler runs.
 */
export function RequireAnyScope(...permissions: Permission[]): MethodDecorator & ClassDecorator {
  return applyDecorators(
    SkipPermissionCheck(),
    SupportReadable(), // the guard below checks the permission
    SetMetadata(ANY_SCOPE_KEY, permissions),
    UseGuards(AnyScopeGuard),
  ) as MethodDecorator & ClassDecorator;
}
