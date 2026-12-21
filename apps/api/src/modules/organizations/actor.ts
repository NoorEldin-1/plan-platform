import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Principal } from '@plan/permissions';
import type { ActiveOrganization, AuthenticatedRequest } from '../../auth/auth.types.js';
import { unauthenticated } from '../../auth/auth.errors.js';

/** The acting membership of an org-scoped request, as the services need it. */
export interface Actor {
  userId: string;
  organizationId: string;
  membershipId: string;
  principal: Principal;
  correlationId?: string;
  /** How the action arrived: the web/mobile UI (default), an MCP client, or the Plan Assistant. Audited. */
  channel?: 'ui' | 'mcp' | 'assistant';
  /** MCP client name (`initialize.clientInfo.name`, at most 60 characters). Audited. */
  clientName?: string;
}

/** The Actor of an active membership, exactly as `CurrentActor` builds it from what `AuthGuard` attached. */
export function actorFromMembership(
  userId: string,
  org: Pick<ActiveOrganization, 'organizationId' | 'membershipId' | 'principal'>,
  correlationId?: string,
): Actor {
  return {
    userId,
    organizationId: org.organizationId,
    membershipId: org.membershipId,
    principal: org.principal,
    ...(correlationId ? { correlationId } : {}),
  };
}

/** Injects the {@link Actor} built from what `AuthGuard` attached to the request. */
export const CurrentActor = createParamDecorator((_data: unknown, ctx: ExecutionContext): Actor => {
  const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
  const org = req.auth?.organization;
  if (!req.auth || !org) throw unauthenticated();
  return actorFromMembership(req.auth.user.id, org, req.correlationId);
});
