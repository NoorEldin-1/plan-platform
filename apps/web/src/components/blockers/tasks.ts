import type { MyTask } from '../../lib/api/my-work';
import { BLOCKABLE_STATUSES, type BlockerTask } from './flag-blocker-dialog';

/** The person's tasks that can be flagged as blocked right now. */
export function blockerTasksOf(tasks: readonly MyTask[]): BlockerTask[] {
  return tasks
    .filter((t) => BLOCKABLE_STATUSES.has(t.status))
    .map((t) => ({
      id: t.id,
      code: t.code,
      title: t.title,
      version: t.version,
      projectId: t.project.id,
    }));
}
