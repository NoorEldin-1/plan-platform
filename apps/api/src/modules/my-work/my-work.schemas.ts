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
  /** The task's version: what a state change (such as flagging a blocker) must send back. */
  version: number;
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

export const MY_LIST_MAX_LIMIT = 100;

/** Query of `GET /me/projects`. Strict, like every other filter in this module. */
export const myProjectsQuery = z.strictObject({
  /** `active` hides delivered and archived projects. */
  view: z.enum(['active', 'all']).default('active'),
  limit: z.coerce.number().int().min(1).max(MY_LIST_MAX_LIMIT).default(50),
});
export type MyProjectsQuery = z.output<typeof myProjectsQuery>;

export interface MyProjectDto {
  id: string;
  code: string;
  title: string;
  titleAr: string | null;
  status: string;
  /** Why the project is on this list: the caller owns it, or is a member with `memberRole`. */
  relation: 'owner' | 'member';
  memberRole: string | null;
  startDate: string;
  targetDate: string;
  /** Open (not completed / cancelled) tasks of this project assigned to the caller. */
  myOpenTasks: number;
}

export interface MyProjectsPage {
  items: MyProjectDto[];
  truncated: boolean;
}

export const myGoalsQuery = z.strictObject({
  /** `open` hides closed objectives. */
  view: z.enum(['open', 'all']).default('open'),
});
export type MyGoalsQuery = z.output<typeof myGoalsQuery>;

export interface MyGoalDto {
  id: string;
  title: string;
  status: 'draft' | 'active' | 'closed';
  /** The caller owns the objective, or owns one of its key results. */
  relation: 'owner' | 'key_result_owner';
  department: { id: string; name: string } | null;
  periodStart: string;
  periodEnd: string;
  progress: string | null;
  confidence: string | null;
  keyResultCount: number;
}

export interface MyGoalsPage {
  items: MyGoalDto[];
}

export const myDocumentsQuery = z.strictObject({
  status: z.enum(['draft', 'in_review', 'published', 'archived', 'all']).default('all'),
});
export type MyDocumentsQuery = z.output<typeof myDocumentsQuery>;

export interface MyDocumentDto {
  id: string;
  title: string;
  kind: 'document' | 'article';
  status: string;
  /** The caller wrote it, or is the reviewer it waits for. */
  relation: 'author' | 'reviewer';
  department: { id: string; name: string } | null;
  updatedAt: string;
}

export interface MyDocumentsPage {
  items: MyDocumentDto[];
}
