import type { Tx } from '@plan/database';
import { can, type Principal } from '@plan/permissions';
import { canReadProject, projectResource } from '../../projects/projects.access.js';

/** A task as the integrations (comments, files, realtime) need to decide access. */
export interface TaskAccess {
  taskId: string;
  code: string;
  title: string;
  projectId: string;
  archived: boolean;
  /** The SAME rule as `GET /tasks/:id`: the project is visible to the caller AND they hold `task.read` on it. Never throws. */
  canRead(subject: { principal: Principal; membershipId: string }): boolean;
  /** Same as `canRead` plus the right to update the project (moderating other people's comments). */
  canModerate(subject: { principal: Principal; membershipId: string }): boolean;
}

/** Resolves a live task in the organization (no authorization here), or null. */
export async function loadTaskAccess(
  tx: Tx,
  organizationId: string,
  taskId: string,
): Promise<TaskAccess | null> {
  const task = await tx.task.findFirst({
    where: { id: taskId, organizationId, deletedAt: null },
    select: { id: true, code: true, title: true, projectId: true },
  });
  if (!task) return null;
  const project = await tx.project.findFirst({
    where: { id: task.projectId, organizationId },
    include: { members: { select: { membershipId: true } } },
  });
  if (!project) return null;
  const canRead: TaskAccess['canRead'] = (s) =>
    canReadProject(
      s.principal,
      project,
      project.members.some((m) => m.membershipId === s.membershipId),
    ) && can(s.principal, 'task.read', projectResource(project));
  return {
    taskId: task.id,
    code: task.code,
    title: task.title,
    projectId: project.id,
    archived: project.status === 'archived',
    canRead,
    canModerate: (s) => canRead(s) && can(s.principal, 'project.update', projectResource(project)),
  };
}
