import { DEFAULT_ROLES, type DefaultRoleKey } from './roles.js';
import type { ScopeRef, ScopeType } from './scope.js';
import type { Grant, MembershipType, Principal, ResourceContext, RoleDefinition } from './types.js';

export const ORG = 'org-1';
export const OTHER_ORG = 'org-2';
export const WS = 'ws-1';
export const DEPT = 'dept-1';
export const PROJECT = 'proj-1';
export const TASK = 'task-1';
export const USER = 'user-1';

/** Full ancestry of the task fixture, broadest to narrowest. */
export const CHAIN: readonly ScopeRef[] = [
  { type: 'workspace', id: WS },
  { type: 'department', id: DEPT },
  { type: 'project', id: PROJECT },
  { type: 'resource', id: TASK },
];

export const SCOPE_IDS: Record<ScopeType, string> = {
  org: ORG,
  workspace: WS,
  department: DEPT,
  project: PROJECT,
  resource: TASK,
};

export const resourceAt = (
  scopes: readonly ScopeRef[] = CHAIN,
  extra: Partial<ResourceContext> = {},
): ResourceContext => ({ organizationId: ORG, scopes, ...extra });

export const grantAt = (
  role: RoleDefinition | DefaultRoleKey,
  scopeType: ScopeType,
  scopeId: string = SCOPE_IDS[scopeType],
  extra: Partial<Grant> = {},
): Grant => ({
  role: typeof role === 'string' ? DEFAULT_ROLES[role] : role,
  scopeType,
  scopeId,
  ...extra,
});

export const principalWith = (
  grants: readonly Grant[],
  overrides: Partial<Principal> = {},
): Principal => ({
  userId: USER,
  organizationId: ORG,
  status: 'active',
  membershipType: 'internal' as MembershipType,
  grants,
  ...overrides,
});
