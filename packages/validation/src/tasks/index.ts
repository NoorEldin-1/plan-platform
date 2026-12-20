import { z } from 'zod';
import { listQuery, uuid } from '../org/index.js';

// ---------------------------------------------------------------------------
// Tasks core (task 2.2). Pure rules shared by the API and the web client.
// ---------------------------------------------------------------------------

/** Spec p.5 workflow states. Tasks 2.3 owns the transitions; 2.2 only ever creates a task in an initial state. */
export const TASK_STATUSES = [
  'backlog',
  'todo',
  'in_progress',
  'submitted',
  'in_review',
  'pending_approval',
  'changes_requested',
  'completed',
  'blocked',
  'cancelled',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** A task can only be created in a planning state. */
export const INITIAL_TASK_STATUSES = ['backlog', 'todo'] as const;

export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const CUSTOM_FIELD_TYPES = ['text', 'number', 'date', 'boolean', 'select'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export const TASK_LIMITS = {
  title: 300,
  description: 20000,
  tags: 20,
  tagLength: 40,
  criteria: 30,
  criterionLength: 500,
  checklistItems: 100,
  checklistTextLength: 500,
  assignees: 20,
  estimateMinutes: 600_000,
  customFields: 50,
  customText: 2000,
  selectOptions: 50,
} as const;

const text = (max: number) => z.string().trim().min(1, 'required').max(max);
const dateOnly = z.iso.date();
const expectedVersion = z.number().int().min(1);

/** Tags are trimmed, de-duplicated case-insensitively (first spelling wins) and kept in the given order. */
export function normalizeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim();
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

const tagList = z
  .array(z.string().trim().min(1).max(TASK_LIMITS.tagLength))
  .max(TASK_LIMITS.tags)
  .transform(normalizeTags);

const criterion = z
  .object({
    id: uuid.optional(),
    text: text(TASK_LIMITS.criterionLength),
    done: z.boolean().default(false),
  })
  .strict();
const criteriaList = z.array(criterion).max(TASK_LIMITS.criteria);
export type AcceptanceCriterionInput = z.output<typeof criterion>;

const customFieldValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const customFieldsPatch = z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), customFieldValue);

const assigneeList = z.array(uuid).max(TASK_LIMITS.assignees);

// ---------------------------------------------------------------------------
// Custom fields (typed, validated)
// ---------------------------------------------------------------------------

const fieldKey = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lower-case letters, digits and _');
const selectOption = z
  .object({
    value: z.string().trim().min(1).max(60),
    label: text(120),
    labelAr: z.string().trim().max(120).optional(),
  })
  .strict();
export interface SelectOption {
  value: string;
  label: string;
  labelAr?: string | undefined;
}

export const createCustomField = z
  .object({
    key: fieldKey,
    label: text(120),
    labelAr: z.string().trim().max(120).optional(),
    type: z.enum(CUSTOM_FIELD_TYPES),
    options: z.array(selectOption).max(TASK_LIMITS.selectOptions).default([]),
    required: z.boolean().default(false),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.type === 'select' && v.options.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'a select field needs at least one option',
      });
    }
    if (v.type !== 'select' && v.options.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'only a select field has options',
      });
    }
    const seen = new Set<string>();
    v.options.forEach((o, i) => {
      if (seen.has(o.value))
        ctx.addIssue({
          code: 'custom',
          path: ['options', i, 'value'],
          message: 'option values must be unique',
        });
      seen.add(o.value);
    });
  });
export type CreateCustomFieldInput = z.output<typeof createCustomField>;

/** `key` and `type` are immutable. */
export const updateCustomField = z
  .object({
    label: text(120).optional(),
    labelAr: z.string().trim().max(120).nullable().optional(),
    options: z.array(selectOption).max(TASK_LIMITS.selectOptions).optional(),
    required: z.boolean().optional(),
    position: z.number().int().min(0).max(1000).optional(),
    archived: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'at least one field must change');
export type UpdateCustomFieldInput = z.output<typeof updateCustomField>;

export interface CustomFieldDef {
  key: string;
  type: CustomFieldType;
  required: boolean;
  options: readonly SelectOption[];
}

export type CustomFieldValue = string | number | boolean;

export type CustomFieldCheck =
  { ok: true; value: CustomFieldValue } | { ok: false; message: string };

/** Checks one value against its definition. `null` (clearing) is handled by the caller. */
export function checkCustomFieldValue(def: CustomFieldDef, value: unknown): CustomFieldCheck {
  switch (def.type) {
    case 'text': {
      if (typeof value !== 'string') return { ok: false, message: 'expected text' };
      const v = value.trim();
      if (v.length === 0) return { ok: false, message: 'must not be empty' };
      if (v.length > TASK_LIMITS.customText) return { ok: false, message: 'is too long' };
      return { ok: true, value: v };
    }
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e12
        ? { ok: true, value }
        : { ok: false, message: 'expected a finite number' };
    case 'boolean':
      return typeof value === 'boolean'
        ? { ok: true, value }
        : { ok: false, message: 'expected true or false' };
    case 'date': {
      if (typeof value !== 'string' || !dateOnly.safeParse(value).success)
        return { ok: false, message: 'expected a date (YYYY-MM-DD)' };
      return { ok: true, value };
    }
    case 'select':
      return typeof value === 'string' && def.options.some((o) => o.value === value)
        ? { ok: true, value }
        : { ok: false, message: 'is not one of the options' };
  }
}

export interface CustomFieldResolution {
  /** The merged values to store. */
  values: Record<string, CustomFieldValue>;
  /** Field key -> problems (unknown key, wrong type, missing required). */
  errors: Record<string, string[]>;
}

/**
 * Applies a merge patch (`null` removes a value) to the stored values and validates it against the ACTIVE
 * definitions. Unknown keys are errors. Required fields must be present after the merge.
 */
export function resolveCustomFields(
  definitions: readonly CustomFieldDef[],
  current: Readonly<Record<string, unknown>>,
  patch: Readonly<Record<string, unknown>>,
): CustomFieldResolution {
  const byKey = new Map(definitions.map((d) => [d.key, d]));
  const values: Record<string, CustomFieldValue> = {};
  const errors: Record<string, string[]> = {};
  const fail = (key: string, message: string): void => {
    (errors[key] ??= []).push(message);
  };
  for (const [key, v] of Object.entries(current)) {
    // Values of archived/unknown definitions are kept as they are (history), but never validated again.
    if (v !== null && v !== undefined) values[key] = v as CustomFieldValue;
  }
  for (const [key, raw] of Object.entries(patch)) {
    const def = byKey.get(key);
    if (!def) {
      fail(key, 'unknown custom field');
      continue;
    }
    if (raw === null) {
      delete values[key];
      continue;
    }
    const checked = checkCustomFieldValue(def, raw);
    if (checked.ok) values[key] = checked.value;
    else fail(key, checked.message);
  }
  for (const def of definitions) {
    if (def.required && values[def.key] === undefined) fail(def.key, 'required');
  }
  return { values, errors };
}

// ---------------------------------------------------------------------------
// Task bodies
// ---------------------------------------------------------------------------

export const createTask = z
  .object({
    title: text(TASK_LIMITS.title),
    description: z.string().max(TASK_LIMITS.description).optional(),
    status: z.enum(INITIAL_TASK_STATUSES).default('backlog'),
    priority: z.enum(TASK_PRIORITIES).default('normal'),
    parentId: uuid.nullable().optional(),
    departmentId: uuid.nullable().optional(),
    phaseId: uuid.nullable().optional(),
    assigneeMembershipIds: assigneeList.optional(),
    reviewerMembershipId: uuid.nullable().optional(),
    approverMembershipId: uuid.nullable().optional(),
    startDate: dateOnly.nullable().optional(),
    dueDate: dateOnly.nullable().optional(),
    estimateMinutes: z.number().int().min(0).max(TASK_LIMITS.estimateMinutes).nullable().optional(),
    acceptanceCriteria: criteriaList.optional(),
    tags: tagList.optional(),
    customFields: customFieldsPatch.optional(),
    stageCode: z
      .string()
      .trim()
      .regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/)
      .nullable()
      .optional(),
    buildTrack: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_]{0,63}$/)
      .nullable()
      .optional(),
    checklist: z
      .array(text(TASK_LIMITS.checklistTextLength))
      .max(TASK_LIMITS.checklistItems)
      .optional(),
  })
  .strict()
  .superRefine(datesOrdered);
export type CreateTaskInput = z.output<typeof createTask>;

function datesOrdered(
  v: { startDate?: string | null | undefined; dueDate?: string | null | undefined },
  ctx: z.RefinementCtx,
): void {
  if (v.startDate && v.dueDate && v.dueDate < v.startDate) {
    ctx.addIssue({
      code: 'custom',
      path: ['dueDate'],
      message: 'due date must be on or after the start date',
    });
  }
}

/**
 * Partial update guarded by `expectedVersion`. Status is deliberately not here: transitions are task 2.3.
 * Changing assignees, reviewer or approver needs `task.assign`; everything else needs `task.update`.
 */
export const updateTask = z
  .object({
    title: text(TASK_LIMITS.title).optional(),
    description: z.string().max(TASK_LIMITS.description).nullable().optional(),
    priority: z.enum(TASK_PRIORITIES).optional(),
    parentId: uuid.nullable().optional(),
    departmentId: uuid.nullable().optional(),
    phaseId: uuid.nullable().optional(),
    assigneeMembershipIds: assigneeList.optional(),
    reviewerMembershipId: uuid.nullable().optional(),
    approverMembershipId: uuid.nullable().optional(),
    startDate: dateOnly.nullable().optional(),
    dueDate: dateOnly.nullable().optional(),
    estimateMinutes: z.number().int().min(0).max(TASK_LIMITS.estimateMinutes).nullable().optional(),
    acceptanceCriteria: criteriaList.optional(),
    tags: tagList.optional(),
    customFields: customFieldsPatch.optional(),
    stageCode: z
      .string()
      .trim()
      .regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/)
      .nullable()
      .optional(),
    buildTrack: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_]{0,63}$/)
      .nullable()
      .optional(),
    expectedVersion,
  })
  .strict()
  .superRefine((v, ctx) => {
    const { expectedVersion: _v, ...changes } = v;
    if (Object.values(changes).every((x) => x === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'at least one field must change' });
    }
    datesOrdered(v, ctx);
  });
export type UpdateTaskInput = z.output<typeof updateTask>;

export const deleteTaskQuery = z.object({ expectedVersion: z.coerce.number().int().min(1) });
export type DeleteTaskQuery = z.output<typeof deleteTaskQuery>;

/**
 * The board, list and calendar views read a whole project. At the general maximum of 100 a 2 000-task project cost
 * 20 sequential round trips on every navigation; at 500 it costs 4 and a normal project exactly one.
 */
export const TASK_LIST_MAX_LIMIT = 500;

export const taskListQuery = listQuery.extend({
  limit: z.coerce.number().int().min(1).max(TASK_LIST_MAX_LIMIT).default(25),
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  assigneeMembershipId: uuid.optional(),
  /** A task id: only its direct subtasks. `none` (the word) lists top-level tasks only. */
  parentId: z.union([uuid, z.literal('none')]).optional(),
  tag: z.string().trim().min(1).max(TASK_LIMITS.tagLength).optional(),
});
export type TaskListQuery = z.output<typeof taskListQuery>;

export const createChecklistItem = z
  .object({ text: text(TASK_LIMITS.checklistTextLength) })
  .strict();
export type CreateChecklistItemInput = z.output<typeof createChecklistItem>;
export const updateChecklistItem = z
  .object({
    text: text(TASK_LIMITS.checklistTextLength).optional(),
    done: z.boolean().optional(),
    position: z.number().int().min(0).max(1000).optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'at least one field must change');
export type UpdateChecklistItemInput = z.output<typeof updateChecklistItem>;

// ---------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------

/** Default project progress: completed leaf tasks / eligible leaf tasks (cancelled excluded); null when none. */
export function progressRatio(completed: number, eligible: number): number | null {
  if (eligible <= 0) return null;
  return Math.min(1, Math.max(0, completed / eligible));
}
