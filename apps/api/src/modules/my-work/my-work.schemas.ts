import { z } from 'zod';

export const MY_TASKS_MAX_LIMIT = 200;
export const MY_TASKS_DEFAULT_LIMIT = 100;
/** Candidate rows read before the per-project visibility filter; bounds the work of one request. */
export const MY_TASKS_SCAN_CAP = 600;

const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), 'must be a real date');

/** Query of `GET /me/tasks`. Strict: a misspelled filter is an error, never an unfiltered answer. */
export const myTasksQuery = z
  .strictObject({
    view: z.enum(['open', 'all']).default('open'),
    /** Inclusive due-date window (calendar). Tasks without a due date are excluded when either bound is set. */
    from: isoDay.optional(),
    to: isoDay.optional(),
    limit: z.coerce.number().int().min(1).max(MY_TASKS_MAX_LIMIT).default(MY_TASKS_DEFAULT_LIMIT),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    message: '`from` must not be after `to`',
    path: ['from'],
  });

export type MyTasksQuery = z.output<typeof myTasksQuery>;

export interface MyTaskDto {
  id: string;
  code: string;
  title: string;
  status: string;
  priority: string;
  startDate: string | null;
  dueDate: string | null;
  overdue: boolean;
  project: { id: string; code: string; title: string; titleAr: string | null };
}

export interface MyTasksPage {
  items: MyTaskDto[];
  /** True when more matching tasks exist than were returned (limit or scan cap reached). */
  truncated: boolean;
}
