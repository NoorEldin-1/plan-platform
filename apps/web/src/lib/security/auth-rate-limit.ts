/**
 * Per-address limit of the sign-in endpoints (`/auth/login`, `/auth/callback`): each one starts or finishes an
 * OIDC round trip, so a flood costs the identity provider too. Counted per web-server process (the reverse proxy
 * should add its own limit in front, see docs/security.md); only applied when the visitor's address is known
 * (`TRUSTED_PROXY_HOPS`), never on a guessed one.
 */
export class AuthRateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    readonly limit: number,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** `0` when allowed, else the whole seconds until the window resets. */
  hit(key: string): number {
    const now = this.now();
    if (this.windows.size > 10_000) {
      for (const [k, w] of this.windows) if (now - w.start >= this.windowMs) this.windows.delete(k);
      if (this.windows.size > 10_000) this.windows.clear();
    }
    const w = this.windows.get(key);
    if (!w || now - w.start >= this.windowMs) {
      this.windows.set(key, { start: now, count: 1 });
      return 0;
    }
    w.count += 1;
    return w.count <= this.limit
      ? 0
      : Math.max(1, Math.ceil((w.start + this.windowMs - now) / 1000));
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
