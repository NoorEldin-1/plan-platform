import { Prisma } from '@plan/database';

/**
 * Exact money arithmetic. Amounts travel as decimal STRINGS ("1234.50"), live in PostgreSQL as NUMERIC(18,2) and
 * are computed with decimal.js (`Prisma.Decimal`): never JS floats (0.1 + 0.2 is exactly 0.3 here).
 */
export type Money = Prisma.Decimal;
const D = Prisma.Decimal;
const ROUND_HALF_UP = 4;

/** Up to 16 integer digits and 2 decimals, optional minus sign: fits NUMERIC(18,2). */
export const MONEY_PATTERN = /^-?\d{1,16}(\.\d{1,2})?$/;
const FRACTION_PATTERN = /^(0(\.\d{1,4})?|1(\.0{1,4})?)$/;

export function isMoneyString(value: string): boolean {
  return MONEY_PATTERN.test(value);
}

export function parseMoney(value: string): Money {
  if (!isMoneyString(value)) throw new Error(`not an exact amount: ${value}`);
  return new D(value);
}

/** Always two decimals, never exponent notation. */
export const formatMoney = (m: Money): string => m.toFixed(2);

/** Alert threshold as a fraction of planned spend, 4 decimals (0.8 = 80%). */
export function parseFraction(value: string): Money | null {
  if (!FRACTION_PATTERN.test(value)) return null;
  const d = new D(value);
  return d.gt(0) && d.lte(1) ? d : null;
}

export const sum = (values: readonly Money[]): Money =>
  values.reduce<Money>((a, v) => a.plus(v), new D(0));

/** planned - actual: positive = under budget, negative = over budget. */
export const variance = (planned: Money, actual: Money): Money => planned.minus(actual);

/** actual / planned rounded to 4 decimals (half up); null when nothing is planned. */
export function utilization(planned: Money, actual: Money): Money | null {
  if (planned.isZero()) return null;
  return actual.div(planned).toDecimalPlaces(4, ROUND_HALF_UP);
}

export type BudgetStatus = 'ok' | 'near' | 'over';

/**
 * over: actual exceeds planned (also any spend with nothing planned); near: actual reached the alert threshold
 * of planned (compared exactly, not through the rounded ratio); otherwise ok.
 */
export function budgetStatus(planned: Money, actual: Money, threshold: Money): BudgetStatus {
  if (actual.gt(planned)) return 'over';
  if (planned.isZero()) return 'ok';
  return actual.gte(planned.times(threshold)) ? 'near' : 'ok';
}

export interface Figures {
  planned: string;
  actual: string;
  variance: string;
  utilization: string | null;
  status: BudgetStatus;
}

export function figures(planned: Money, actual: Money, threshold: Money): Figures {
  const u = utilization(planned, actual);
  return {
    planned: formatMoney(planned),
    actual: formatMoney(actual),
    variance: formatMoney(variance(planned, actual)),
    utilization: u ? u.toFixed(4) : null,
    status: budgetStatus(planned, actual, threshold),
  };
}

export interface CurrencyTotal {
  currency: string;
  planned: string;
  actual: string;
  variance: string;
  projects: number;
}

/** Aggregate views never mix currencies (no conversion policy): one total per currency. */
export function totalsByCurrency(
  rows: readonly { currency: string; planned: string; actual: string }[],
): CurrencyTotal[] {
  const by = new Map<string, { planned: Money; actual: Money; projects: number }>();
  for (const r of rows) {
    const cur = by.get(r.currency) ?? { planned: new D(0), actual: new D(0), projects: 0 };
    cur.planned = cur.planned.plus(r.planned);
    cur.actual = cur.actual.plus(r.actual);
    cur.projects += 1;
    by.set(r.currency, cur);
  }
  return [...by.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([currency, v]) => ({
      currency,
      planned: formatMoney(v.planned),
      actual: formatMoney(v.actual),
      variance: formatMoney(variance(v.planned, v.actual)),
      projects: v.projects,
    }));
}
