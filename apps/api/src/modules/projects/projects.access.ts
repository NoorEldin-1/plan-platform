import {
  canLeadProject,
  type Permission,
  type Principal,
  type ProjectAccessRow,
} from '@plan/permissions';

// The pure access rules live in @plan/permissions (the worker evaluates the same rules for scheduled reports).
export {
  canLeadProject,
  canReadProject,
  placementResource,
  projectResource,
  type ProjectAccessRow,
} from '@plan/permissions';

export interface ProjectCapabilities {
  update: boolean;
  archive: boolean;
  deliver: boolean;
  manageMembers: boolean;
  deleteFiles: boolean;
}

/** What the caller may do with a project (the UI shows only these actions; the API re-checks each). */
export function capabilitiesFor(
  principal: Principal,
  project: ProjectAccessRow,
): ProjectCapabilities {
  const has = (p: Permission): boolean => canLeadProject(principal, p, project);
  return {
    update: has('project.update'),
    archive: has('project.archive'),
    deliver: has('project.deliver'),
    manageMembers: has('project.manage_members'),
    deleteFiles: has('file.delete'),
  };
}
