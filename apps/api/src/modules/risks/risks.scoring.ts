/** Pure risk arithmetic: score = probability x impact (1-25); zones as in the design reference. */
export type RiskZone = 'high' | 'med' | 'low';
export type RiskStatusName = 'open' | 'mitigated' | 'accepted' | 'closed';

export const riskScore = (probability: number, impact: number): number => probability * impact;

/** High 15+, medium 8-14, low under 8. */
export function riskZone(score: number): RiskZone {
  return score >= 15 ? 'high' : score >= 8 ? 'med' : 'low';
}

/** A risk still needs attention while it is open. */
export const isOpenRisk = (status: string): boolean => status === 'open';

/** Overdue = open and its response date is before `today` (yyyy-mm-dd). */
export function isRiskOverdue(
  risk: { status: string; dueDate: string | null },
  today: string,
): boolean {
  return isOpenRisk(risk.status) && risk.dueDate !== null && risk.dueDate < today;
}

export interface RiskStats {
  open: number;
  blocking: number;
  overdue: number;
  /** Highest score among open risks (0 when none). */
  topScore: number;
}

export function riskStats(
  risks: readonly { status: string; score: number; isBlocking: boolean; dueDate: string | null }[],
  today: string,
): RiskStats {
  const open = risks.filter((r) => isOpenRisk(r.status));
  return {
    open: open.length,
    blocking: open.filter((r) => r.isBlocking).length,
    overdue: open.filter((r) => isRiskOverdue(r, today)).length,
    topScore: open.reduce((m, r) => Math.max(m, r.score), 0),
  };
}
