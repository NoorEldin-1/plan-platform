import { describe, expect, it } from 'vitest';
import type { Objective } from '../../lib/api/goals';
import { goalSummary, goalTree } from './goals-logic';

const goal = (id: string, over: Partial<Objective> = {}): Objective =>
  ({
    id,
    parentObjectiveId: null,
    periodEnd: '2027-03-31',
    status: 'active',
    pace: 'on_track',
    progress: '0.5000',
    ...over,
  }) as Objective;

describe('goals logic', () => {
  it('nests supporting goals, keeps orphans and puts the most urgent first', () => {
    const tree = goalTree([
      goal('ok'),
      goal('late', { pace: 'late' }),
      goal('child', { parentObjectiveId: 'ok' }),
      goal('orphan', { parentObjectiveId: 'hidden', pace: 'behind' }),
    ]);
    expect(tree.map((n) => n.goal.id)).toEqual(['late', 'orphan', 'ok']);
    expect(tree[2]?.children.map((n) => n.goal.id)).toEqual(['child']);
  });

  it('summarizes active goals only and leaves unmeasured ones out of the average', () => {
    expect(
      goalSummary([
        goal('a', { pace: 'done', progress: '1.0000' }),
        goal('b', { pace: 'behind', progress: '0.2000' }),
        goal('c', { pace: 'late', progress: null }),
        goal('d', { status: 'draft', pace: null }),
      ]),
    ).toEqual({ active: 3, onTrack: 1, behind: 1, late: 1, average: 60 });
    expect(goalSummary([]).average).toBeNull();
  });
});
