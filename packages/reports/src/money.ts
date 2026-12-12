import { Prisma } from '@plan/database';

/**
 * Exact money arithmetic: amounts travel as decimal STRINGS, live in PostgreSQL as NUMERIC(18,2) and are summed with
 * decimal.js (never JS floats). Different currencies are NEVER added: callers group by currency first.
 */
export type Money = Prisma.Decimal;
const D = Prisma.Decimal;
const ROUND_HALF_UP = 4;

export const money = (value: string | number | Prisma.Decimal): Money => new D(value);
export const ZERO: Money = new D(0);
export const sumMoney = (values: readonly Money[]): Money =>
  values.reduce<Money>((a, v) => a.plus(v), ZERO);
/** Always two decimals, never exponent notation. */
export const formatMoney = (m: Money): string => m.toFixed(2);

/** `part / whole` as a 4-decimal ratio string (half up); null when `whole` is zero. */
export function ratio(part: Money, whole: Money): string | null {
  if (whole.isZero()) return null;
  return part.div(whole).toDecimalPlaces(4, ROUND_HALF_UP).toFixed(4);
}

/** Minutes as hours with two decimals, half up (documented rounding: 1 min = 0.02 h, 90 min = 1.50 h). */
export function minutesToHours(minutes: number | bigint): string {
  return new D(minutes.toString()).div(60).toDecimalPlaces(2, ROUND_HALF_UP).toFixed(2);
}
