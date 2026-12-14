/** Injection token of the {@link RateLimitConfig}. */
export const RATE_LIMIT_CONFIG = Symbol.for('plan:rate-limit-config');
/** Injection token of the shared {@link import('./rate-limit.store.js').RateLimitStore}. */
export const RATE_LIMIT_STORE = Symbol.for('plan:rate-limit-store');

/** The stricter per-route buckets (counted per signed-in user, or per client address when anonymous). */
export type RateLimitBucket = 'ai' | 'export';

export interface RateLimitConfig {
  enabled: boolean;
  windowMs: number;
  /** Every request, per client address (before authentication: also caps token guessing). */
  perIp: number;
  /** Every authenticated request, per user. */
  perUser: number;
  /** Every organization-scoped request, per organization (all its members together). */
  perOrg: number;
  buckets: Record<RateLimitBucket, number>;
}

const DEFAULTS = {
  RATE_LIMIT_IP_PER_MINUTE: 1200,
  RATE_LIMIT_USER_PER_MINUTE: 600,
  RATE_LIMIT_ORG_PER_MINUTE: 6000,
  RATE_LIMIT_AI_PER_MINUTE: 30,
  RATE_LIMIT_EXPORT_PER_MINUTE: 10,
} as const;

function positiveInt(env: Record<string, string | undefined>, name: keyof typeof DEFAULTS): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === '') return DEFAULTS[name];
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 1_000_000) {
    throw new Error(`${name} must be an integer from 1 to 1000000`);
  }
  return n;
}

/**
 * Reads the API rate limits. `RATE_LIMIT_ENABLED` defaults to on, except under `NODE_ENV=test` where the shared
 * integration harnesses fire thousands of requests from one address (the rate-limit tests enable it explicitly).
 * Production refuses to start with rate limiting switched off.
 */
export function loadRateLimitConfig(
  env: Record<string, string | undefined> = process.env,
): RateLimitConfig {
  const flag = env.RATE_LIMIT_ENABLED?.trim().toLowerCase();
  if (flag !== undefined && flag !== '' && flag !== 'true' && flag !== 'false') {
    throw new Error('RATE_LIMIT_ENABLED must be true or false');
  }
  const enabled =
    flag === 'true' || ((flag === undefined || flag === '') && env.NODE_ENV !== 'test');
  if (!enabled && env.NODE_ENV === 'production') {
    throw new Error('RATE_LIMIT_ENABLED=false is not allowed in production');
  }
  if (enabled && env.NODE_ENV === 'production') assertProxyTrustConfigured(env);
  return {
    enabled,
    windowMs: 60_000,
    perIp: positiveInt(env, 'RATE_LIMIT_IP_PER_MINUTE'),
    perUser: positiveInt(env, 'RATE_LIMIT_USER_PER_MINUTE'),
    perOrg: positiveInt(env, 'RATE_LIMIT_ORG_PER_MINUTE'),
    buckets: {
      ai: positiveInt(env, 'RATE_LIMIT_AI_PER_MINUTE'),
      export: positiveInt(env, 'RATE_LIMIT_EXPORT_PER_MINUTE'),
    },
  };
}

/**
 * Production guard (review I-1): every page render and server action reaches the API from the web server, so
 * without the forwarding set-up (the shared `INTERNAL_PROXY_SECRET`, and `TRUSTED_PROXY_HOPS` so the web server
 * knows which `x-forwarded-for` entry is real) all visitors would share the web server's per-address bucket and a
 * handful of busy users would rate-limit the whole site. Refuse to start instead.
 */
export function assertProxyTrustConfigured(env: Record<string, string | undefined>): void {
  const secret = env.INTERNAL_PROXY_SECRET?.trim() ?? '';
  if (secret.length < 32 || /dev-only|change-me/i.test(secret)) {
    throw new Error(
      'Rate limiting in production needs INTERNAL_PROXY_SECRET (at least 32 characters, not the development value)',
    );
  }
  const hops = Number(env.TRUSTED_PROXY_HOPS?.trim() ?? '');
  if (!Number.isInteger(hops) || hops < 1 || hops > 5) {
    throw new Error(
      'Rate limiting in production needs TRUSTED_PROXY_HOPS (an integer from 1 to 5: the reverse proxies in front of the web app)',
    );
  }
}
