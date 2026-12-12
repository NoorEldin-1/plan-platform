/**
 * Fractional ranks for the ordered backlog (and the order of a sprint's tasks).
 *
 * A rank is a string over `0-9A-Za-z` (ASCII order = database order under COLLATE "C"), read as a base-62
 * fraction. `rankBetween(a, b)` always yields a rank strictly between two neighbours, so moving one task never
 * rewrites the others (stable ordering) and two people reordering different tasks never touch the same rows.
 * A rank never ends in the lowest digit ('0'): that keeps a gap open between any two ranks.
 */
export const RANK_DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = RANK_DIGITS.length;

/** Ranks longer than this are re-spread (see `spreadRanks`). The database allows 120. */
export const MAX_RANK_LENGTH = 40;

export const RANK_PATTERN = /^[0-9A-Za-z]{1,120}$/;

/** Byte-wise comparison: the order the database uses for `backlog_rank` (COLLATE "C"). */
export function compareRanks(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function isValidRank(rank: string): boolean {
  return RANK_PATTERN.test(rank) && !rank.endsWith('0');
}

const digitOf = (c: string | undefined): number => (c === undefined ? 0 : RANK_DIGITS.indexOf(c));

function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    // Skip the shared prefix (a is padded with the lowest digit).
    let n = 0;
    while ((a[n] ?? '0') === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const digitA = a ? digitOf(a[0]) : 0;
  const digitB = b !== null ? digitOf(b[0]) : BASE;
  if (digitB - digitA > 1) {
    return RANK_DIGITS[Math.round(0.5 * (digitA + digitB))] as string;
  }
  // Consecutive digits: use the longer neighbour's first digit, or extend a.
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return (RANK_DIGITS[digitA] as string) + midpoint(a.slice(1), null);
}

/**
 * A rank strictly between `a` (exclusive lower bound, null = start) and `b` (exclusive upper bound, null = end).
 * Throws when the bounds are not ordered `a < b` or are not valid ranks.
 */
export function rankBetween(a: string | null, b: string | null): string {
  if (a !== null && !isValidRank(a)) throw new Error(`invalid rank: ${a}`);
  if (b !== null && !isValidRank(b)) throw new Error(`invalid rank: ${b}`);
  if (a !== null && b !== null && compareRanks(a, b) >= 0) {
    throw new Error(`rank bounds out of order: ${a} >= ${b}`);
  }
  return midpoint(a ?? '', b);
}

/** `n` evenly spread ranks in ascending order (used to renumber a container whose ranks grew too long). */
export function spreadRanks(n: number): string[] {
  if (!Number.isInteger(n) || n < 0) throw new Error('n must be a non-negative integer');
  if (n === 0) return [];
  let width = 1;
  while (BASE ** width < 4 * (n + 1)) width++;
  const total = BigInt(BASE) ** BigInt(width);
  const step = total / BigInt(n + 1);
  const out: string[] = [];
  for (let i = 1; i <= n; i++) {
    let v = step * BigInt(i) + 1n;
    if (v % BigInt(BASE) === 0n) v += 1n;
    let s = '';
    let rest = v;
    for (let d = 0; d < width; d++) {
      s = (RANK_DIGITS[Number(rest % BigInt(BASE))] as string) + s;
      rest /= BigInt(BASE);
    }
    out.push(s);
  }
  return out;
}
