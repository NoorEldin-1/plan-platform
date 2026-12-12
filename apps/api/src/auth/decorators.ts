import {
  applyDecorators,
  createParamDecorator,
  type ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import { SkipPermissionCheck } from '@plan/permissions/nest';
import type { AuthContext, AuthenticatedRequest } from './auth.types.js';

export const ACCESS_MODE_KEY = 'plan:access-mode';

export type AccessMode = 'public' | 'identity';

/** No authentication at all (health, readiness). Everything else is authenticated by default. */
export const Public = (): MethodDecorator & ClassDecorator =>
  SetMetadata(ACCESS_MODE_KEY, 'public' satisfies AccessMode);

/**
 * Authenticated user, but no organization context (`/me`, organization switcher).
 * Routes without this decorator are org-scoped and need a valid `X-Org-Id` + membership.
 */
export const IdentityOnly = (): MethodDecorator & ClassDecorator =>
  SetMetadata(ACCESS_MODE_KEY, 'identity' satisfies AccessMode);

/** Injects the {@link AuthContext} that `AuthGuard` attached to the request. */
export const CurrentAuth = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthContext => {
    const auth = ctx.switchToHttp().getRequest<AuthenticatedRequest>().auth;
    if (!auth) throw new Error('CurrentAuth used on a route that is not behind AuthGuard');
    return auth;
  },
);

export const PORTAL_ROUTE_KEY = 'plan:portal-route';

/**
 * Marks a route as part of the client portal (`/portal/*`). Client (external) accounts may call ONLY these routes
 * (see `ClientLockoutGuard`); staff accounts may not call them. The portal services authorize every request
 * against the client's access grant and the explicit shares, so the engine's permission check is skipped here.
 */
export const PortalRoute = (): MethodDecorator & ClassDecorator =>
  applyDecorators(SetMetadata(PORTAL_ROUTE_KEY, true), SkipPermissionCheck()) as MethodDecorator &
    ClassDecorator;
