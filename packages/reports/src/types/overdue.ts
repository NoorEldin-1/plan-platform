import { Prisma } from '@plan/database';
import type { ReportContext, ReportTypeDefinition } from '../types.js';

interface Row {
  id: string;
  code: string;
  title: string;
  project_id: string;
  status: string;
  due: string;
  days_late: number;
  assignees: string | null;
}

/**
 * Open tasks whose due day is before today in the tenant zone, the longest overdue first. The state as of now: the
 * period does not apply.
 */
export const overdueTasks: ReportTypeDefinition = {
  id: 'overdue_tasks',
  async run(ctx: ReportContext) {
    const byId = new Map(ctx.projects.filter((p) => p.taskReadable).map((p) => [p.id, p]));
    const found = byId.size
      ? await ctx.tx.$queryRaw<Row[]>(Prisma.sql`
          SELECT t.id::text AS id, t.code, t.title, t.project_id::text AS project_id, t.status::text AS status,
                 to_char(t.due_date, 'YYYY-MM-DD') AS due,
                 (${ctx.today}::date - t.due_date)::int AS days_late,
                 (SELECT string_agg(u.display_name, ', ' ORDER BY u.display_name)
                    FROM task_assignees a
                    JOIN memberships m ON m.organization_id = a.organization_id AND m.id = a.membership_id
                    JOIN users u ON u.id = m.user_id
                   WHERE a.organization_id = t.organization_id AND a.task_id = t.id) AS assignees
            FROM tasks t
           WHERE t.organization_id = ${ctx.organizationId}::uuid
             AND t.project_id = ANY(${[...byId.keys()]}::uuid[])
             AND t.deleted_at IS NULL
             AND t.status NOT IN ('completed', 'cancelled')
             AND t.due_date < ${ctx.today}::date
           ORDER BY t.due_date, t.code`)
      : [];
    return {
      columns: [
        { key: 'taskCode', kind: 'text' },
        { key: 'task', kind: 'text' },
        { key: 'title', kind: 'text' },
        { key: 'titleAr', kind: 'text' },
        { key: 'assignees', kind: 'text' },
        { key: 'status', kind: 'text' },
        { key: 'dueDate', kind: 'date' },
        { key: 'daysLate', kind: 'integer' },
      ],
      rows: found.map((r) => ({
        taskCode: r.code,
        task: r.title,
        title: byId.get(r.project_id)!.title,
        titleAr: byId.get(r.project_id)!.titleAr,
        assignees: r.assignees,
        status: r.status,
        dueDate: r.due,
        daysLate: r.days_late,
      })),
      refs: found.map((r) => ({ kind: 'task' as const, id: r.id })),
      totals: [{ currency: null, values: { task: found.length } }],
    };
  },
};
