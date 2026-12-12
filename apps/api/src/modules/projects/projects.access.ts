import { can, type Principal, type ResourceContext, type ScopeRef } from '@plan/permissions';
import type { Permission } from '@plan/permissions';

/** The columns access decisions need. */
export interface ProjectAccessRow {
  id: string;
  organizationId: string;
  workspaceId: string | null;
  departmentId: string | null;
  ownerMembershipId: string;
  visibility: 'members' | 'org' | 'portal';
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

/**
 * May the principal see this project?
 *  - staff only (client portal access arrives with task 3.11);
 *  - needs `project.read` on the project;
 *  - `org` visibility: everyone who may read;
 *  - `members` / `portal` visibility: the owner, project members, and oversight roles
 *    (`project.manage_members` or `report.read` on the project).
 */
export function canReadProject(
  principal: Principal,
  project: ProjectAccessRow,
  isMember: boolean,
): boolean {
  if (principal.membershipType !== 'internal') return false;
  const resource = projectResource(project);
  if (!can(principal, 'project.read', resource)) return false;
  if (project.visibility === 'org') return true;
  if (isMember || project.ownerMembershipId === principal.membershipId) return true;
  return (
    can(principal, 'project.manage_members', resource) || can(principal, 'report.read', resource)
  );
}

export interface ProjectCapabilities {
  update: boolean;
  archive: boolean;
  deliver: boolean;
  manageMembers: boolean;
}

/** What the caller may do with a project (the UI shows only these actions; the API re-checks each). */
export function capabilitiesFor(
  principal: Principal,
  project: ProjectAccessRow,
): ProjectCapabilities {
  const resource = projectResource(project);
  const has = (p: Permission): boolean => can(principal, p, resource);
  return {
    update: has('project.update'),
    archive: has('project.archive'),
    deliver: has('project.deliver'),
    manageMembers: has('project.manage_members'),
  };
}
