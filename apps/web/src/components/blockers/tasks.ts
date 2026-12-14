import type { MyTask } from '../../lib/api/my-work';
import type { BlockerTask } from './flag-blocker-dialog';

/**
 * Task states the state machine lets a person block (kept short here; the API still decides). It lives in this plain
 * module, not in the 'use client' dialog: a server component importing a value from a client module gets a client
 * reference instead of the Set (`.has is not a function` at render time).
 */
export const BLOCKABLE_STATUSES: ReadonlySet<string> = new Set([
  'todo',
  'in_progress',
  'changes_requested',
]);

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
