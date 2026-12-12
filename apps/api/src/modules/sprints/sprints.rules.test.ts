import { describe, expect, it } from 'vitest';
import {
  isCalendarDate,
  isUnfinished,
  planClose,
  rangesOverlap,
  validDateRange,
  type CloseTask,
} from './sprints.rules.js';

const t = (id: string, status: string, over: Partial<CloseTask> = {}): CloseTask => ({
  id,
  status,
  storyPoints: null,
  rank: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  ...over,
});

describe('unfinished work', () => {
  it('only completed and cancelled tasks are finished', () => {
    for (const s of [
      'backlog',
      'todo',
      'in_progress',
      'submitted',
      'in_review',
      'pending_approval',
      'changes_requested',
      'blocked',
    ]) {
      expect(isUnfinished(s), s).toBe(true);
    }
    expect(isUnfinished('completed')).toBe(false);
    expect(isUnfinished('cancelled')).toBe(false);
  });
});

describe('sprint dates', () => {
  it('accepts real calendar dates only', () => {
    expect(isCalendarDate('2026-12-31')).toBe(true);
    expect(isCalendarDate('2026-02-30')).toBe(false);
    expect(isCalendarDate('2026-2-3')).toBe(false);
    expect(isCalendarDate('nope')).toBe(false);
  });

  it('allows a one-day sprint but not an end before the start', () => {
    expect(validDateRange({ start: '2026-12-14', end: '2026-12-14' })).toBe(true);
    expect(validDateRange({ start: '2026-12-14', end: '2026-12-13' })).toBe(false);
    expect(validDateRange({ start: '2026-12-14', end: '2026-13-01' })).toBe(false);
  });

  it('detects overlap, including touching ends, and not adjacent ranges', () => {
    const a = { start: '2026-12-01', end: '2026-12-14' };
    expect(rangesOverlap(a, { start: '2026-12-14', end: '2026-12-20' })).toBe(true);
    expect(rangesOverlap(a, { start: '2026-12-15', end: '2026-12-20' })).toBe(false);
    expect(rangesOverlap(a, { start: '2026-11-01', end: '2026-12-01' })).toBe(true);
    expect(rangesOverlap(a, { start: '2026-12-05', end: '2026-12-06' })).toBe(true);
    expect(rangesOverlap(a, { start: '2026-10-01', end: '2026-11-30' })).toBe(false);
  });
});

describe('planClose', () => {
  it('keeps finished work and carries the rest', () => {
    const plan = planClose([
      t('a', 'completed', { storyPoints: 5 }),
      t('b', 'in_progress', { storyPoints: 3 }),
      t('c', 'cancelled', { storyPoints: 8 }),
      t('d', 'blocked', { storyPoints: 2 }),
    ]);
    expect(plan.finished.sort()).toEqual(['a', 'c']);
    expect(plan.carried.sort()).toEqual(['b', 'd']);
  });

  it('counts planned points without cancelled work and completed points for completed work only', () => {
    const plan = planClose([
      t('a', 'completed', { storyPoints: 5 }),
      t('b', 'todo', { storyPoints: 3 }),
      t('c', 'cancelled', { storyPoints: 8 }),
      t('d', 'in_review', { storyPoints: null }),
    ]);
    expect(plan.pointsPlanned).toBe(8);
    expect(plan.pointsCompleted).toBe(5);
  });

  it('carries tasks in rank order, then unranked by creation, then id', () => {
    const plan = planClose([
      t('u2', 'todo', { createdAt: '2026-12-03T00:00:00.000Z' }),
      t('r2', 'todo', { rank: 'b' }),
      t('u1', 'todo', { createdAt: '2026-12-02T00:00:00.000Z' }),
      t('r1', 'todo', { rank: 'a' }),
      t('u1b', 'todo', { createdAt: '2026-12-02T00:00:00.000Z' }),
    ]);
    expect(plan.carried).toEqual(['r1', 'r2', 'u1', 'u1b', 'u2']);
  });

  it('handles an empty sprint and an all-finished sprint', () => {
    expect(planClose([])).toEqual({
      finished: [],
      carried: [],
      pointsPlanned: 0,
      pointsCompleted: 0,
    });
    const done = planClose([t('a', 'completed', { storyPoints: 1 }), t('b', 'cancelled')]);
    expect(done.carried).toEqual([]);
    expect(done.finished).toHaveLength(2);
  });
});
