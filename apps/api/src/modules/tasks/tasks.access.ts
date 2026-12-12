import { can, type Principal, type ResourceContext } from '@plan/permissions';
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

export interface TaskCapabilities {
  update: boolean;
  assign: boolean;
  delete: boolean;
}

/** What the caller may do with a task (the UI shows only these actions; the API re-checks each). */
export function taskCapabilities(
  principal: Principal,
  resource: ResourceContext,
): TaskCapabilities {
  return {
    update: can(principal, 'task.update', resource),
    assign: can(principal, 'task.assign', resource),
    delete: can(principal, 'task.delete', resource),
  };
}
