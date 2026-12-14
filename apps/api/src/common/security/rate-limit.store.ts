import { Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';

/** Outcome of one counted request against one bucket. */
export interface RateLimitDecision {
  allowed: boolean;
  /** Whole seconds until the window resets (0 when allowed). */
  retryAfterSeconds: number;
}

/**
 * Fixed-window counter shared by every limiter of the API (global per-IP / per-user / per-organization, the stricter
 * per-route buckets, the invitation-token and webhook throttles). `hit` counts one request under `key` and says
 * whether it is still inside `limit` for the current window.
 */
export interface RateLimitStore {
  hit(key: string, limit: number, windowMs: number): Promise<RateLimitDecision>;
}

const MAX_KEYS = 50_000;

/** Per-process counters: correct for a single instance (development, tests) and the fallback when Valkey is down. */
export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly windows = new Map<string, { start: number; count: number; windowMs: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  hit(key: string, limit: number, windowMs: number): Promise<RateLimitDecision> {
    const now = this.now();
    if (this.windows.size > MAX_KEYS) {
      for (const [k, w] of this.windows) if (now - w.start >= w.windowMs) this.windows.delete(k);
      // Still full (a flood of distinct keys): forget the oldest half rather than grow without bound.
      if (this.windows.size > MAX_KEYS) {
        let drop = this.windows.size / 2;
        for (const k of this.windows.keys()) {
          if (drop-- <= 0) break;
          this.windows.delete(k);
        }
      }
    }
    const current = this.windows.get(key);
    if (!current || now - current.start >= current.windowMs) {
      this.windows.set(key, { start: now, count: 1, windowMs });
      return Promise.resolve(decide(1, limit, windowMs));
    }
    current.count += 1;
    return Promise.resolve(decide(current.count, limit, current.start + current.windowMs - now));
  }
}

function decide(count: number, limit: number, remainingMs: number): RateLimitDecision {
  return count <= limit
    ? { allowed: true, retryAfterSeconds: 0 }
    : { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)) };
}

/** INCR + set the expiry on the first hit of a window, atomically; returns the count and the remaining TTL (ms). */
const HIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); ttl = tonumber(ARGV[1]) end
return {count, ttl}`;

/** Key namespace in Valkey; the bucket key itself never holds a secret (ids and addresses only). */
export const RATE_LIMIT_KEY_PREFIX = 'plan:rl:';

/**
 * Valkey-backed counters shared by every API instance. When Valkey cannot answer, the request is counted by the
 * per-process fallback instead (never fail open to "unlimited", never fail closed and take the API down with Valkey).
 */
export class ValkeyRateLimitStore implements RateLimitStore {
  private readonly logger = new Logger('RateLimit');
  private lastWarning = 0;

  constructor(
    private readonly valkey: Pick<Redis, 'eval'>,
    private readonly fallback: RateLimitStore = new InMemoryRateLimitStore(),
  ) {}

  async hit(key: string, limit: number, windowMs: number): Promise<RateLimitDecision> {
    try {
      const reply = (await this.valkey.eval(
        HIT_SCRIPT,
        1,
        `${RATE_LIMIT_KEY_PREFIX}${key}`,
        String(windowMs),
      )) as [number, number];
      return decide(Number(reply[0]), limit, Number(reply[1]));
    } catch (error) {
      const now = Date.now();
      if (now - this.lastWarning > 60_000) {
        this.lastWarning = now;
        this.logger.warn(
          `Valkey unavailable for rate limiting, counting per process: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      }
      return this.fallback.hit(key, limit, windowMs);
    }
  }
}
