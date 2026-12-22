import { percent, type Objective, type Pace } from '../../lib/api/goals';

/** An active goal without a check-in for this many days needs an update. */
export const STALE_DAYS = 14;

export interface GoalNode {
  goal: Objective;
  children: GoalNode[];
}

const URGENCY: Record<Pace, number> = { late: 0, behind: 1, on_track: 2, done: 4 };
const urgency = (o: Objective): number => (o.pace ? URGENCY[o.pace] : o.status === 'draft' ? 3 : 5);

/** Goals under the goal they support. A goal whose parent is not in the list is shown at the top. */
export function goalTree(items: readonly Objective[]): GoalNode[] {
  const ids = new Set(items.map((o) => o.id));
  const under = (parent: string | null): GoalNode[] =>
    items
      .filter((o) =>
        parent === null
          ? !o.parentObjectiveId || !ids.has(o.parentObjectiveId)
          : o.parentObjectiveId === parent,
      )
      .sort((a, b) => urgency(a) - urgency(b) || a.periodEnd.localeCompare(b.periodEnd))
      .map((goal) => ({ goal, children: under(goal.id) }));
  return under(null);
}

export function goalSummary(items: readonly Objective[]) {
  const active = items.filter((o) => o.status === 'active');
  const count = (...paces: Pace[]) => active.filter((o) => o.pace && paces.includes(o.pace)).length;
  const measured = active.filter((o) => o.progress !== null);
  return {
    active: active.length,
    onTrack: count('on_track', 'done'),
    behind: count('behind'),
    late: count('late'),
    average: measured.length
      ? Math.round(measured.reduce((n, o) => n + percent(o.progress), 0) / measured.length)
      : null,
  };
}
