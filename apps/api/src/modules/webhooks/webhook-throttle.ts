import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { CLIENT_IP_RESOLVER, type ClientIpResolver } from '../../common/client-ip.js';
import {
  InMemoryInviteRateLimiter,
  type InviteRateLimiter,
} from '../invitations/invite-throttle.js';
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
  useFactory: (): InviteRateLimiter => new InMemoryInviteRateLimiter(webhookRateLimit()),
};

interface ThrottledRequest {
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}

/**
 * The webhook endpoints are public: each request costs a lookup, a decryption and an HMAC before it can be refused.
 * Every client address is limited per minute (same limiter contract as the invitation endpoints: per process by
 * default, a shared implementation can be bound to WEBHOOK_RATE_LIMITER).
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
