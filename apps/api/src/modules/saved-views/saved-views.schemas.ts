import { TASK_PRIORITIES, TASK_STATUSES } from '@plan/validation';
import { z } from 'zod';

const date = z.iso.date();

export const SAVED_VIEW_KINDS = ['list', 'board', 'calendar'] as const;
export type SavedViewKind = (typeof SAVED_VIEW_KINDS)[number];

/** Most views one member may keep per project (personal ones; shared views count for their owner). */
export const MAX_VIEWS_PER_MEMBER = 50;

/**
 * The URL filters of the project views (assignee / status / priority / label / due range / search / overdue).
 * `assignee` is a membership id, `me` or `none`. Unknown keys are refused, so a view can never smuggle data.
 */
export const savedViewFilters = z.strictObject({
  assignee: z
    .union([z.guid().transform((s) => s.toLowerCase()), z.enum(['me', 'none'])])
    .optional(),
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  label: z.string().trim().min(1).max(40).optional(),
  from: date.optional(),
  to: date.optional(),
  q: z.string().trim().min(1).max(120).optional(),
  overdue: z.literal('1').optional(),
});
export type SavedViewFilters = z.output<typeof savedViewFilters>;

const name = z.string().trim().min(1).max(80);

export const createSavedViewBody = z.strictObject({
  name,
  kind: z.enum(SAVED_VIEW_KINDS).default('list'),
  filters: savedViewFilters,
  shared: z.boolean().default(false),
});
export type CreateSavedViewBody = z.output<typeof createSavedViewBody>;

export const updateSavedViewBody = z
  .strictObject({
    expectedVersion: z.number().int().min(1),
    name: name.optional(),
    kind: z.enum(SAVED_VIEW_KINDS).optional(),
    filters: savedViewFilters.optional(),
    shared: z.boolean().optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.kind !== undefined ||
      v.filters !== undefined ||
      v.shared !== undefined,
    'at least one field must change',
  );
export type UpdateSavedViewBody = z.output<typeof updateSavedViewBody>;

export const deleteSavedViewQuery = z.strictObject({
  expectedVersion: z.coerce.number().int().min(1),
});
export type DeleteSavedViewQuery = z.output<typeof deleteSavedViewQuery>;
