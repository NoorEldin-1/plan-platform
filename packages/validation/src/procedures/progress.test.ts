import { describe, expect, it } from 'vitest';
import type { ProgressStage } from './progress.js';
import { computeProgress } from './progress.js';

const st = (
  code: string,
  weight: number,
  status: ProgressStage['status'],
  position: number,
  kind: 'stage' | 'gate' = 'stage',
): ProgressStage => ({ code, weight, status, position, kind });
const base = [
  st('S1', 5, 'done', 0),
  st('S2', 5, 'done', 1),
  st('G1', 0, 'approved', 2, 'gate'),
  st('S3', 8, 'done', 3),
  st('S4', 7, 'done', 4),
  st('S5', 5, 'done', 5),
  st('G2', 0, 'approved', 6, 'gate'),
  st('S6', 5, 'done', 7),
  st('S7', 35, 'in_progress', 8),
  st('S8', 10, 'locked', 9),
  st('S9', 5, 'locked', 10),
  st('S10', 7, 'locked', 11),
  st('G3', 0, 'locked', 12, 'gate'),
  st('S11', 5, 'locked', 13),
  st('S12', 3, 'locked', 14),
];

describe('computeProgress', () => {
  it('adds S7 share of closed build tasks', () => {
    const r = computeProgress({
      stages: base,
      buildTasks: [
        { track: 'backend', closed: true },
        { track: 'backend', closed: false },
        { track: 'web', closed: true },
        { track: 'web', closed: true },
      ],
    });
    expect(r.raw).toBeCloseTo(35 + 35 * 0.75);
    expect(r.value).toBe(61);
    expect(r.tracks).toEqual([
      { track: 'backend', closed: 1, total: 2 },
      { track: 'web', closed: 2, total: 2 },
    ]);
  });
  it('caps at the first unapproved gate', () => {
    const s = base.map((x) => (x.code === 'G1' ? { ...x, status: 'pending' as const } : x));
    const r = computeProgress({ stages: s, buildTasks: [] });
    expect(r.value).toBe(10);
    expect(r.cap).toBe(10);
  });
  it('zero build tasks counts S7 as 0 until done', () => {
    expect(computeProgress({ stages: base, buildTasks: [] }).value).toBe(35);
  });
  it('merged stage weight already moved to S7 is not double counted', () => {
    const s = base.map((x) =>
      x.code === 'S4'
        ? { ...x, status: 'merged' as const, weight: 0 }
        : x.code === 'S7'
          ? { ...x, weight: 42 }
          : x,
    );
    expect(computeProgress({ stages: s, buildTasks: [{ track: null, closed: true }] }).value).toBe(
      28 + 42,
    );
  });
  it('reaches 100 when everything is done and every gate approved', () => {
    const s = base.map((x) =>
      x.kind === 'gate' ? { ...x, status: 'approved' as const } : { ...x, status: 'done' as const },
    );
    const r = computeProgress({ stages: s, buildTasks: [] });
    expect(r.value).toBe(100);
    expect(r.cap).toBe(100);
  });
});
