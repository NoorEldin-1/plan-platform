import { can, canLeadProject, type Principal, type ResourceContext } from '@plan/permissions';
import { projectResource } from '../projects/index.js';
import type { ProjectAccessRow } from '../projects/projects.access.js';

/**
 * The resource a task permission is evaluated on: the project's ancestry plus the task's PARTICIPANTS (assignees
 * and creator, as user ids). Roles that hold `task.update` / `task.transition` / `task.submit` "only on tasks they
 * participate in" (participantOnly) get them through `participantIds`.
 */
export function taskResource(
  project: ProjectAccessRow,
  participantUserIds: readonly string[],
): ResourceContext {
  return { ...projectResource(project), participantIds: [...new Set(participantUserIds)] };
}

/**
 * Deleting a task belongs to the people who run its project: its owner, its managers (or somebody given a managing
 * role on it) and the owners of the organization. Being assigned to the task, or having created it, is not enough.
 */
export function canDeleteTasks(principal: Principal, project: ProjectAccessRow): boolean {
  return canLeadProject(principal, 'project.update', project);
}

/**
 * The same people answer for the work of the project, so they review every task in it, their own too: a project whose
 * only reviewer is away does not stop. Everybody else needs somebody else's eyes. The history names who completed it.
 */
export const reviewsWholeProject = canDeleteTasks;

export interface TaskCapabilities {
  update: boolean;
  assign: boolean;
  delete: boolean;
}

/** What the caller may do with a task (the UI shows only these actions; the API re-checks each). */
export function taskCapabilities(
  principal: Principal,
  project: ProjectAccessRow,
  resource: ResourceContext,
): TaskCapabilities {
  return {
    update: can(principal, 'task.update', resource),
    assign: can(principal, 'task.assign', resource),
    delete: canDeleteTasks(principal, project),
  };
}
