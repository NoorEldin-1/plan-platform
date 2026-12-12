import { Prisma } from '@plan/database';
import type { ReportContext, ReportTypeDefinition } from '../types.js';

interface Row {
  project_id: string;
  total: bigint;
  open: bigint;
  overdue: bigint;
  completed_in_period: bigint;
}

/**
 * Projects overview: one row per project the caller may report on, with task counts. Counting rules (documented):
 *  - total / open: live tasks (not deleted); open = neither completed nor cancelled;
 *  - overdue: open with a due day before today in the tenant zone (no due day = never overdue);
 *  - completedInPeriod: tasks with a completion event inside the period that are still completed.
 * A project whose tasks the caller may not read shows no task figures (null), never zero.
 */
export const projectsOverview: ReportTypeDefinition = {
  id: 'projects_overview',
  async run(ctx: ReportContext) {
    const readable = ctx.projects.filter((p) => p.taskReadable).map((p) => p.id);
    const byProject = new Map<string, Row>();
    if (readable.length > 0) {
      const rows = await ctx.tx.$queryRaw<Row[]>(Prisma.sql`
        SELECT t.project_id::text AS project_id,
               count(*) AS total,
               count(*) FILTER (WHERE t.status NOT IN ('completed', 'cancelled')) AS open,
               count(*) FILTER (WHERE t.status NOT IN ('completed', 'cancelled')
                                  AND t.due_date IS NOT NULL AND t.due_date < ${ctx.today}::date) AS overdue,
               count(*) FILTER (WHERE t.status = 'completed' AND EXISTS (
                   SELECT 1 FROM task_status_history h
                    WHERE h.organization_id = t.organization_id AND h.task_id = t.id
                      AND h.to_status = 'completed'
                      AND h.created_at >= ${ctx.period.start} AND h.created_at < ${ctx.period.end}
               )) AS completed_in_period
          FROM tasks t
         WHERE t.organization_id = ${ctx.organizationId}::uuid
           AND t.project_id = ANY(${readable}::uuid[])
           AND t.deleted_at IS NULL
         GROUP BY t.project_id`);
      for (const r of rows) byProject.set(r.project_id, r);
    }
    const num = (v: bigint | undefined): number => Number(v ?? 0n);
    const rows = ctx.projects.map((p) => {
      const r = byProject.get(p.id);
      const counted = p.taskReadable;
      const total = counted ? num(r?.total) : null;
      const completed = counted ? num(r?.completed_in_period) : null;
      return {
        code: p.code,
        title: p.title,
        titleAr: p.titleAr,
        status: p.status,
        targetDate: p.targetDate.toISOString().slice(0, 10),
        tasksTotal: total,
        tasksOpen: counted ? num(r?.open) : null,
        tasksOverdue: counted ? num(r?.overdue) : null,
        tasksCompletedInPeriod: completed,
      };
    });
    const sum = (key: 'tasksTotal' | 'tasksOpen' | 'tasksOverdue' | 'tasksCompletedInPeriod') =>
      rows.reduce((a, r) => a + (r[key] ?? 0), 0);
    const overdue = sum('tasksOverdue');
    const open = sum('tasksOpen');
    return {
      columns: [
        { key: 'code', kind: 'text' },
        { key: 'title', kind: 'text' },
        { key: 'titleAr', kind: 'text' },
        { key: 'status', kind: 'text' },
        { key: 'targetDate', kind: 'date' },
        { key: 'tasksTotal', kind: 'integer' },
        { key: 'tasksOpen', kind: 'integer' },
        { key: 'tasksOverdue', kind: 'integer' },
        { key: 'tasksCompletedInPeriod', kind: 'integer' },
      ],
      rows,
      refs: ctx.projects.map((p) => (p.readable ? { kind: 'project' as const, id: p.id } : null)),
      totals: [
        {
          currency: null,
          values: {
            tasksTotal: sum('tasksTotal'),
            tasksOpen: open,
            tasksOverdue: overdue,
            tasksCompletedInPeriod: sum('tasksCompletedInPeriod'),
          },
        },
      ],
    };
  },
};
