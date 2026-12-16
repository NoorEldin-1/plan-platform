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
  marketing_manager: ['organization', 'workspace', 'department'],
  creator_designer: ['organization', 'workspace', 'department'],
  publisher: ['organization', 'workspace', 'department'],
  client: [], // project/resource scope only
};

export interface InviteRole {
  id: string;
  key: string;
  name: string;
  isSystem?: boolean;
  /** Permission keys of the role, when known (a role that opens the client portal is a guest role). */
  permissions?: readonly string[];
}

/** Scopes an invitation to this role can target; empty means the role cannot be offered by invitation. */
export function inviteScopesFor(role: InviteRole): readonly InviteScopeKind[] {
  if (role.isSystem === false) return ALL_INVITE_SCOPES;
  if (role.key === 'owner') return []; // handed over through ownership transfer
  // Seeded organizations store the creator role as 'creator' (see ROLE_KEY_ALIASES in @plan/permissions).
  const known = SYSTEM_ROLE_SCOPES[role.key === 'creator' ? 'creator_designer' : role.key];
  return known ?? ALL_INVITE_SCOPES;
}

/** A guest or client role: the system client role, or any role that opens the client portal. */
export function isGuestRole(role: InviteRole): boolean {
  return (
    (role.isSystem !== false && role.key === 'client') ||
    (role.permissions ?? []).includes('client.portal_access')
  );
}

/** Roles that can be offered at all. */
export function invitableRoles<T extends InviteRole>(roles: readonly T[]): T[] {
  return roles.filter((r) => inviteScopesFor(r).length > 0);
}
