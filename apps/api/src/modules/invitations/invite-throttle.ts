import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { CLIENT_IP_RESOLVER, type ClientIpResolver } from '../../common/client-ip.js';
import { RATE_LIMIT_STORE } from '../../common/security/rate-limit.config.js';
import type { RateLimitStore } from '../../common/security/rate-limit.store.js';
import {
  INVITE_RATE_LIMITER,
  INVITATIONS_CONFIG,
  type InvitationsConfig,
} from './invitations.config.js';
import { rateLimited } from './invitations.errors.js';

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Hook point for rate limiting the token endpoints. The default counts in the API's shared rate-limit store
 * (Valkey-backed across instances when `VALKEY_URL` is set, per process otherwise; see `common/security`).
 */
export interface InviteRateLimiter {
  consume(key: string): Promise<RateLimitDecision> | RateLimitDecision;
}

export class InMemoryInviteRateLimiter implements InviteRateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  consume(key: string): RateLimitDecision {
    const now = this.now();
    if (this.windows.size > 10_000) {
      for (const [k, w] of this.windows) if (now - w.start >= this.windowMs) this.windows.delete(k);
    }
    const current = this.windows.get(key);
    if (!current || now - current.start >= this.windowMs) {
      this.windows.set(key, { start: now, count: 1 });
      return { allowed: true, retryAfterSeconds: 0 };
    }
    current.count += 1;
    return current.count <= this.limit
      ? { allowed: true, retryAfterSeconds: 0 }
      : {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((current.start + this.windowMs - now) / 1000)),
        };
  }
}

/** A fixed per-minute limit counted in the API's shared rate-limit store (Valkey when configured, task 4.8a). */
export function storeRateLimiter(
  store: RateLimitStore,
  limit: number,
  windowMs = 60_000,
): InviteRateLimiter {
  return { consume: (key) => store.hit(key, limit, windowMs) };
}

export const defaultRateLimiterProvider = {
  provide: INVITE_RATE_LIMITER,
  inject: [INVITATIONS_CONFIG, RATE_LIMIT_STORE],
  useFactory: (config: InvitationsConfig, store: RateLimitStore): InviteRateLimiter =>
    storeRateLimiter(store, config.rateLimitPerMinute),
};

interface ThrottledRequest {
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
  auth?: { user?: { id: string } };
}
interface ThrottledResponse {
  setHeader(name: string, value: string): void;
}

@Injectable()
export class InviteThrottleGuard implements CanActivate {
  constructor(
    @Inject(INVITE_RATE_LIMITER) private readonly limiter: InviteRateLimiter,
    @Inject(CLIENT_IP_RESOLVER) private readonly clientIp: ClientIpResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<ThrottledRequest>();
    // Signed-in callers are limited per person; anonymous ones per real client address (see ClientIpResolver:
    // the web server forwards the visitor's address, trusted only together with the internal shared secret).
    const client = req.auth?.user?.id ?? this.clientIp.rateKey(req);
    const decision = await this.limiter.consume(`invite-token:${client}`);
    if (decision.allowed) return true;
    http
      .getResponse<ThrottledResponse>()
      .setHeader('Retry-After', String(decision.retryAfterSeconds));
    throw rateLimited(decision.retryAfterSeconds);
  }
}
