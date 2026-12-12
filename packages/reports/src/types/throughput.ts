import { Prisma } from '@plan/database';
import { bucketKeys, bucketStart } from '../period.js';
import type { ReportContext, ReportTypeDefinition } from '../types.js';

interface DayCount {
  day: string;
  n: bigint;
}

/**
 * Task throughput per period bucket (day, ISO week starting Monday, or month; all cut in the TENANT's zone):
 *  - created: tasks created on a local day of the bucket;
 *  - completed: tasks whose latest completion event inside the period falls on a local day of the bucket and that are
 *    still completed (a task completed twice counts once; one reopened afterwards does not count).
 * Local days come from the database (`AT TIME ZONE`), buckets from calendar arithmetic, so a DST change can neither
 * lose nor duplicate an hour of a day. Empty buckets are listed with zeros.
 */
export const taskThroughput: ReportTypeDefinition = {
  id: 'task_throughput',
  async run(ctx: ReportContext) {
    const ids = ctx.projects.filter((p) => p.taskReadable).map((p) => p.id);
    const created = new Map<string, number>();
    const completed = new Map<string, number>();
    if (ids.length > 0) {
      const createdRows = await ctx.tx.$queryRaw<DayCount[]>(Prisma.sql`
        SELECT to_char((t.created_at AT TIME ZONE ${ctx.timeZone})::date, 'YYYY-MM-DD') AS day, count(*) AS n
          FROM tasks t
         WHERE t.organization_id = ${ctx.organizationId}::uuid
           AND t.project_id = ANY(${ids}::uuid[])
           AND t.deleted_at IS NULL
           AND t.created_at >= ${ctx.period.start} AND t.created_at < ${ctx.period.end}
         GROUP BY 1`);
      const completedRows = await ctx.tx.$queryRaw<DayCount[]>(Prisma.sql`
        SELECT to_char((x.at AT TIME ZONE ${ctx.timeZone})::date, 'YYYY-MM-DD') AS day, count(*) AS n
          FROM (
            SELECT t.id, max(h.created_at) AS at
              FROM task_status_history h
              JOIN tasks t ON t.organization_id = h.organization_id AND t.id = h.task_id
             WHERE h.organization_id = ${ctx.organizationId}::uuid
               AND h.project_id = ANY(${ids}::uuid[])
               AND h.to_status = 'completed'
               AND h.created_at >= ${ctx.period.start} AND h.created_at < ${ctx.period.end}
               AND t.status = 'completed' AND t.deleted_at IS NULL
             GROUP BY t.id
          ) x
         GROUP BY 1`);
      const add = (into: Map<string, number>, rows: DayCount[]): void => {
        for (const r of rows) {
          const key = bucketStart(r.day, ctx.granularity);
          into.set(key, (into.get(key) ?? 0) + Number(r.n));
        }
      };
      add(created, createdRows);
      add(completed, completedRows);
    }
    const keys = bucketKeys(ctx.period.from, ctx.period.to, ctx.granularity);
    const rows = keys.map((bucket) => ({
      bucket,
      created: created.get(bucket) ?? 0,
      completed: completed.get(bucket) ?? 0,
    }));
    return {
      columns: [
        { key: 'bucket', kind: 'date' },
        { key: 'created', kind: 'integer' },
        { key: 'completed', kind: 'integer' },
      ],
      rows,
      totals: [
        {
          currency: null,
          values: {
            created: rows.reduce((a, r) => a + r.created, 0),
            completed: rows.reduce((a, r) => a + r.completed, 0),
          },
        },
      ],
    };
  },
};
