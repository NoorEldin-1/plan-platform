import type { Tx } from '@plan/database';
import { progressRatio } from '@plan/validation';

export interface ProjectProgress {
  completed: number;
  eligible: number;
  ratio: number | null;
}

/**
 * Default project progress: completed LEAF tasks / eligible LEAF tasks. A task with live subtasks is not a leaf
 * (its subtasks count instead of it); cancelled and deleted tasks are not eligible. `ratio` is null when nothing
 * is eligible. Used by the project detail so progress follows task changes through one path.
 */
export async function projectTaskProgress(
  tx: Tx,
  organizationId: string,
  projectId: string,
): Promise<ProjectProgress> {
  const leaf = {
    organizationId,
    projectId,
    deletedAt: null,
    children: { none: { deletedAt: null } },
  } as const;
  const [eligible, completed] = await Promise.all([
    tx.task.count({ where: { ...leaf, status: { not: 'cancelled' } } }),
    tx.task.count({ where: { ...leaf, status: 'completed' } }),
  ]);
  return { completed, eligible, ratio: progressRatio(completed, eligible) };
}
