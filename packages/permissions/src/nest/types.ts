import type { ExecutionContext } from '@nestjs/common';
import type { Decision, Permission, Principal, ResourceContext } from '../index.js';

/** Context handed to a resource resolver. */
export interface ResourceResolverContext<TRequest = unknown> {
  readonly principal: Principal;
  readonly request: TRequest;
  readonly executionContext: ExecutionContext;
}

/**
 * Maps the current request to the resource being accessed (its ancestry chain).
 * May throw (for example `NotFoundException`) to conceal a resource's existence.
 */
export type ResourceResolver<TRequest = unknown> = (
  context: ResourceResolverContext<TRequest>,
) => ResourceContext | Promise<ResourceContext>;

export interface PermissionRequirement {
  readonly permission: Permission;
  /** Without a resolver the check is made against the organization itself. */
  readonly resolver?: ResourceResolver;
}

/**
 * Resolves the acting principal (validated active membership for the selected
 * organization) for a request. Return `undefined` when unauthenticated.
 */
export interface PrincipalResolver {
  resolve(context: ExecutionContext): Principal | undefined | Promise<Principal | undefined>;
}

export interface PermissionDecisionEvent {
  readonly principal: Principal;
  readonly requirement: PermissionRequirement;
  readonly decision: Decision;
  readonly executionContext: ExecutionContext;
}

export interface PermissionsModuleOptions {
  readonly principalResolver: PrincipalResolver;
  /** Called for every evaluated requirement (allow and deny) for audit logging. */
  readonly onDecision?: (event: PermissionDecisionEvent) => void | Promise<void>;
}
