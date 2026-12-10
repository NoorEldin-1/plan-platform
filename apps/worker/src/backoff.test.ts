import { describe, expect, it } from 'vitest';
import { backoffDelayMs } from './backoff.js';

const opts = { baseMs: 1000, maxMs: 60_000 };

describe('backoffDelayMs', () => {
  it('doubles per attempt: bounds are [exp/2, exp]', () => {
    for (const [attempt, exp] of [
      [1, 1000],
      [2, 2000],
      [3, 4000],
      [4, 8000],
      [5, 16_000],
      [6, 32_000],
    ] as const) {
      expect(backoffDelayMs(attempt, opts, () => 0)).toBe(exp / 2);
      expect(backoffDelayMs(attempt, opts, () => 1)).toBe(exp);
    }
  });

  it('is capped at maxMs however many attempts were made', () => {
    expect(backoffDelayMs(7, opts, () => 1)).toBe(60_000);
    expect(backoffDelayMs(50, opts, () => 1)).toBe(60_000);
    expect(backoffDelayMs(10_000, opts, () => 0)).toBe(30_000);
  });

  it('spreads retries out with jitter (never identical for different random draws, always within bounds)', () => {
    const values = new Set<number>();
    for (let i = 0; i < 200; i += 1) {
      const d = backoffDelayMs(3, opts);
      expect(d).toBeGreaterThanOrEqual(2000);
      expect(d).toBeLessThanOrEqual(4000);
      values.add(d);
    }
    expect(values.size).toBeGreaterThan(50);
  });

  it('treats a nonsensical attempt count as the first attempt', () => {
    expect(backoffDelayMs(0, opts, () => 1)).toBe(1000);
    expect(backoffDelayMs(-4, opts, () => 1)).toBe(1000);
    expect(backoffDelayMs(2.9, opts, () => 1)).toBe(2000);
  });

  it('is monotonic in the attempt number for a fixed draw', () => {
    let prev = 0;
    for (let a = 1; a <= 12; a += 1) {
      const d = backoffDelayMs(a, opts, () => 0.5);
      expect(d).toBeGreaterThanOrEqual(prev);
      prev = d;
    }
  });
});
