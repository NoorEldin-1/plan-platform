import { z } from 'zod';
import { uuid } from '../org/index.js';
import { TASK_STATUSES } from '../tasks/index.js';

// ---------------------------------------------------------------------------
// Task state machine (task 2.3). Request bodies shared by the API and the web client.
// ---------------------------------------------------------------------------

export const TRANSITION_LIMITS = {
  reason: 2000,
  note: 2000,
  /** Files and deliverable versions together in one submission. */
  submissionItems: 50,
  templateKey: 100,
} as const;

const expectedVersion = z.number().int().min(1);
const reason = z.string().trim().min(1).max(TRANSITION_LIMITS.reason);

/**
 * `POST /tasks/:id/transitions`. `reason` is required for blocking, requesting changes, cancelling, restoring
 * and reopening. `reviewDueAt` (claiming a review) sets the review deadline; `approvalTemplateKey` picks the
 * approval policy when passing a review and more than one policy exists.
 */
export const transitionTask = z
  .object({
    to: z.enum(TASK_STATUSES),
    expectedVersion,
    reason: reason.optional(),
    reviewDueAt: z.iso.datetime().optional(),
    approvalTemplateKey: z.string().trim().min(1).max(TRANSITION_LIMITS.templateKey).optional(),
  })
  .strict();
export type TransitionTaskInput = z.output<typeof transitionTask>;

/** `POST /tasks/:id/submit`: the frozen submission references exact files / deliverable versions. */
export const submitTask = z
  .object({
    expectedVersion,
    note: z.string().trim().max(TRANSITION_LIMITS.note).optional(),
    /** Clean files attached to the task. */
    fileIds: z.array(uuid).max(TRANSITION_LIMITS.submissionItems).default([]),
    /** Versions of the project's deliverables (their file is what is frozen). */
    deliverableVersionIds: z.array(uuid).max(TRANSITION_LIMITS.submissionItems).default([]),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.fileIds.length + v.deliverableVersionIds.length > TRANSITION_LIMITS.submissionItems) {
      ctx.addIssue({
        code: 'custom',
        path: ['fileIds'],
        message: `at most ${TRANSITION_LIMITS.submissionItems} items per submission`,
      });
    }
  });
export type SubmitTaskInput = z.output<typeof submitTask>;

export const taskHistoryQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type TaskHistoryQuery = z.output<typeof taskHistoryQuery>;
