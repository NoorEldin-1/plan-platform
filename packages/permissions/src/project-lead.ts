import type { Permission } from './catalog.js';
import type { Grant, Principal, RoleDefinition } from './types.js';

/**
 * What the owner and the managers of a project may do IN THAT PROJECT, whatever their role in the organization is:
 * see everything in it (budget, reports, secrets of its test accounts) and run it. Nothing here reaches outside the
 * project, and giving roles to people is not part of it.
 */
export const PROJECT_LEAD_PERMISSIONS: readonly Permission[] = [
  'project.read',
  'project.update',
  'project.archive',
  'project.manage_members',
  'project.manage_budget',
  'project.deliver',
  'task.read',
  'task.create',
  'task.update',
  'task.assign',
  'task.transition',
  'task.submit',
  'comment.create',
  'file.read',
  'file.upload',
  'report.read',
  'procedure.read',
  'project_stage.update',
  'project_profile.manage',
  'project_secret.reveal',
  'client.manage_access',
];

const PROJECT_LEAD: RoleDefinition = Object.freeze({
  key: 'project_lead',
  permissions: PROJECT_LEAD_PERMISSIONS,
});

/** The principal with project-scoped access to the projects it owns or manages. Client principals never get it. */
export function withProjectLead(principal: Principal, projectIds: readonly string[]): Principal {
  if (principal.membershipType !== 'internal' || projectIds.length === 0) return principal;
  const lead: Grant[] = [...new Set(projectIds)].map((id) => ({
    id: `project_lead:${id}`,
    role: PROJECT_LEAD,
    scopeType: 'project',
    scopeId: id,
  }));
  return { ...principal, grants: [...principal.grants, ...lead] };
}
