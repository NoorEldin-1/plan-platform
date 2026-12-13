/**
 * Tenant feature flags for the web app (task 4.6a).
 *
 * Pure module (no `server-only`, no Next imports) so it is unit-testable: `fetchEnabledFeatureFlags` asks the API
 * which flags are on for the organization. The per-request cache and the access token live in `session.ts`, which
 * calls it once per request and hands the result to the shell through the session (`session.featureFlags`).
 * The flags only SHAPE the UI (hidden navigation): the API answers 404 `FEATURE_DISABLED` for a disabled feature.
 */
import {
  BUILTIN_FEATURE_FLAG_DEFAULTS,
  enabledFeatureFlags,
  isFeatureFlagKey,
  type FeatureFlagKey,
} from '@plan/types';

/** Built-in defaults: used only by mock sessions and as a mapper default, never as an outage fallback (fetch fails closed). */
export const DEFAULT_ENABLED_FEATURE_FLAGS: readonly FeatureFlagKey[] = Object.freeze(
  enabledFeatureFlags(BUILTIN_FEATURE_FLAG_DEFAULTS),
);

/**
 * Process-wide cache of the answers (a few seconds, `FEATURE_FLAGS_CACHE_TTL_MS`, default 3000, 0 = off) so a busy
 * web server does not add an API round trip to every page. Flags are per organization, not per user. Staleness bound:
 * a change made in another process is seen after at most the TTL; a change made through this web server calls
 * `invalidateFeatureFlagsCache`. Failures are never cached.
 */
const cache = new Map<string, { flags: FeatureFlagKey[]; expiresAt: number }>();

export function featureFlagsCacheTtlMs(
  env: Record<string, string | undefined> = process.env,
): number {
  const n = Number(env.FEATURE_FLAGS_CACHE_TTL_MS);
  return env.FEATURE_FLAGS_CACHE_TTL_MS?.trim() && Number.isInteger(n) && n >= 0 && n <= 60_000
    ? n
    : 3000;
}

/** Bumped on every invalidation; a fetch that started before a bump never writes the cache. */
let epoch = 0;

export function invalidateFeatureFlagsCache(orgId?: string): void {
  epoch += 1;
  if (orgId === undefined) cache.clear();
  else cache.delete(orgId);
}

export async function fetchEnabledFeatureFlags(
  apiBaseUrl: string,
  accessToken: string,
  orgId: string,
  fetchImpl: typeof fetch = fetch,
  forward: Record<string, string> = {},
  now: () => number = Date.now,
): Promise<FeatureFlagKey[]> {
  const hit = cache.get(orgId);
  if (hit && hit.expiresAt > now()) return [...hit.flags];
  const startedAt = epoch;
  // Every failure branch below returns [] (fail closed: gated pages and nav entries hide, the API still enforces).
  try {
    const res = await fetchImpl(`${apiBaseUrl}/settings/feature-flags`, {
      headers: {
        ...forward,
        authorization: `Bearer ${accessToken}`,
        accept: 'application/json',
        'x-org-id': orgId,
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { enabled?: unknown };
    if (!Array.isArray(body.enabled)) return [];
    const flags = body.enabled.filter(isFeatureFlagKey);
    const ttl = featureFlagsCacheTtlMs();
    if (ttl > 0 && epoch === startedAt) cache.set(orgId, { flags, expiresAt: now() + ttl });
    return [...flags];
  } catch {
    return [];
  }
}

/** True when the feature is on in the given enabled list (the one place the UI asks "is it on"). */
export function isFeatureOn(enabled: readonly string[], key: FeatureFlagKey): boolean {
  return enabled.includes(key);
}
