import { z } from 'zod';
import { uuid } from '../org/index.js';
import { recurrenceInput } from './recurrence.js';
import { INITIAL_TASK_STATUSES, TASK_LIMITS, TASK_PRIORITIES, normalizeTags } from './index.js';

// ---------------------------------------------------------------------------
// Task templates. A template is a named blueprint of a task inside one project; creating a task "from" it goes
// through the normal task rules, and a template may also carry a recurrence (see ./recurrence.ts).
// ---------------------------------------------------------------------------

export const TEMPLATE_LIMITS = {
  name: 120,
  perProject: 100,
  dueOffsetDays: 365,
} as const;

const text = (max: number) => z.string().trim().min(1, 'required').max(max);

/** The task fields a template fixes. Dates are relative: the due date is a number of days after the creation day. */
export const taskBlueprint = z
  .object({
    title: text(TASK_LIMITS.title),
    description: z.string().max(TASK_LIMITS.description).optional(),
    status: z.enum(INITIAL_TASK_STATUSES).default('backlog'),
    priority: z.enum(TASK_PRIORITIES).default('normal'),
    assigneeMembershipIds: z.array(uuid).max(TASK_LIMITS.assignees).optional(),
    estimateMinutes: z.number().int().min(0).max(TASK_LIMITS.estimateMinutes).optional(),
    tags: z
      .array(z.string().trim().min(1).max(TASK_LIMITS.tagLength))
      .max(TASK_LIMITS.tags)
      .transform(normalizeTags)
      .optional(),
    acceptanceCriteria: z
      .array(text(TASK_LIMITS.criterionLength))
      .max(TASK_LIMITS.criteria)
      .optional(),
    checklist: z
      .array(text(TASK_LIMITS.checklistTextLength))
      .max(TASK_LIMITS.checklistItems)
      .optional(),
    /** Due date = the day the task is created (or the occurrence day) plus this many days. */
    dueOffsetDays: z.number().int().min(0).max(TEMPLATE_LIMITS.dueOffsetDays).optional(),
  })
  .strict();
export type TaskBlueprint = z.output<typeof taskBlueprint>;

export const createTaskTemplate = z
  .object({
    name: text(TEMPLATE_LIMITS.name),
    blueprint: taskBlueprint,
    /** Omitted: not recurring. */
    recurrence: recurrenceInput.optional(),
  })
  .strict();
export type CreateTaskTemplateInput = z.output<typeof createTaskTemplate>;

/** `recurrence: null` stops the repetition and forgets the rule. */
export const updateTaskTemplate = z
  .object({
    name: text(TEMPLATE_LIMITS.name).optional(),
    blueprint: taskBlueprint.optional(),
    recurrence: recurrenceInput.nullable().optional(),
    expectedVersion: z.number().int().min(1),
  })
  .strict()
  .superRefine((v, ctx) => {
    const { expectedVersion: _v, ...changes } = v;
    if (Object.values(changes).every((x) => x === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'at least one field must change' });
    }
  });
export type UpdateTaskTemplateInput = z.output<typeof updateTaskTemplate>;

export const deleteTaskTemplateQuery = z.object({
  expectedVersion: z.coerce.number().int().min(1),
});
export type DeleteTaskTemplateQuery = z.output<typeof deleteTaskTemplateQuery>;

/** Optional overrides when a task is created from a template. */
export const instantiateTaskTemplate = z
  .object({
    title: text(TASK_LIMITS.title).optional(),
    dueDate: z.iso.date().nullable().optional(),
    assigneeMembershipIds: z.array(uuid).max(TASK_LIMITS.assignees).optional(),
  })
  .strict();
export type InstantiateTaskTemplateInput = z.output<typeof instantiateTaskTemplate>;
