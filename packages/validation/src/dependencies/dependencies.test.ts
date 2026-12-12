import { describe, expect, it } from 'vitest';
import {
  checkNewEdge,
  createDependency,
  findDependencyPath,
  isScheduled,
  scheduleOverlapDays,
} from './index.js';

const e = (predecessorId: string, successorId: string) => ({ predecessorId, successorId });

describe('findDependencyPath', () => {
  const edges = [e('a', 'b'), e('b', 'c'), e('a', 'x'), e('x', 'y'), e('y', 'c')];
  it('returns the one-node path for the same task', () => {
    expect(findDependencyPath([], 'a', 'a')).toEqual(['a']);
  });
  it('finds a shortest path following the edge direction', () => {
    expect(findDependencyPath(edges, 'a', 'c')).toEqual(['a', 'b', 'c']);
  });
  it('does not walk edges backwards', () => {
    expect(findDependencyPath(edges, 'c', 'a')).toBeNull();
  });
  it('returns null for unconnected tasks and for an empty graph', () => {
    expect(findDependencyPath(edges, 'a', 'zzz')).toBeNull();
    expect(findDependencyPath([], 'a', 'b')).toBeNull();
  });
  it('terminates on a graph that already has a cycle', () => {
    expect(findDependencyPath([e('a', 'b'), e('b', 'a')], 'a', 'q')).toBeNull();
  });
});

describe('checkNewEdge', () => {
  it('rejects a self-link', () => {
    expect(checkNewEdge([], 'a', 'a')).toEqual({ ok: false, reason: 'self', path: ['a'] });
  });
  it('accepts an edge that keeps the graph acyclic, including a diamond', () => {
    expect(checkNewEdge([e('a', 'b'), e('a', 'c'), e('b', 'd')], 'c', 'd')).toEqual({ ok: true });
  });
  it('rejects a direct reverse link and reports the closing path', () => {
    expect(checkNewEdge([e('a', 'b')], 'b', 'a')).toEqual({
      ok: false,
      reason: 'cycle',
      path: ['b', 'a', 'b'],
    });
  });
  it('rejects a long cycle', () => {
    const chain = [e('a', 'b'), e('b', 'c'), e('c', 'd')];
    expect(checkNewEdge(chain, 'd', 'a')).toEqual({
      ok: false,
      reason: 'cycle',
      path: ['d', 'a', 'b', 'c', 'd'],
    });
  });
  it('accepts a duplicate pair (uniqueness is a separate rule)', () => {
    expect(checkNewEdge([e('a', 'b')], 'a', 'b')).toEqual({ ok: true });
  });
});

describe('scheduleOverlapDays', () => {
  const pred = { startDate: '2026-12-01', dueDate: '2026-12-10' };
  it('is a violation when the successor starts before the predecessor is due', () => {
    expect(scheduleOverlapDays(pred, { startDate: '2026-12-08', dueDate: '2026-12-20' })).toBe(2);
    expect(scheduleOverlapDays(pred, { startDate: '2026-12-09', dueDate: null })).toBe(1);
  });
  it('allows starting on the due day and later', () => {
    expect(scheduleOverlapDays(pred, { startDate: '2026-12-10', dueDate: null })).toBeNull();
    expect(scheduleOverlapDays(pred, { startDate: '2026-12-11', dueDate: null })).toBeNull();
  });
  it('is never a violation while a needed date is missing', () => {
    expect(scheduleOverlapDays({ startDate: null, dueDate: null }, pred)).toBeNull();
    expect(scheduleOverlapDays(pred, { startDate: null, dueDate: '2026-12-02' })).toBeNull();
  });
  it('counts across month and year boundaries', () => {
    expect(
      scheduleOverlapDays(
        { startDate: null, dueDate: '2027-01-02' },
        { startDate: '2026-12-30', dueDate: null },
      ),
    ).toBe(3);
  });
});

describe('isScheduled and createDependency', () => {
  it('needs both dates', () => {
    expect(isScheduled({ startDate: '2026-12-01', dueDate: '2026-12-02' })).toBe(true);
    expect(isScheduled({ startDate: '2026-12-01', dueDate: null })).toBe(false);
  });
  it('defaults the type and rejects unknown keys and non-uuids', () => {
    const id = '4f9c1f8e-0000-4000-8000-000000000001';
    expect(createDependency.parse({ predecessorId: id }).type).toBe('finish_to_start');
    expect(createDependency.safeParse({ predecessorId: 'nope' }).success).toBe(false);
    expect(createDependency.safeParse({ predecessorId: id, lag: 1 }).success).toBe(false);
    expect(createDependency.safeParse({ predecessorId: id, type: 'start_to_start' }).success).toBe(
      false,
    );
  });
});
