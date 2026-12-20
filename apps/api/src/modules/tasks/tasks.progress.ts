import type { Tx } from '@plan/database';
import { progressRatio } from '@plan/validation';
import { procedureRatios } from '../procedures/progress.service.js';

export interface ProjectProgress {
  completed: number;
  eligible: number;
  ratio: number | null;
}

/** A live leaf task: not deleted and without live subtasks (the subtasks count instead of the parent). */
const leafWhere = (organizationId: string, projectIds: string[]) =>
  ({
    organizationId,
    projectId: { in: projectIds },
    deletedAt: null,
    children: { none: { deletedAt: null } },
  }) as const;

/**
 * Default project progress for many projects at once (executive dashboard, task 2.13): completed LEAF tasks /
 * eligible LEAF tasks per project. Cancelled and deleted tasks are not eligible. `ratio` is null when nothing is
 * eligible (the spec's empty result for a zero denominator). Every id gets an entry.
 */
export async function projectsTaskProgress(
  tx: Tx,
  organizationId: string,
  projectIds: string[],
): Promise<Map<string, ProjectProgress>> {
  const out = new Map<string, ProjectProgress>(
    projectIds.map((id) => [id, { completed: 0, eligible: 0, ratio: null }]),
  );
  if (projectIds.length === 0) return out;
  const rows = await tx.task.groupBy({
    by: ['projectId', 'status'],
    where: { ...leafWhere(organizationId, projectIds), status: { not: 'cancelled' } },
    _count: { _all: true },
  });
  for (const r of rows) {
    const p = out.get(r.projectId);
    if (!p) continue;
    p.eligible += r._count._all;
    if (r.status === 'completed') p.completed += r._count._all;
  }
  for (const p of out.values()) p.ratio = progressRatio(p.completed, p.eligible);
  // Procedure projects (v1.2) show their calculated procedure progress instead of the task ratio.
  for (const [id, ratio] of await procedureRatios(tx, organizationId, projectIds)) {
    const p = out.get(id);
    if (p) p.ratio = ratio;
  }
  return out;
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
  const progress = await projectsTaskProgress(tx, organizationId, [projectId]);
  return progress.get(projectId) as ProjectProgress;
}
