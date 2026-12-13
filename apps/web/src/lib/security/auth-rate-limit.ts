import { Redis } from 'ioredis';

/**
 * Per-address limit of the sign-in endpoints (`/auth/login`, `/auth/callback`): each one starts or finishes an
 * OIDC round trip, so a flood costs the identity provider too. Counted in Valkey (`VALKEY_URL`, same fixed-window
 * script and key namespace as the API) so the limit holds across web replicas; while Valkey cannot answer, each
 * process counts on its own (never unlimited, never down with Valkey). Only applied when the visitor's address is
 * known (see client-address.ts), never on a guessed one.
 */
export interface AuthRateLimiter {
  /** `0` when allowed, else the whole seconds until the window resets. */
  hit(key: string): Promise<number>;
}

export class InMemoryAuthRateLimiter implements AuthRateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    readonly limit: number,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  hit(key: string): Promise<number> {
    const now = this.now();
    if (this.windows.size > 10_000) {
      for (const [k, w] of this.windows) if (now - w.start >= this.windowMs) this.windows.delete(k);
      if (this.windows.size > 10_000) this.windows.clear();
    }
    const w = this.windows.get(key);
    if (!w || now - w.start >= this.windowMs) {
      this.windows.set(key, { start: now, count: 1 });
      return Promise.resolve(0);
    }
    w.count += 1;
    return Promise.resolve(
      w.count <= this.limit ? 0 : Math.max(1, Math.ceil((w.start + this.windowMs - now) / 1000)),
    );
  }
}

/** INCR + set the expiry on the first hit of a window, atomically; returns the count and the remaining TTL (ms). */
const HIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); ttl = tonumber(ARGV[1]) end
return {count, ttl}`;

/** Same namespace as the API limiter (`plan:rl:`), its own bucket name. */
export const AUTH_RATE_LIMIT_KEY_PREFIX = 'plan:rl:web-auth:';

export class ValkeyAuthRateLimiter implements AuthRateLimiter {
  private lastWarning = 0;

  constructor(
    private readonly valkey: Pick<Redis, 'eval'>,
    readonly limit: number,
    private readonly fallback: AuthRateLimiter = new InMemoryAuthRateLimiter(limit),
    private readonly windowMs = 60_000,
  ) {}

  async hit(key: string): Promise<number> {
    try {
      const reply = (await this.valkey.eval(
        HIT_SCRIPT,
        1,
        `${AUTH_RATE_LIMIT_KEY_PREFIX}${key}`,
        String(this.windowMs),
      )) as [number, number];
      const count = Number(reply[0]);
      return count <= this.limit ? 0 : Math.max(1, Math.ceil(Number(reply[1]) / 1000));
    } catch (error) {
      const now = Date.now();
      if (now - this.lastWarning > 60_000) {
        this.lastWarning = now;
        console.warn(
          '[auth] Valkey unavailable for the sign-in rate limit, counting per process:',
          error instanceof Error ? error.message : 'unknown error',
        );
      }
      return this.fallback.hit(key);
    }
  }
}

/** `WEB_AUTH_RATE_LIMIT_PER_MINUTE` (default 30, 1-100000). */
export function authRateLimit(env: Record<string, string | undefined> = process.env): number {
  const raw = env.WEB_AUTH_RATE_LIMIT_PER_MINUTE?.trim();
  const n = raw ? Number(raw) : 30;
  if (!Number.isInteger(n) || n < 1 || n > 100_000) {
    throw new Error('WEB_AUTH_RATE_LIMIT_PER_MINUTE must be an integer from 1 to 100000');
  }
  return n;
}

/** The limiter for this process: Valkey-backed when `VALKEY_URL` is set, else per process (development). */
export function createAuthRateLimiter(
  env: Record<string, string | undefined> = process.env,
): AuthRateLimiter {
  const limit = authRateLimit(env);
  const url = env.VALKEY_URL?.trim();
  if (!url) return new InMemoryAuthRateLimiter(limit);
  const client = new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
    retryStrategy: (attempt) => Math.min(attempt * 200, 2000),
  });
  // ioredis emits 'error' on every failed (re)connect; without a listener Node would crash the process.
  client.on('error', () => undefined);
  return new ValkeyAuthRateLimiter(client, limit);
}
