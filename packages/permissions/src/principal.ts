import { DEFAULT_ROLES, getDefaultRole, type DefaultRoleKey } from './roles.js';
import { isScopeType } from './scope.js';
import type { Grant, MembershipType, Principal, RoleDefinition } from './types.js';

/** Structural shapes of what the membership query returns (kept independent of Prisma's generated types). */
export interface RoleRecord {
  key: string;
  name: string;
  isSystem: boolean;
  permissions: { permission: { key: string } }[];
}

export interface GrantRecord {
  id: string;
  scopeType: string;
  scopeId: string | null;
  role: RoleRecord;
}

export interface MembershipRecord {
  id: string;
  organizationId: string;
  userId: string;
  status: string;
  grants: GrantRecord[];
}

/** Seed/DB role keys that differ from the engine's catalog of record. */
const ROLE_KEY_ALIASES: Readonly<Record<string, DefaultRoleKey>> = { creator: 'creator_designer' };

function engineKey(key: string): DefaultRoleKey | undefined {
  const aliased = ROLE_KEY_ALIASES[key] ?? key;
  return Object.hasOwn(DEFAULT_ROLES, aliased) ? (aliased as DefaultRoleKey) : undefined;
}

/**
 * System roles (`is_system`) are defined by the catalog of record in
 * `@plan/permissions` (permissions, participant-only rules, client flag). Custom
 * roles are defined by their stored `role_permissions`; permission keys outside the
 * catalog are ignored by the engine, so stale rows can never widen access.
 */
export function toRoleDefinition(role: RoleRecord): RoleDefinition {
  const key = role.isSystem ? engineKey(role.key) : undefined;
  if (key) return getDefaultRole(key);
  return {
    key: role.key,
    name: role.name,
    permissions: role.permissions.map((rp) => rp.permission.key),
  };
}

/**
 * Builds the engine principal for ONE organization from an already tenant-scoped,
 * ACTIVE membership. Callers must check status first; this function only maps.
 *
 * - DB scope `organization` becomes engine scope `org` pinned to the organization id.
 * - A membership whose every grant is a client role is a `client` membership
 *   (capped by the engine to client-safe permissions).
 * - `options.membershipType` states the type instead of deriving it (support operators, who have no membership).
 */
export function toPrincipal(
  membership: MembershipRecord,
  options: { membershipType?: MembershipType } = {},
): Principal {
  const grants: Grant[] = [];
  for (const g of membership.grants) {
    const role = toRoleDefinition(g.role);
    if (g.scopeType === 'organization') {
      grants.push({ id: g.id, role, scopeType: 'org', scopeId: membership.organizationId });
    } else if (isScopeType(g.scopeType) && g.scopeId) {
      grants.push({ id: g.id, role, scopeType: g.scopeType, scopeId: g.scopeId });
    }
  }
  const clientOnly = grants.length > 0 && grants.every((g) => g.role.isClientRole === true);
  return {
    userId: membership.userId,
    organizationId: membership.organizationId,
    membershipId: membership.id,
    status: 'active',
    membershipType: options.membershipType ?? (clientOnly ? 'client' : 'internal'),
    grants,
  };
}
