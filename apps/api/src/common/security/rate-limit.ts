import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedRequest } from '../../auth/auth.types.js';
import { CLIENT_IP_RESOLVER, type ClientIpResolver } from '../client-ip.js';
import { type CorrelatedRequest, resolveCorrelationId } from '../correlation.js';
import { toErrorResponse } from '../error.filter.js';
import {
  RATE_LIMIT_CONFIG,
  RATE_LIMIT_STORE,
  type RateLimitBucket,
  type RateLimitConfig,
} from './rate-limit.config.js';
import type { RateLimitDecision, RateLimitStore } from './rate-limit.store.js';

export const RATE_LIMIT_BUCKET_KEY = 'plan:rate-limit-bucket';

/**
 * Puts a route in a stricter bucket on top of the global limits: AI calls (provider cost), exports (heavy reads).
 * Counted per signed-in user, or per client address on an anonymous route.
 */
export const RateLimit = (bucket: RateLimitBucket): MethodDecorator & ClassDecorator =>
  SetMetadata(RATE_LIMIT_BUCKET_KEY, bucket);

/** Which limit refused the request; returned in `details.scope` (never the key: it holds an address or an id). */
export type RateLimitScope = 'ip' | 'user' | 'organization' | RateLimitBucket | (string & {});

/** The 429 of the error contract: `RATE_LIMITED`, `details.retryAfterSeconds`, plus the `Retry-After` header. */
export function rateLimitedError(scope: RateLimitScope, retryAfterSeconds: number): HttpException {
  return new HttpException(
    { code: 'RATE_LIMITED', message: 'Too many requests', details: { scope, retryAfterSeconds } },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

/** Paths never counted: probes and the token-protected metrics scrape (the scraper polls on a fixed schedule). */
export const RATE_LIMIT_EXEMPT_PATHS: readonly string[] = ['/health', '/ready', '/metrics'];

export function isRateLimitExempt(path: string): boolean {
  const clean = path.split('?')[0] ?? '';
  return RATE_LIMIT_EXEMPT_PATHS.some((p) => clean === p || clean === `${p}/`);
}

interface MiddlewareRequest extends CorrelatedRequest {
  originalUrl?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string | undefined };
}
interface MiddlewareResponse {
  status(code: number): MiddlewareResponse;
  setHeader(name: string, value: string): void;
  json(body: unknown): void;
}

/**
 * Global per-client-address limit, applied before routing and authentication so floods of unauthenticated
 * requests (token guessing, scraping) are refused cheaply. The address comes from {@link ClientIpResolver}: the
 * visitor address forwarded by our web server is honoured only with the internal proxy secret.
 */
export function ipRateLimitMiddleware(
  config: RateLimitConfig,
  store: RateLimitStore,
  clientIp: ClientIpResolver,
): (req: MiddlewareRequest, res: MiddlewareResponse, next: (error?: unknown) => void) => void {
  return (req, res, next) => {
    if (!config.enabled || isRateLimitExempt(req.originalUrl ?? req.url ?? '/')) return next();
    store
      .hit(`ip:${clientIp.rateKey(req)}`, config.perIp, config.windowMs)
      .then((decision) => {
        if (decision.allowed) return next();
        const correlationId = req.correlationId ?? resolveCorrelationId(undefined);
        const { status, body } = toErrorResponse(
          rateLimitedError('ip', decision.retryAfterSeconds),
          correlationId,
        );
        res.setHeader('Retry-After', String(decision.retryAfterSeconds));
        res.setHeader('x-correlation-id', correlationId);
        res.status(status).json(body);
      })
      .catch(next);
  };
}

type GuardRequest = AuthenticatedRequest & {
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string | undefined };
};

/**
 * Per-user and per-organization limits plus the stricter route buckets. Runs after authentication (registered after
 * the auth guards), so it sees who is calling. Anonymous routes are covered by the per-address middleware and, for
 * a bucketed route, by the bucket counted per address.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(RATE_LIMIT_CONFIG) private readonly config: RateLimitConfig,
    @Inject(RATE_LIMIT_STORE) private readonly store: RateLimitStore,
    @Inject(CLIENT_IP_RESOLVER) private readonly clientIp: ClientIpResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.config.enabled || context.getType() !== 'http') return true;
    const http = context.switchToHttp();
    const req = http.getRequest<GuardRequest>();
    const { windowMs } = this.config;
    const checks: [RateLimitScope, string, number][] = [];
    const userId = req.auth?.user.id;
    if (userId) checks.push(['user', `user:${userId}`, this.config.perUser]);
    const orgId = req.auth?.organization?.organizationId;
    if (orgId) checks.push(['organization', `org:${orgId}`, this.config.perOrg]);
    const bucket = this.reflector.getAllAndOverride<RateLimitBucket | undefined>(
      RATE_LIMIT_BUCKET_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (bucket) {
      const who = userId ? `user:${userId}` : `ip:${this.clientIp.rateKey(req)}`;
      checks.push([bucket, `${bucket}:${who}`, this.config.buckets[bucket]]);
    }
    for (const [scope, key, limit] of checks) {
      const decision: RateLimitDecision = await this.store.hit(key, limit, windowMs);
      if (!decision.allowed) {
        http
          .getResponse<{ setHeader(name: string, value: string): void }>()
          .setHeader('Retry-After', String(decision.retryAfterSeconds));
        throw rateLimitedError(scope, decision.retryAfterSeconds);
      }
    }
    return true;
  }
}
