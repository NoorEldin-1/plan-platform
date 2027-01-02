import {
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { explain, orgResource } from '../index.js';
import {
  PERMISSIONS_OPTIONS,
  PERMISSION_REQUIREMENTS_KEY,
  SKIP_PERMISSION_CHECK_KEY,
  SUPPORT_READABLE_KEY,
} from './tokens.js';
import type { PermissionRequirement, PermissionsModuleOptions } from './types.js';

/**
 * Enforces `@RequirePermission(...)` metadata (class and handler requirements are
 * ANDed). Deny by default: a request without a resolvable principal gets 401,
 * a denied requirement gets 403 with a generic body (the precise reason goes to
 * `onDecision`, never to the client), and when used as a global guard any route
 * lacking both a requirement and `@SkipPermissionCheck()` is denied. A route that skips the check is open to members
 * only: a support operator gets 403 unless the route is also marked `@SupportReadable()`.
 */
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly options: PermissionsModuleOptions,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const requirements = this.reflector
      .getAll<(PermissionRequirement[] | undefined)[]>(PERMISSION_REQUIREMENTS_KEY, targets)
      .flat()
      .filter((requirement): requirement is PermissionRequirement => requirement !== undefined);

    if (requirements.length === 0) {
      if (this.reflector.getAllAndOverride<boolean>(SKIP_PERMISSION_CHECK_KEY, targets) === true) {
        // No principal: a public or identity-only route.
        const caller = await this.options.principalResolver.resolve(context);
        if (
          caller?.membershipType === 'support' &&
          this.reflector.getAllAndOverride<boolean>(SUPPORT_READABLE_KEY, targets) !== true
        ) {
          throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Access denied' });
        }
        return true;
      }
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Access denied' });
    }

    const principal = await this.options.principalResolver.resolve(context);
    if (!principal) {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Authentication required',
      });
    }

    const request = context.switchToHttp().getRequest<unknown>();
    for (const requirement of requirements) {
      const resource = requirement.resolver
        ? await requirement.resolver({ principal, request, executionContext: context })
        : orgResource(principal.organizationId);
      const decision = explain(principal, requirement.permission, resource);
      await this.options.onDecision?.({
        principal,
        requirement,
        decision,
        executionContext: context,
      });
      if (!decision.allowed) {
        throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Access denied' });
      }
    }
    return true;
  }
}

// Registered programmatically so this package needs no decorator compiler flags
// and works the same under tsc, SWC and esbuild.
Injectable()(PermissionsGuard);
Inject(Reflector)(PermissionsGuard, undefined, 0);
Inject(PERMISSIONS_OPTIONS)(PermissionsGuard, undefined, 1);
