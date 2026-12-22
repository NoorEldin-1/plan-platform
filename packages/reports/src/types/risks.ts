import { Prisma } from '@plan/database';
import type { ReportContext, ReportTypeDefinition } from '../types.js';

interface Row {
  number: number;
  project_id: string;
  title: string;
  probability: number;
  impact: number;
  score: number;
  status: string;
  response: string | null;
  due: string | null;
  owner: string | null;
}

/** Every risk that is not closed, the highest score (probability x impact) first. The state as of now. */
export const risksOverview: ReportTypeDefinition = {
  id: 'risks_overview',
  async run(ctx: ReportContext) {
    const byId = new Map(ctx.projects.filter((p) => p.readable).map((p) => [p.id, p]));
    const found = byId.size
      ? await ctx.tx.$queryRaw<Row[]>(Prisma.sql`
          SELECT r.number, r.project_id::text AS project_id, r.title, r.probability, r.impact, r.score,
                 r.status::text AS status, r.response, to_char(r.due_date, 'YYYY-MM-DD') AS due,
                 u.display_name AS owner
            FROM risks r
            JOIN memberships m ON m.organization_id = r.organization_id AND m.id = r.owner_membership_id
            JOIN users u ON u.id = m.user_id
           WHERE r.organization_id = ${ctx.organizationId}::uuid
             AND r.project_id = ANY(${[...byId.keys()]}::uuid[])
             AND r.status <> 'closed'
           ORDER BY r.score DESC, r.project_id, r.number`)
      : [];
    return {
      columns: [
        { key: 'riskCode', kind: 'text' },
        { key: 'risk', kind: 'text' },
        { key: 'title', kind: 'text' },
        { key: 'titleAr', kind: 'text' },
        { key: 'score', kind: 'integer' },
        { key: 'probability', kind: 'integer' },
        { key: 'impact', kind: 'integer' },
        { key: 'status', kind: 'text' },
        { key: 'owner', kind: 'text' },
        { key: 'dueDate', kind: 'date' },
        { key: 'response', kind: 'text' },
      ],
      rows: found.map((r) => {
        const p = byId.get(r.project_id)!;
        return {
          riskCode: `${p.code}-R${r.number}`,
          risk: r.title,
          title: p.title,
          titleAr: p.titleAr,
          score: r.score,
          probability: r.probability,
          impact: r.impact,
          status: r.status,
          owner: r.owner,
          dueDate: r.due,
          response: r.response,
        };
      }),
      refs: found.map((r) => ({ kind: 'project' as const, id: r.project_id })),
      totals: [{ currency: null, values: { risk: found.length } }],
    };
  },
};
