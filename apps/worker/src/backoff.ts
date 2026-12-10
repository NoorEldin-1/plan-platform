export interface BackoffOptions {
  baseMs: number;
  maxMs: number;
}

/**
 * Delay before the next delivery attempt, given how many attempts were already made (>= 1).
 * Exponential (base * 2^(attempt-1), capped) with "equal jitter": half of the delay is fixed, half is random, so
 * retries of many events that failed together (relay outage) spread out instead of stampeding, yet never fall
 * below half of the exponential step. Result is within [exp/2, exp].
 */
export function backoffDelayMs(
  attempts: number,
  options: BackoffOptions,
  random: () => number = Math.random,
): number {
  const n = Math.max(1, Math.floor(attempts));
  const exp = Math.min(options.maxMs, options.baseMs * 2 ** Math.min(n - 1, 30));
  return Math.round(exp / 2 + random() * (exp / 2));
}
