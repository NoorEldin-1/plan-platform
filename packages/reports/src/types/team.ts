import { Prisma } from '@plan/database';
import type { ReportContext, ReportTypeDefinition } from '../types.js';

interface Row {
  name: string;
  open: bigint;
  overdue: bigint;
  completed: bigint;
  with_due: bigint;
  on_time: bigint;
}

const ratio = (part: number, whole: number): string | null =>
  whole > 0 ? (part / whole).toFixed(4) : null;

/**
 * Tasks per assignee in the projects the caller may report on. Open and overdue are the state as of now; completed
 * counts tasks finished inside the period that are still completed. The on-time rate only looks at completed tasks
 * that had a due day. A task with two assignees counts for both, so the total row counts assignments.
 */
export const teamPerformance: ReportTypeDefinition = {
  id: 'team_performance',
  async run(ctx: ReportContext) {
    const ids = ctx.projects.filter((p) => p.taskReadable).map((p) => p.id);
    const found = ids.length
      ? await ctx.tx.$queryRaw<Row[]>(Prisma.sql`
          SELECT x.name,
                 count(*) FILTER (WHERE x.open) AS open,
                 count(*) FILTER (WHERE x.open AND x.due_date < ${ctx.today}::date) AS overdue,
                 count(*) FILTER (WHERE x.done) AS completed,
                 count(*) FILTER (WHERE x.done AND x.due_date IS NOT NULL) AS with_due,
                 count(*) FILTER (WHERE x.done AND x.done_on <= x.due_date) AS on_time
            FROM (
              SELECT a.membership_id, u.display_name AS name, t.due_date,
                     t.status NOT IN ('completed', 'cancelled') AS open,
                     t.status = 'completed' AND t.completed_at >= ${ctx.period.start}
                       AND t.completed_at < ${ctx.period.end} AS done,
                     (t.completed_at AT TIME ZONE ${ctx.timeZone})::date AS done_on
                FROM task_assignees a
                JOIN tasks t ON t.organization_id = a.organization_id AND t.id = a.task_id
                JOIN memberships m ON m.organization_id = a.organization_id AND m.id = a.membership_id
                JOIN users u ON u.id = m.user_id
               WHERE a.organization_id = ${ctx.organizationId}::uuid
                 AND t.project_id = ANY(${ids}::uuid[])
                 AND t.deleted_at IS NULL
            ) x
           GROUP BY x.membership_id, x.name
          HAVING bool_or(x.open OR x.done)
           ORDER BY completed DESC, x.name, x.membership_id`)
      : [];
    const sum = (key: 'open' | 'overdue' | 'completed' | 'with_due' | 'on_time'): number =>
      found.reduce((n, r) => n + Number(r[key]), 0);
    return {
      columns: [
        { key: 'person', kind: 'text' },
        { key: 'completed', kind: 'integer' },
        { key: 'onTimeRate', kind: 'ratio' },
        { key: 'tasksOpen', kind: 'integer' },
        { key: 'tasksOverdue', kind: 'integer' },
      ],
      rows: found.map((r) => ({
        person: r.name,
        completed: Number(r.completed),
        onTimeRate: ratio(Number(r.on_time), Number(r.with_due)),
        tasksOpen: Number(r.open),
        tasksOverdue: Number(r.overdue),
      })),
      totals: [
        {
          currency: null,
          values: {
            completed: sum('completed'),
            onTimeRate: ratio(sum('on_time'), sum('with_due')),
            tasksOpen: sum('open'),
            tasksOverdue: sum('overdue'),
          },
        },
      ],
    };
  },
};
