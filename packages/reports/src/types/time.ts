import { Prisma } from '@plan/database';
import { minutesToHours } from '../money.js';
import { bucketStart } from '../period.js';
import type { ReportContext, ReportRow, ReportTypeDefinition } from '../types.js';

interface Row {
  day: string;
  project_id: string;
  minutes: bigint;
}

/**
 * Recorded time per period bucket and project (aggregate only: never per person). A time entry counts on the local
 * day (in the TENANT zone) it started on (manual entries without a start use their work date); running timers and
 * voided entries are not counted. Hours = minutes / 60 rounded half up to two decimals; the total is computed from
 * the summed minutes, not from the rounded rows.
 */
export const timeByPeriod: ReportTypeDefinition = {
  id: 'time_by_period',
  async run(ctx: ReportContext) {
    const ids = ctx.projects.map((p) => p.id);
    const byId = new Map(ctx.projects.map((p) => [p.id, p]));
    let found: Row[] = [];
    if (ids.length > 0) {
      found = await ctx.tx.$queryRaw<Row[]>(Prisma.sql`
        SELECT to_char(x.day, 'YYYY-MM-DD') AS day, x.project_id::text AS project_id, sum(x.minutes) AS minutes
          FROM (
            SELECT COALESCE((e.started_at AT TIME ZONE ${ctx.timeZone})::date, e.work_date) AS day,
                   e.project_id, e.duration_minutes AS minutes
              FROM time_entries e
             WHERE e.organization_id = ${ctx.organizationId}::uuid
               AND e.project_id = ANY(${ids}::uuid[])
               AND e.status = 'recorded'
          ) x
         WHERE x.day >= ${ctx.period.from}::date AND x.day <= ${ctx.period.to}::date
         GROUP BY 1, 2`);
    }
    const grouped = new Map<string, number>();
    for (const r of found) {
      const key = `${bucketStart(r.day, ctx.granularity)}|${r.project_id}`;
      grouped.set(key, (grouped.get(key) ?? 0) + Number(r.minutes));
    }
    const rows: ReportRow[] = [];
    let total = 0;
    const entries = [...grouped.entries()]
      .map(([key, minutes]) => {
        const [bucket = '', projectId = ''] = key.split('|');
        return { bucket, project: byId.get(projectId), minutes };
      })
      .filter((e) => e.project !== undefined)
      .sort(
        (a, b) =>
          a.bucket.localeCompare(b.bucket) || a.project!.code.localeCompare(b.project!.code),
      );
    for (const e of entries) {
      total += e.minutes;
      rows.push({
        bucket: e.bucket,
        code: e.project!.code,
        title: e.project!.title,
        titleAr: e.project!.titleAr,
        minutes: e.minutes,
        hours: minutesToHours(e.minutes),
      });
    }
    return {
      columns: [
        { key: 'bucket', kind: 'date' },
        { key: 'code', kind: 'text' },
        { key: 'title', kind: 'text' },
        { key: 'titleAr', kind: 'text' },
        { key: 'minutes', kind: 'integer' },
        { key: 'hours', kind: 'decimal' },
      ],
      rows,
      totals: [{ currency: null, values: { minutes: total, hours: minutesToHours(total) } }],
    };
  },
};
