import { PERMISSIONS, PERMISSION_DEFINITIONS, isPermission, type Permission } from './catalog.js';
import {
  CLIENT_SCOPE_TYPES,
  isNonEmptyString,
  isScopeType,
  scopeRank,
  type ScopeType,
} from './scope.js';
import type {
  Decision,
  EvaluateOptions,
  Grant,
  MatchedGrant,
  Principal,
  ResourceContext,
} from './types.js';

/** A resource whose ancestry has been validated: at most one id per scope type. */
export interface NormalizedResource {
  readonly organizationId: string;
  readonly byType: ReadonlyMap<ScopeType, string>;
  readonly participantIds: ReadonlySet<string>;
}

const deny = (
  reason: Exclude<Decision['reason'], 'granted'>,
  message: string,
  permission: string,
): Decision => ({ allowed: false, reason, message, permission });

/**
 * Validates and indexes a resource context. Returns `undefined` for anything
 * malformed so callers fail closed.
 */
export function normalizeResource(resource: unknown): NormalizedResource | undefined {
  if (typeof resource !== 'object' || resource === null) return undefined;
  const r = resource as Partial<ResourceContext>;
  if (!isNonEmptyString(r.organizationId) || !Array.isArray(r.scopes)) return undefined;

  const byType = new Map<ScopeType, string>();
  for (const entry of r.scopes as unknown[]) {
    if (typeof entry !== 'object' || entry === null) return undefined;
    const { type, id } = entry as { type?: unknown; id?: unknown };
    if (!isScopeType(type) || !isNonEmptyString(id)) return undefined;
    if (byType.has(type)) return undefined; // ambiguous chain
    if (type === 'org' && id !== r.organizationId) return undefined;
    byType.set(type, id);
  }
  byType.set('org', r.organizationId);

  let participants: string[] = [];
  if (r.participantIds !== undefined) {
    if (!Array.isArray(r.participantIds)) return undefined;
    participants = (r.participantIds as unknown[]).filter(isNonEmptyString);
  }
  return {
    organizationId: r.organizationId,
    byType,
    participantIds: new Set(participants),
  };
}

function isWellFormedPrincipal(p: unknown): p is Principal {
  if (typeof p !== 'object' || p === null) return false;
  const x = p as Partial<Principal>;
  return (
    isNonEmptyString(x.userId) &&
    isNonEmptyString(x.organizationId) &&
    (x.membershipType === 'internal' ||
      x.membershipType === 'client' ||
      x.membershipType === 'support') &&
    typeof x.status === 'string' &&
    Array.isArray(x.grants)
  );
}

function isWellFormedGrant(g: unknown): g is Grant {
  if (typeof g !== 'object' || g === null) return false;
  const x = g as Partial<Grant>;
  const role = x.role as Partial<Grant['role']> | undefined;
  return (
    isScopeType(x.scopeType) &&
    isNonEmptyString(x.scopeId) &&
    typeof role === 'object' &&
    role !== null &&
    Array.isArray(role.permissions) &&
    (role.participantOnly === undefined || Array.isArray(role.participantOnly))
  );
}

export function isGrantExpired(grant: Grant, now: Date | number): boolean {
  if (grant.expiresAt === undefined || grant.expiresAt === null) return false;
  const expires = new Date(grant.expiresAt).getTime();
  if (Number.isNaN(expires)) return true; // unparseable expiry fails closed
  return expires <= new Date(now).getTime();
}

/** Does the grant's scope node appear in the resource's ancestry (or is it the org)? */
export function grantCoversResource(grant: Grant, resource: NormalizedResource): boolean {
  return resource.byType.get(grant.scopeType) === grant.scopeId;
}

/** Is the grant restricted to client-safe behaviour for this principal? */
function clientRestricted(principal: Principal, grant: Grant): boolean {
  return principal.membershipType === 'client' || grant.role.isClientRole === true;
}

function matched(grant: Grant, conditional: boolean): MatchedGrant {
  return {
    roleKey: grant.role.key,
    scopeType: grant.scopeType,
    scopeId: grant.scopeId,
    conditional,
  };
}

/**
 * Core decision with a human-readable reason. Deny by default: every malformed
 * input, inactive membership, foreign tenant, unknown permission or missing
 * grant results in `allowed: false`. Never throws on bad data.
 */
export function explain(
  principal: Principal,
  permission: Permission,
  resource: ResourceContext,
  options: EvaluateOptions = {},
): Decision {
  if (!isPermission(permission)) {
    return deny('unknown_permission', 'The permission is not in the catalog.', String(permission));
  }
  if (!isWellFormedPrincipal(principal)) {
    return deny('invalid_principal', 'The principal is malformed.', permission);
  }
  if (principal.status !== 'active') {
    return deny(
      'membership_not_active',
      `Membership is ${String(principal.status)}; all access is denied.`,
      permission,
    );
  }
  const target = normalizeResource(resource);
  if (!target) {
    return deny('invalid_resource', 'The resource context is malformed.', permission);
  }
  if (target.organizationId !== principal.organizationId) {
    return deny(
      'organization_mismatch',
      'The resource belongs to a different organization.',
      permission,
    );
  }

  const definition = PERMISSION_DEFINITIONS[permission];
  if (principal.membershipType === 'client' && definition.audience === 'internal') {
    return deny(
      'client_forbidden',
      'Client memberships never receive internal permissions.',
      permission,
    );
  }

  const now = options.now ?? Date.now();
  const narrowestRank = scopeRank(definition.narrowestScope);
  let sawTooNarrow = false;
  let sawNeedsParticipant = false;

  for (const grant of principal.grants) {
    if (!isWellFormedGrant(grant) || isGrantExpired(grant, now)) continue;
    if (!grantCoversResource(grant, target)) continue;

    const unconditional = grant.role.permissions.includes(permission);
    const conditional = !unconditional && (grant.role.participantOnly ?? []).includes(permission);
    if (!unconditional && !conditional) continue;

    if (clientRestricted(principal, grant)) {
      if (definition.audience === 'internal') continue;
      if (!CLIENT_SCOPE_TYPES.includes(grant.scopeType)) continue;
    }
    if (scopeRank(grant.scopeType) > narrowestRank) {
      sawTooNarrow = true;
      continue;
    }
    if (conditional && !target.participantIds.has(principal.userId)) {
      sawNeedsParticipant = true;
      continue;
    }
    return {
      allowed: true,
      reason: 'granted',
      message: `Granted by role "${grant.role.key}" at ${grant.scopeType} scope.`,
      permission,
      matchedGrant: matched(grant, conditional),
    };
  }

  if (sawNeedsParticipant) {
    return deny(
      'participant_required',
      'The permission is only granted on resources the user participates in.',
      permission,
    );
  }
  if (sawTooNarrow) {
    return deny(
      'permission_scope_too_narrow',
      `A grant contains the permission but is scoped narrower than "${definition.narrowestScope}".`,
      permission,
    );
  }
  return deny('no_matching_grant', 'No grant covers this permission on this resource.', permission);
}

/** Deny-by-default boolean check. */
export function can(
  principal: Principal,
  permission: Permission,
  resource: ResourceContext,
  options?: EvaluateOptions,
): boolean {
  return explain(principal, permission, resource, options).allowed;
}

/** All catalog permissions the principal holds on the resource (for permission-aware UI). */
export function effectivePermissions(
  principal: Principal,
  resource: ResourceContext,
  options?: EvaluateOptions,
): Permission[] {
  return PERMISSIONS.filter((permission) => can(principal, permission, resource, options));
}

/** Convenience: a resource context for an org-level action. */
export function orgResource(organizationId: string): ResourceContext {
  return { organizationId, scopes: [] };
}
