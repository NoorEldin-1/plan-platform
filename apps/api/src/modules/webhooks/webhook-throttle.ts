import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { CLIENT_IP_RESOLVER, type ClientIpResolver } from '../../common/client-ip.js';
import { RATE_LIMIT_STORE } from '../../common/security/rate-limit.config.js';
import type { RateLimitStore } from '../../common/security/rate-limit.store.js';
import { type InviteRateLimiter, storeRateLimiter } from '../invitations/invite-throttle.js';
import { WEBHOOK_ERROR } from './webhooks.service.js';

export const WEBHOOK_RATE_LIMITER = Symbol('WEBHOOK_RATE_LIMITER');

/** Requests per minute one client address may send to the webhook endpoints (WEBHOOK_RATE_LIMIT_PER_MINUTE). */
export function webhookRateLimit(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.WEBHOOK_RATE_LIMIT_PER_MINUTE ?? 300);
  if (!Number.isInteger(n) || n < 1)
    throw new Error('WEBHOOK_RATE_LIMIT_PER_MINUTE must be a positive integer');
  return n;
}

export const webhookRateLimiterProvider = {
  provide: WEBHOOK_RATE_LIMITER,
  inject: [RATE_LIMIT_STORE],
  useFactory: (store: RateLimitStore): InviteRateLimiter =>
    storeRateLimiter(store, webhookRateLimit()),
};

interface ThrottledRequest {
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}

/**
 * The webhook endpoints are public: each request costs a lookup, a decryption and an HMAC before it can be refused.
 * Every client address is limited per minute, counted in the API's shared rate-limit store (Valkey across instances
 * when configured, task 4.8a), on top of the global per-address limit.
 */
@Injectable()
export class WebhookThrottleGuard implements CanActivate {
  constructor(
    @Inject(WEBHOOK_RATE_LIMITER) private readonly limiter: InviteRateLimiter,
    @Inject(CLIENT_IP_RESOLVER) private readonly clientIp: ClientIpResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const decision = await this.limiter.consume(
      `webhook:${this.clientIp.resolve(http.getRequest<ThrottledRequest>())}`,
    );
    if (decision.allowed) return true;
    http
      .getResponse<{ setHeader(name: string, value: string): void }>()
      .setHeader('Retry-After', String(decision.retryAfterSeconds));
    throw new HttpException(
      {
        code: WEBHOOK_ERROR.RATE_LIMITED,
        message: 'Too many requests',
        details: { retryAfterSeconds: decision.retryAfterSeconds },
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
