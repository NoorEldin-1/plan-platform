import { z } from 'zod';
import { uuid } from '../org/index.js';
import { TASK_LIMITS, TASK_PRIORITIES, TASK_STATUSES, normalizeTags } from './index.js';

// ---------------------------------------------------------------------------
// Bulk edit of tasks from the list and the backlog. One request names the tasks (with the version each was
// read at) and the changes to apply to all of them; every task is then handled on its own, under the same
// permission, state-machine and concurrency rules as a single edit, and the answer says which ones went through.
// ---------------------------------------------------------------------------

export const BULK_LIMITS = { items: 100, reason: 2000 } as const;

const dateOnly = z.iso.date();
const tagList = z
  .array(z.string().trim().min(1).max(TASK_LIMITS.tagLength))
  .min(1)
  .max(TASK_LIMITS.tags)
  .transform(normalizeTags);

export const bulkTaskChanges = z
  .object({
    /** Moves every task through the state machine (a reason is needed for the moves that require one;
     * for `submitted` it is the note about what was done). */
    status: z.enum(TASK_STATUSES).optional(),
    reason: z.string().trim().min(1).max(BULK_LIMITS.reason).optional(),
    priority: z.enum(TASK_PRIORITIES).optional(),
    /** `set` replaces the assignees, `add` / `remove` change them by the given members. */
    assignees: z
      .object({
        mode: z.enum(['set', 'add', 'remove']),
        membershipIds: z.array(uuid).max(TASK_LIMITS.assignees),
      })
      .strict()
      .refine(
        (v) => v.mode === 'set' || v.membershipIds.length > 0,
        'at least one member is needed',
      )
      .optional(),
    startDate: dateOnly.nullable().optional(),
    dueDate: dateOnly.nullable().optional(),
    /** Labels (tags) to add to / remove from every task. */
    addTags: tagList.optional(),
    removeTags: tagList.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const { reason, ...changes } = v;
    if (Object.values(changes).every((x) => x === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'at least one change is needed' });
    }
    if (reason !== undefined && v.status === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['reason'],
        message: 'a reason goes with a status change',
      });
    }
    if (v.startDate && v.dueDate && v.dueDate < v.startDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['dueDate'],
        message: 'due date must be on or after the start date',
      });
    }
  });
export type BulkTaskChanges = z.output<typeof bulkTaskChanges>;

export const bulkUpdateTasks = z
  .object({
    items: z
      .array(z.object({ id: uuid, expectedVersion: z.number().int().min(1) }).strict())
      .min(1)
      .max(BULK_LIMITS.items)
      .refine((items) => new Set(items.map((i) => i.id)).size === items.length, 'duplicate tasks'),
    changes: bulkTaskChanges,
  })
  .strict();
export type BulkUpdateTasksInput = z.output<typeof bulkUpdateTasks>;
