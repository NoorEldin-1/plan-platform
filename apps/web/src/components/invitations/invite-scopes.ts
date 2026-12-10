/**
 * Which scopes a role can be granted at, so the invite dialog only offers combinations the API accepts
 * (the API stays the authority: it re-checks delegation and answers DELEGATION_DENIED otherwise).
 *
 * System roles follow the catalog of record in `@plan/permissions` (`grantableScopes`); a unit test compares
 * this table with it, so drift is caught. Custom roles can be granted at any scope an invitation supports.
 */
export type InviteScopeKind = 'organization' | 'workspace' | 'department';

export const ALL_INVITE_SCOPES: readonly InviteScopeKind[] = [
  'organization',
  'workspace',
  'department',
];

const SYSTEM_ROLE_SCOPES: Readonly<Record<string, readonly InviteScopeKind[]>> = {
  executive: ['organization', 'workspace'],
  department_manager: ['department'],
  project_manager: [], // project scope only: invitations cannot target a project yet (Phase 2)
  team_lead: ['department'],
  employee: ['department'],
  marketing_manager: ['workspace', 'department'],
  creator_designer: ['workspace', 'department'],
  publisher: ['workspace', 'department'],
  client: [], // project/resource scope only
};

export interface InviteRole {
  id: string;
  key: string;
  name: string;
  isSystem?: boolean;
}

/** Scopes an invitation to this role can target; empty means the role cannot be offered by invitation. */
export function inviteScopesFor(role: InviteRole): readonly InviteScopeKind[] {
  if (role.isSystem === false) return ALL_INVITE_SCOPES;
  if (role.key === 'owner') return []; // handed over through ownership transfer
  const known = SYSTEM_ROLE_SCOPES[role.key];
  return known ?? ALL_INVITE_SCOPES;
}

/** Roles that can be offered at all. */
export function invitableRoles<T extends InviteRole>(roles: readonly T[]): T[] {
  return roles.filter((r) => inviteScopesFor(r).length > 0);
}
