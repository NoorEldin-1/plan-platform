import { Prisma } from '@plan/database';
import { formatMoney, money, ratio, sumMoney, type Money } from '../money.js';
import type {
  ReportContext,
  ReportRow,
  RowRef,
  ReportTotal,
  ReportTypeDefinition,
} from '../types.js';

interface Row {
  project_id: string;
  currency: string;
  planned: Prisma.Decimal | null;
  actual: Prisma.Decimal | null;
  actual_in_period: Prisma.Decimal | null;
}

/**
 * Budget variance per project. planned = sum of budget lines, actual = sum of expenses to date, actualInPeriod =
 * expenses incurred inside the period; variance = planned - actual (positive = under budget). Money is exact
 * (NUMERIC, decimal strings). Currencies are NEVER mixed: rows are ordered by currency and the totals are one row per
 * currency; there is no conversion policy, so there is no grand total.
 */
export const budgetVariance: ReportTypeDefinition = {
  id: 'budget_variance',
  async run(ctx: ReportContext) {
    const ids = ctx.projects.map((p) => p.id);
    const byId = new Map(ctx.projects.map((p) => [p.id, p]));
    let found: Row[] = [];
    if (ids.length > 0) {
      found = await ctx.tx.$queryRaw<Row[]>(Prisma.sql`
        SELECT s.project_id::text AS project_id, s.currency AS currency,
               COALESCE((SELECT sum(l.planned) FROM budget_lines l
                          WHERE l.organization_id = s.organization_id AND l.project_id = s.project_id), 0) AS planned,
               COALESCE((SELECT sum(e.amount) FROM budget_expenses e
                          WHERE e.organization_id = s.organization_id AND e.project_id = s.project_id), 0) AS actual,
               COALESCE((SELECT sum(e.amount) FROM budget_expenses e
                          WHERE e.organization_id = s.organization_id AND e.project_id = s.project_id
                            AND e.incurred_on >= ${ctx.period.from}::date
                            AND e.incurred_on <= ${ctx.period.to}::date), 0) AS actual_in_period
          FROM project_budget_settings s
         WHERE s.organization_id = ${ctx.organizationId}::uuid
           AND s.project_id = ANY(${ids}::uuid[])
           ${ctx.filters.currency ? Prisma.sql`AND s.currency = ${ctx.filters.currency}` : Prisma.empty}`);
    }
    const list = found
      .map((r) => ({ r, p: byId.get(r.project_id) }))
      .filter((x): x is { r: Row; p: NonNullable<typeof x.p> } => x.p !== undefined)
      .sort((a, b) => a.r.currency.localeCompare(b.r.currency) || a.p.code.localeCompare(b.p.code));

    const rows: ReportRow[] = [];
    const refs: (RowRef | null)[] = [];
    const perCurrency = new Map<
      string,
      { planned: Money[]; actual: Money[]; period: Money[]; n: number }
    >();
    for (const { r, p } of list) {
      const planned = money(r.planned ?? 0);
      const actual = money(r.actual ?? 0);
      const inPeriod = money(r.actual_in_period ?? 0);
      refs.push(p.readable ? { kind: 'project', id: p.id } : null);
      rows.push({
        code: p.code,
        title: p.title,
        titleAr: p.titleAr,
        currency: r.currency,
        planned: formatMoney(planned),
        actual: formatMoney(actual),
        actualInPeriod: formatMoney(inPeriod),
        variance: formatMoney(planned.minus(actual)),
        utilization: ratio(actual, planned),
      });
      const acc = perCurrency.get(r.currency) ?? { planned: [], actual: [], period: [], n: 0 };
      acc.planned.push(planned);
      acc.actual.push(actual);
      acc.period.push(inPeriod);
      acc.n += 1;
      perCurrency.set(r.currency, acc);
    }
    const totals: ReportTotal[] = [...perCurrency.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, acc]) => {
        const planned = sumMoney(acc.planned);
        const actual = sumMoney(acc.actual);
        return {
          currency,
          values: {
            planned: formatMoney(planned),
            actual: formatMoney(actual),
            actualInPeriod: formatMoney(sumMoney(acc.period)),
            variance: formatMoney(planned.minus(actual)),
            utilization: ratio(actual, planned),
            projects: acc.n,
          },
        };
      });
    return {
      columns: [
        { key: 'code', kind: 'text' },
        { key: 'title', kind: 'text' },
        { key: 'titleAr', kind: 'text' },
        { key: 'currency', kind: 'text' },
        { key: 'planned', kind: 'money' },
        { key: 'actual', kind: 'money' },
        { key: 'actualInPeriod', kind: 'money' },
        { key: 'variance', kind: 'money' },
        { key: 'utilization', kind: 'ratio' },
      ],
      rows,
      refs,
      totals,
    };
  },
};
