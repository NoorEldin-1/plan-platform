import { describe, expect, it } from 'vitest';
import {
  MAX_RANK_LENGTH,
  compareRanks,
  isValidRank,
  rankBetween,
  spreadRanks,
} from './sprints.rank.js';

const sorted = (xs: string[]): boolean =>
  xs.every((x, i) => i === 0 || compareRanks(xs[i - 1] as string, x) < 0);

describe('rankBetween', () => {
  it('gives a first rank for an empty list', () => {
    const r = rankBetween(null, null);
    expect(isValidRank(r)).toBe(true);
  });

  it('puts a rank before, after and between neighbours', () => {
    const mid = rankBetween(null, null);
    const before = rankBetween(null, mid);
    const after = rankBetween(mid, null);
    expect(compareRanks(before, mid)).toBeLessThan(0);
    expect(compareRanks(mid, after)).toBeLessThan(0);
    const between = rankBetween(before, mid);
    expect(compareRanks(before, between)).toBeLessThan(0);
    expect(compareRanks(between, mid)).toBeLessThan(0);
  });

  it('never ends in the lowest digit and stays valid for 500 random inserts', () => {
    let seed = 12345;
    const rnd = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const list: string[] = [];
    for (let i = 0; i < 500; i++) {
      const at = rnd(list.length + 1);
      const r = rankBetween(list[at - 1] ?? null, list[at] ?? null);
      expect(isValidRank(r)).toBe(true);
      list.splice(at, 0, r);
    }
    expect(sorted(list)).toBe(true);
    expect(new Set(list).size).toBe(500);
  });

  it('keeps adjacent inserts stable: other ranks never change', () => {
    const a = rankBetween(null, null);
    const c = rankBetween(a, null);
    const b = rankBetween(a, c);
    expect(sorted([a, b, c])).toBe(true);
  });

  it('grows only slowly when always inserting at the front or the back', () => {
    let front = rankBetween(null, null);
    let back = front;
    for (let i = 0; i < 100; i++) {
      front = rankBetween(null, front);
      back = rankBetween(back, null);
    }
    expect(front.length).toBeLessThan(MAX_RANK_LENGTH);
    expect(back.length).toBeLessThan(MAX_RANK_LENGTH);
  });

  it('rejects out-of-order and malformed bounds', () => {
    expect(() => rankBetween('b', 'a')).toThrow();
    expect(() => rankBetween('a', 'a')).toThrow();
    expect(() => rankBetween('a0', null)).toThrow();
    expect(() => rankBetween(null, 'x y')).toThrow();
  });

  it('compares like the database (byte order: digits < upper < lower)', () => {
    expect(compareRanks('9', 'A')).toBeLessThan(0);
    expect(compareRanks('Z', 'a')).toBeLessThan(0);
    expect(compareRanks('a', 'a')).toBe(0);
  });
});

describe('spreadRanks', () => {
  it('returns n strictly ascending valid ranks', () => {
    for (const n of [0, 1, 2, 61, 62, 63, 500, 5000]) {
      const r = spreadRanks(n);
      expect(r).toHaveLength(n);
      expect(sorted(r)).toBe(true);
      expect(r.every(isValidRank)).toBe(true);
    }
  });

  it('leaves room to insert between any two neighbours', () => {
    const r = spreadRanks(100);
    for (let i = 1; i < r.length; i++) {
      const mid = rankBetween(r[i - 1] as string, r[i] as string);
      expect(compareRanks(r[i - 1] as string, mid)).toBeLessThan(0);
      expect(compareRanks(mid, r[i] as string)).toBeLessThan(0);
    }
  });

  it('rejects bad counts', () => {
    expect(() => spreadRanks(-1)).toThrow();
    expect(() => spreadRanks(1.5)).toThrow();
  });
});
