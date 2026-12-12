import { z } from 'zod';
import { daysBetween, isCalendarDay, MAX_PERIOD_DAYS } from './dashboards.dates.js';

const id = z.guid().transform((s) => s.toLowerCase());
const day = z.string().refine(isCalendarDay, 'must be a calendar date (yyyy-mm-dd)');

/** Filters of the executive dashboard: authorized workspace, department, project and the report period. */
export const executiveQuery = z
  .strictObject({
    from: day.optional(),
    to: day.optional(),
    workspaceId: id.optional(),
    departmentId: id.optional(),
    projectId: id.optional(),
  })
  .superRefine((q, ctx) => {
    if (q.from && q.to) {
      const span = daysBetween(q.from, q.to);
      if (span < 0)
        ctx.addIssue({ code: 'custom', path: ['to'], message: 'must not be before from' });
      else if (span + 1 > MAX_PERIOD_DAYS)
        ctx.addIssue({
          code: 'custom',
          path: ['to'],
          message: `the period is limited to ${MAX_PERIOD_DAYS} days`,
        });
    }
  });
export type ExecutiveQuery = z.output<typeof executiveQuery>;

export const DRILLDOWN_METRICS = [
  'active-projects',
  'at-risk-projects',
  'overdue-tasks',
  'completed-tasks',
  'on-time-milestones',
  'pending-approvals',
  'budget',
] as const;
export type DrilldownMetric = (typeof DRILLDOWN_METRICS)[number];

export const drilldownQuery = z
  .strictObject({
    from: day.optional(),
    to: day.optional(),
    workspaceId: id.optional(),
    departmentId: id.optional(),
    projectId: id.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .superRefine((q, ctx) => {
    if (q.from && q.to && daysBetween(q.from, q.to) < 0)
      ctx.addIssue({ code: 'custom', path: ['to'], message: 'must not be before from' });
  });
export type DrilldownQuery = z.output<typeof drilldownQuery>;
