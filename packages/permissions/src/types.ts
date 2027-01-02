import type { Permission } from './catalog.js';
import type { ScopeRef, ScopeType } from './scope.js';

export type MembershipStatus = 'active' | 'suspended' | 'removed' | 'invited';

/**
 * - `client` memberships are external guests: they only ever get client-safe permissions.
 * - `support` is a platform operator acting under an approved support grant. It is no membership at all: it gets the
 *   granted permissions and nothing that is open to members in general.
 */
export type MembershipType = 'internal' | 'client' | 'support';

/**
 * A role as consumed by the engine (plain data, typically loaded from
 * roles / role_permissions). Permission strings that are not in the catalog are
 * ignored, so catalog drift can never widen access.
 */
export interface RoleDefinition {
  readonly key: string;
  readonly name?: string;
  /** Permissions granted unconditionally within the grant's scope. */
  readonly permissions: readonly string[];
  /**
   * Permissions granted only when the principal is a participant of the target
   * resource (`ResourceContext.participantIds`: assignee, owner, reviewer ...).
   */
  readonly participantOnly?: readonly string[];
  /** Client / guest role: capped to client-safe permissions, project/resource scope only. */
  readonly isClientRole?: boolean;
  /** Scope types this role may be granted at (enforced by `canGrant`). Unset means any. */
  readonly grantableScopes?: readonly ScopeType[];
}

/** A role assigned to a membership at a scope (membership_role_grants). */
export interface Grant {
  readonly id?: string;
  readonly role: RoleDefinition;
  readonly scopeType: ScopeType;
  readonly scopeId: string;
  /** Optional expiry (time-limited access such as tenant support). Invalid values count as expired. */
  readonly expiresAt?: Date | string | number;
}

/** The acting identity, resolved from a validated membership for ONE organization. */
export interface Principal {
  readonly userId: string;
  readonly organizationId: string;
  readonly membershipId?: string;
  readonly status: MembershipStatus;
  readonly membershipType: MembershipType;
  readonly grants: readonly Grant[];
}

/**
 * The thing being accessed, described by its position in the hierarchy.
 * `scopes` is its ancestry chain (and itself, when it is a scope node):
 * for a task: workspace, department, project and `{ type: 'resource', id: taskId }`.
 * The organization is implicit (`organizationId`); an explicit `org` entry must match it.
 * At most one entry per scope type is allowed.
 */
export interface ResourceContext {
  readonly organizationId: string;
  readonly scopes: readonly ScopeRef[];
  /** Users related to the resource (assignees, owner, reviewer). Used by `participantOnly`. */
  readonly participantIds?: readonly string[];
}

export type AllowReason = 'granted';

export type DenyReason =
  | 'invalid_principal'
  | 'invalid_resource'
  | 'unknown_permission'
  | 'membership_not_active'
  | 'organization_mismatch'
  | 'client_forbidden'
  | 'permission_scope_too_narrow'
  | 'participant_required'
  | 'no_matching_grant'
  | 'role_invalid'
  | 'role_scope_not_allowed'
  | 'client_role_required'
  | 'grant_exceeds_granter'
  | 'owner_required'
  | 'successor_invalid'
  | 'last_owner'
  | 'unknown_membership';

export interface MatchedGrant {
  readonly roleKey: string;
  readonly scopeType: ScopeType;
  readonly scopeId: string;
  readonly conditional: boolean;
}

export interface Decision {
  readonly allowed: boolean;
  readonly reason: AllowReason | DenyReason;
  readonly message: string;
  readonly permission?: Permission | string;
  readonly matchedGrant?: MatchedGrant;
  /** For delegation denials: role permissions the granter does not hold. */
  readonly missingPermissions?: readonly string[];
}

export interface EvaluateOptions {
  /** Clock for grant expiry; defaults to the current time. */
  readonly now?: Date | number;
}
