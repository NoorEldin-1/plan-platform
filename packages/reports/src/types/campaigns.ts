import { Prisma } from '@plan/database';
import { can, orgResource } from '@plan/permissions';
import { formatMoney, money, sumMoney, type Money } from '../money.js';
import type {
  ReportContext,
  ReportRow,
  ReportTotal,
  ReportTypeDefinition,
  RowRef,
} from '../types.js';

interface Row {
  id: string;
  brand_id: string;
  brand_name: string;
  name: string;
  status: string;
  start_date: string;
  end_date: string;
  currency: string | null;
  budget: Prisma.Decimal | null;
}

/**
 * Campaigns overview (the one report a brand filter applies to: projects carry no brand). Visibility is the studio's
 * own rule: brand and campaign managers see every brand, anyone else with `social.read` only the brands they belong
 * to. A campaign is listed when its dates overlap the period. Budgets are totalled per currency, never across.
 */
export const campaignsOverview: ReportTypeDefinition = {
  id: 'campaigns_overview',
  requires: 'social.read',
  async run(ctx: ReportContext) {
    const org = orgResource(ctx.organizationId);
    const seesAll =
      can(ctx.principal, 'social.manage_brand', org) ||
      can(ctx.principal, 'social.manage_campaign', org);
    const member = ctx.principal.membershipId ?? null;
    const found = await ctx.tx.$queryRaw<Row[]>(Prisma.sql`
      SELECT c.id::text AS id, c.brand_id::text AS brand_id, b.name AS brand_name, c.name AS name,
             c.status::text AS status, c.start_date::text AS start_date, c.end_date::text AS end_date,
             c.currency AS currency, c.budget AS budget
        FROM campaigns c
        JOIN brands b ON b.organization_id = c.organization_id AND b.id = c.brand_id
       WHERE c.organization_id = ${ctx.organizationId}::uuid
         AND c.start_date <= ${ctx.period.to}::date AND c.end_date >= ${ctx.period.from}::date
         ${ctx.filters.brandId ? Prisma.sql`AND c.brand_id = ${ctx.filters.brandId}::uuid` : Prisma.empty}
         ${ctx.filters.currency ? Prisma.sql`AND c.currency = ${ctx.filters.currency}` : Prisma.empty}
         ${
           seesAll
             ? Prisma.empty
             : Prisma.sql`AND EXISTS (SELECT 1 FROM brand_members m
                           WHERE m.organization_id = c.organization_id AND m.brand_id = c.brand_id
                             AND m.membership_id = ${member}::uuid)`
         }
       ORDER BY b.name, c.start_date, c.name, c.id`);
    const rows: ReportRow[] = [];
    const refs: (RowRef | null)[] = [];
    const perCurrency = new Map<string, { budget: Money[]; n: number }>();
    for (const r of found) {
      rows.push({
        brand: r.brand_name,
        name: r.name,
        status: r.status,
        startDate: r.start_date,
        endDate: r.end_date,
        currency: r.currency,
        budget: r.budget === null ? null : formatMoney(money(r.budget)),
      });
      refs.push({ kind: 'campaign', id: r.id });
      if (r.currency !== null && r.budget !== null) {
        const acc = perCurrency.get(r.currency) ?? { budget: [], n: 0 };
        acc.budget.push(money(r.budget));
        acc.n += 1;
        perCurrency.set(r.currency, acc);
      }
    }
    const totals: ReportTotal[] = [...perCurrency.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, acc]) => ({
        currency,
        values: { budget: formatMoney(sumMoney(acc.budget)), campaigns: acc.n },
      }));
    if (totals.length === 0) totals.push({ currency: null, values: { campaigns: found.length } });
    return {
      columns: [
        { key: 'brand', kind: 'text' },
        { key: 'name', kind: 'text' },
        { key: 'status', kind: 'text' },
        { key: 'startDate', kind: 'date' },
        { key: 'endDate', kind: 'date' },
        { key: 'currency', kind: 'text' },
        { key: 'budget', kind: 'money' },
      ],
      rows,
      refs,
      totals,
    };
  },
};
