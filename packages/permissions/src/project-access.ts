import type { Permission } from './catalog.js';
import { can } from './evaluate.js';
import { isActiveOwner } from './owners.js';
import type { ScopeRef } from './scope.js';
import type { Principal, ResourceContext } from './types.js';

/** The columns access decisions need. */
export interface ProjectAccessRow {
  id: string;
  organizationId: string;
  workspaceId: string | null;
  departmentId: string | null;
  ownerMembershipId: string;
  visibility: 'members' | 'org' | 'portal';
  /** Set on a deleted project: nobody can read it. */
  deletedAt: Date | null;
}

/** The project and its ancestry: workspace > department > project. */
export function projectResource(p: ProjectAccessRow): ResourceContext {
  const scopes: ScopeRef[] = [];
  if (p.workspaceId) scopes.push({ type: 'workspace', id: p.workspaceId });
  if (p.departmentId) scopes.push({ type: 'department', id: p.departmentId });
  scopes.push({ type: 'project', id: p.id });
  return { organizationId: p.organizationId, scopes };
}

/** Where a project WILL live (before it has an id): used to authorize creation. */
export function placementResource(
  organizationId: string,
  workspaceId: string | null | undefined,
  departmentId: string | null | undefined,
): ResourceContext {
  const scopes: ScopeRef[] = [];
  if (workspaceId) scopes.push({ type: 'workspace', id: workspaceId });
  if (departmentId) scopes.push({ type: 'department', id: departmentId });
  return { organizationId, scopes };
}

/** Only the grants that speak for THIS project: its owner/managers, a role given on it, and the organization owner's. */
function leadGrants(principal: Principal, projectId: string): Principal {
  if (isActiveOwner(principal)) return principal;
  return {
    ...principal,
    grants: principal.grants.filter((g) => g.scopeType === 'project' && g.scopeId === projectId),
  };
}

/**
 * May the principal see this project?
 *  - staff only (clients use the portal);
 *  - needs `project.read` on the project;
 *  - must be IN the project (its owner, a member, or holding a role on it) or be an owner of the organization.
 * A wide role (executive, department manager) and the stored `visibility` open nothing by themselves.
 */
export function canReadProject(
  principal: Principal,
  project: ProjectAccessRow,
  isMember: boolean,
): boolean {
  if (principal.membershipType !== 'internal' || project.deletedAt) return false;
  const resource = projectResource(project);
  if (!can(principal, 'project.read', resource)) return false;
  if (isMember || project.ownerMembershipId === principal.membershipId) return true;
  return can(leadGrants(principal, project.id), 'project.read', resource);
}

/**
 * May the principal change the project itself (details, plan, team, status, delete)? Only its owner, its managers
 * (or somebody given a managing role on it) and the owners of the organization; a role held elsewhere is not enough.
 */
export function canLeadProject(
  principal: Principal,
  permission: Permission,
  project: ProjectAccessRow,
): boolean {
  return can(leadGrants(principal, project.id), permission, projectResource(project));
}
