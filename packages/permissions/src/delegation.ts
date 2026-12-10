import { PERMISSION_DEFINITIONS, isPermission, type Permission } from './catalog.js';
import { CLIENT_SCOPE_TYPES, isNonEmptyString, isScopeType, scopeRank } from './scope.js';
import type { ScopeRef, ScopeType } from './scope.js';
import { explain } from './evaluate.js';
import type {
  Decision,
  EvaluateOptions,
  MembershipType,
  Principal,
  ResourceContext,
  RoleDefinition,
} from './types.js';

/** Where a role is being granted: the scope node plus its ancestors. */
export interface GrantTarget {
  readonly organizationId: string;
  readonly scopeType: ScopeType;
  readonly scopeId: string;
  /** Ancestors of the target scope node (for a project: its workspace and department). */
  readonly ancestry?: readonly ScopeRef[];
}

export interface GrantOptions extends EvaluateOptions {
  /** Type of the membership receiving the grant. Clients may only receive client roles. */
  readonly granteeType?: MembershipType;
}

const fail = (
  reason: Exclude<Decision['reason'], 'granted'>,
  message: string,
  missingPermissions?: readonly string[],
): Decision => ({
  allowed: false,
  reason,
  message,
  ...(missingPermissions ? { missingPermissions } : {}),
});

function targetToResource(target: GrantTarget): ResourceContext | undefined {
  if (typeof target !== 'object' || target === null) return undefined;
  if (!isNonEmptyString(target.organizationId) || !isScopeType(target.scopeType)) return undefined;
  if (!isNonEmptyString(target.scopeId)) return undefined;
  if (target.scopeType === 'org' && target.scopeId !== target.organizationId) return undefined;

  const ancestry = target.ancestry ?? [];
  if (!Array.isArray(ancestry)) return undefined;
  for (const ancestor of ancestry) {
    // Ancestors must be strictly broader than the target node.
    if (!ancestor || scopeRank(ancestor.type) < 0) return undefined;
    if (scopeRank(ancestor.type) >= scopeRank(target.scopeType)) return undefined;
  }
  const scopes: ScopeRef[] = [...ancestry];
  if (target.scopeType !== 'org') scopes.push({ type: target.scopeType, id: target.scopeId });
  return { organizationId: target.organizationId, scopes };
}

function catalogPermissions(list: readonly unknown[] | undefined): Permission[] {
  return (list ?? []).filter(isPermission);
}

/**
 * Checks that `actor` holds every permission in `permissions` on `resource`.
 * `conditional` permissions count when the actor holds them either way.
 */
function missingFrom(
  actor: Principal,
  unconditional: readonly Permission[],
  conditional: readonly Permission[],
  resource: ResourceContext,
  options: EvaluateOptions,
): Permission[] {
  const asParticipant: ResourceContext = { ...resource, participantIds: [actor.userId] };
  const missing: Permission[] = [];
  for (const permission of unconditional) {
    if (!explain(actor, permission, resource, options).allowed) missing.push(permission);
  }
  for (const permission of conditional) {
    if (!explain(actor, permission, asParticipant, options).allowed) missing.push(permission);
  }
  return missing;
}

/**
 * Delegation check. A granter may assign `role` at `target` only when:
 * - they hold `role.grant` (or `client.manage_access` for client roles) at the target;
 * - the target scope is within their own grant coverage (a grant at a broader or
 *   equal ancestor scope of the target);
 * - they hold every permission the role carries at that target (no escalation);
 * - the role may be granted at that scope type; clients only get client roles
 *   at project/resource scope.
 */
export function explainGrantDelegation(
  granter: Principal,
  role: RoleDefinition,
  target: GrantTarget,
  options: GrantOptions = {},
): Decision {
  const resource = targetToResource(target);
  if (!resource) return fail('invalid_resource', 'The grant target is malformed.');
  if (
    typeof role !== 'object' ||
    role === null ||
    !isNonEmptyString(role.key) ||
    !Array.isArray(role.permissions) ||
    (role.participantOnly !== undefined && !Array.isArray(role.participantOnly))
  ) {
    return fail('role_invalid', 'The role definition is malformed.');
  }

  const isClientRole = role.isClientRole === true;
  if (options.granteeType === 'client' && !isClientRole) {
    return fail('client_role_required', 'Client memberships can only receive client roles.');
  }
  if (isClientRole && !CLIENT_SCOPE_TYPES.includes(target.scopeType)) {
    return fail(
      'role_scope_not_allowed',
      'Client roles can only be granted at project or resource scope.',
    );
  }
  if (role.grantableScopes && !role.grantableScopes.includes(target.scopeType)) {
    return fail(
      'role_scope_not_allowed',
      `Role "${role.key}" cannot be granted at ${target.scopeType} scope.`,
    );
  }

  const gate: Permission = isClientRole ? 'client.manage_access' : 'role.grant';
  const gateDecision = explain(granter, gate, resource, options);
  if (!gateDecision.allowed) {
    return { ...gateDecision, message: `Cannot delegate here: ${gateDecision.message}` };
  }

  let unconditional = catalogPermissions(role.permissions);
  let conditional = catalogPermissions(role.participantOnly).filter(
    (p) => !unconditional.includes(p),
  );
  if (isClientRole) {
    // Client roles are capped to client-safe permissions when evaluated, so only
    // those are being delegated. Portal-only permissions are governed by the
    // `client.manage_access` gate itself, so the granter need not hold them.
    const safe = (p: Permission) => PERMISSION_DEFINITIONS[p].audience === 'both';
    unconditional = unconditional.filter(safe);
    conditional = conditional.filter(safe);
  }

  const missing = missingFrom(granter, unconditional, conditional, resource, options);
  if (missing.length > 0) {
    return fail(
      'grant_exceeds_granter',
      `The granter does not hold: ${missing.join(', ')}.`,
      missing,
    );
  }
  return {
    allowed: true,
    reason: 'granted',
    message: 'Delegation is within the granter scope and permissions.',
    matchedGrant: gateDecision.matchedGrant,
  };
}

/** Boolean form of {@link explainGrantDelegation}. */
export function canGrant(
  granter: Principal,
  role: RoleDefinition,
  target: GrantTarget,
  options?: GrantOptions,
): boolean {
  return explainGrantDelegation(granter, role, target, options).allowed;
}

/**
 * Creating or editing a role definition (role.manage, org scope). The actor must
 * hold every permission in the definition, so editing a role can never silently
 * escalate privileges beyond the editor's own. Client roles may only carry
 * client-safe permissions.
 */
export function explainRoleDefinition(
  actor: Principal,
  definition: Pick<RoleDefinition, 'permissions' | 'participantOnly' | 'isClientRole'>,
  options: EvaluateOptions = {},
): Decision {
  if (
    typeof definition !== 'object' ||
    definition === null ||
    !Array.isArray(definition.permissions) ||
    (definition.participantOnly !== undefined && !Array.isArray(definition.participantOnly))
  ) {
    return fail('role_invalid', 'The role definition is malformed.');
  }
  const resource: ResourceContext = { organizationId: actor?.organizationId, scopes: [] };
  const gate = explain(actor, 'role.manage', resource, options);
  if (!gate.allowed) return gate;

  const unconditional = catalogPermissions(definition.permissions);
  const conditional = catalogPermissions(definition.participantOnly);
  if (
    definition.isClientRole === true &&
    [...unconditional, ...conditional].some(
      (p) => PERMISSION_DEFINITIONS[p].audience === 'internal',
    )
  ) {
    return fail('client_forbidden', 'Client roles cannot contain internal permissions.');
  }
  const missing = missingFrom(
    actor,
    unconditional,
    conditional.filter((p) => !unconditional.includes(p)),
    resource,
    options,
  );
  if (missing.length > 0) {
    return fail(
      'grant_exceeds_granter',
      `The actor does not hold: ${missing.join(', ')}.`,
      missing,
    );
  }
  return {
    allowed: true,
    reason: 'granted',
    message: 'Role definition is within the actor permissions.',
  };
}

export function canDefineRole(
  actor: Principal,
  definition: Pick<RoleDefinition, 'permissions' | 'participantOnly' | 'isClientRole'>,
  options?: EvaluateOptions,
): boolean {
  return explainRoleDefinition(actor, definition, options).allowed;
}
