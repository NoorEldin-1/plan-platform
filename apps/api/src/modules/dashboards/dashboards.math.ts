import { Prisma } from '@plan/database';

const D = Prisma.Decimal;
const ROUND_HALF_UP = 4;

/**
 * a / b as a 4-decimal string (half up), or null when the denominator is zero (the spec's empty result: never a
 * division by zero, never 0%).
 */
export function ratio(numerator: number, denominator: number): string | null {
  if (denominator <= 0) return null;
  return new D(numerator).div(denominator).toDecimalPlaces(4, ROUND_HALF_UP).toFixed(4);
}

export type HealthReason = 'overdue_milestones' | 'blocking_risks' | 'budget_threshold';
export type ProjectHealth = 'on_track' | 'at_risk';

/**
 * Project health [p.4]: a project is flagged at risk for overdue milestones, blocking risks or a reached budget
 * threshold. Only Active projects carry a health value (others are not being delivered right now).
 */
export function projectHealth(
  status: string,
  signals: { overdueMilestones: number; blockingRisks: number; budgetOverThreshold: boolean },
): { health: ProjectHealth | null; reasons: HealthReason[] } {
  if (status !== 'active') return { health: null, reasons: [] };
  const reasons: HealthReason[] = [];
  if (signals.overdueMilestones > 0) reasons.push('overdue_milestones');
  if (signals.blockingRisks > 0) reasons.push('blocking_risks');
  if (signals.budgetOverThreshold) reasons.push('budget_threshold');
  return { health: reasons.length ? 'at_risk' : 'on_track', reasons };
}

/** On time = achieved on or before the baseline due day (both tenant-local calendar days, yyyy-mm-dd). */
export const achievedOnTime = (achievedDay: string, baselineDue: string): boolean =>
  achievedDay <= baselineDue;
