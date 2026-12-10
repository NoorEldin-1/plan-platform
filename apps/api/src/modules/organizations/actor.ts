import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Principal } from '@plan/permissions';
import type { AuthenticatedRequest } from '../../auth/auth.types.js';
import { unauthenticated } from '../../auth/auth.errors.js';

/** The acting membership of an org-scoped request, as the services need it. */
export interface Actor {
  userId: string;
  organizationId: string;
  membershipId: string;
  principal: Principal;
  correlationId?: string;
}

/** Injects the {@link Actor} built from what `AuthGuard` attached to the request. */
export const CurrentActor = createParamDecorator((_data: unknown, ctx: ExecutionContext): Actor => {
  const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
  const org = req.auth?.organization;
  if (!req.auth || !org) throw unauthenticated();
  return {
    userId: req.auth.user.id,
    organizationId: org.organizationId,
    membershipId: org.membershipId,
    principal: org.principal,
    ...(req.correlationId ? { correlationId: req.correlationId } : {}),
  };
});
