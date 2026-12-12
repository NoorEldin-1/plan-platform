import {
  DEFAULT_ROLES,
  can,
  getDefaultRole,
  isScopeType,
  orgResource,
  type DefaultRoleKey,
  type Grant,
  type Permission,
  type Principal,
  type RoleDefinition,
} from '@plan/permissions';

/** One grant of the member who scheduled a job, as `plan_publishing_member_grants` returns it. */
export interface MemberGrantRow {
  user_id: string;
  grant_id: string;
  scope_type: string;
  scope_id: string | null;
  role_key: string;
  role_name: string;
  is_system: boolean;
  permission_keys: string[];
}

/** Seed/DB role keys that differ from the catalog of record (same aliases as the API's principal builder). */
const ROLE_KEY_ALIASES: Readonly<Record<string, DefaultRoleKey>> = { creator: 'creator_designer' };

function roleOf(row: MemberGrantRow): RoleDefinition {
  const aliased = ROLE_KEY_ALIASES[row.role_key] ?? row.role_key;
  if (row.is_system && Object.hasOwn(DEFAULT_ROLES, aliased)) {
    return getDefaultRole(aliased as DefaultRoleKey);
  }
  // custom roles are their stored permissions (keys outside the catalog are ignored by the engine)
  return {
    key: row.role_key,
    name: row.role_name,
    permissions: row.permission_keys as Permission[],
  };
}

/**
 * The engine principal of an ACTIVE membership, built exactly like the API builds it per request (no rows = the
 * membership is not active any more: nothing is allowed).
 */
export function principalFrom(
  organizationId: string,
  membershipId: string,
  rows: MemberGrantRow[],
): Principal | null {
  const first = rows[0];
  if (!first) return null;
  const grants: Grant[] = [];
  for (const g of rows) {
    const role = roleOf(g);
    if (g.scope_type === 'organization') {
      grants.push({ id: g.grant_id, role, scopeType: 'org', scopeId: organizationId });
    } else if (isScopeType(g.scope_type) && g.scope_id) {
      grants.push({ id: g.grant_id, role, scopeType: g.scope_type, scopeId: g.scope_id });
    }
  }
  const clientOnly = grants.length > 0 && grants.every((g) => g.role.isClientRole === true);
  return {
    userId: first.user_id,
    organizationId,
    membershipId,
    status: 'active',
    membershipType: clientOnly ? 'client' : 'internal',
    grants,
  };
}

/** Whether the member who scheduled may still schedule (and so publish) at run time. */
export function mayStillPublish(
  organizationId: string,
  membershipId: string,
  rows: MemberGrantRow[],
): boolean {
  const principal = principalFrom(organizationId, membershipId, rows);
  return principal !== null && can(principal, 'social.schedule', orgResource(organizationId));
}
