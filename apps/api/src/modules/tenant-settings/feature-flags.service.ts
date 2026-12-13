import { Inject, Injectable } from '@nestjs/common';
import { assertUuid, setTenantContext, type PrismaClient, type Tx } from '@plan/database';
import {
  mergeFeatureFlags,
  parseFeatureFlagDefaults,
  type FeatureFlagKey,
  type FeatureFlagMap,
} from '@plan/types';
import { DB } from '../../database/database.module.js';

/** Platform defaults (`FEATURE_FLAG_DEFAULTS` env over the built-ins). Parsed once at boot: a typo fails startup. */
export const FEATURE_FLAG_DEFAULTS = Symbol.for('plan:feature-flag-defaults');

/** Seconds-scale in-process cache of flag reads (`FEATURE_FLAG_CACHE_TTL_MS`, default 5000, 0 turns it off). */
export const FEATURE_FLAG_CACHE_TTL_MS = Symbol.for('plan:feature-flag-cache-ttl-ms');
export const DEFAULT_FEATURE_FLAG_CACHE_TTL_MS = 5000;

export function loadFeatureFlagCacheTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.FEATURE_FLAG_CACHE_TTL_MS?.trim();
  if (!raw) return DEFAULT_FEATURE_FLAG_CACHE_TTL_MS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 60_000) {
    throw new Error('FEATURE_FLAG_CACHE_TTL_MS must be an integer between 0 and 60000');
  }
  return n;
}

export function loadFeatureFlagDefaults(env: NodeJS.ProcessEnv = process.env): FeatureFlagMap {
  return parseFeatureFlagDefaults(env.FEATURE_FLAG_DEFAULTS);
}

/**
 * Per-tenant feature flags: the platform defaults merged with the organization's override rows. Reads run in the
 * tenant's RLS context, so another organization's overrides can never be seen.
 *
 * `resolve` / `isEnabled` are cached per organization for a few seconds (hot gated routes). A change made through
 * THIS instance invalidates the entry at once; another API instance (or a direct database edit) is seen after at most
 * the TTL, which is the documented staleness bound. The worker reads the table without a cache.
 */
@Injectable()
export class FeatureFlagsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(FEATURE_FLAG_DEFAULTS) private readonly defaults: FeatureFlagMap,
    @Inject(FEATURE_FLAG_CACHE_TTL_MS) private readonly ttlMs: number,
  ) {}

  /** Bumped on every invalidation; a read that started before a bump never writes the cache (no stale re-fill). */
  private epoch = 0;
  private readonly cache = new Map<string, { flags: FeatureFlagMap; expiresAt: number }>();

  /** Drops the cached flags of one organization (or all). Call after a local write. */
  invalidate(organizationId?: string): void {
    this.epoch += 1;
    if (organizationId === undefined) this.cache.clear();
    else this.cache.delete(organizationId);
  }

  platformDefaults(): FeatureFlagMap {
    return { ...this.defaults };
  }

  /** Effective flags inside an open tenant transaction (used by writers that must read their own change). */
  async resolveIn(tx: Tx, organizationId: string): Promise<FeatureFlagMap> {
    const rows = await tx.tenantFeatureFlag.findMany({
      where: { organizationId },
      select: { key: true, enabled: true },
    });
    return mergeFeatureFlags(this.defaults, rows);
  }

  /** Effective flags of an organization. Needs no user: the tenant policy keys on the organization only. */
  async resolve(organizationId: string): Promise<FeatureFlagMap> {
    const orgId = assertUuid(organizationId, 'organizationId');
    const hit = this.cache.get(orgId);
    if (hit && hit.expiresAt > Date.now()) return { ...hit.flags };
    const startedAt = this.epoch;
    const flags = await this.db.$transaction(async (tx) => {
      await setTenantContext(tx, { orgId });
      return this.resolveIn(tx, orgId);
    });
    if (this.ttlMs > 0 && this.epoch === startedAt)
      this.cache.set(orgId, { flags, expiresAt: Date.now() + this.ttlMs });
    return { ...flags };
  }

  async isEnabled(organizationId: string, key: FeatureFlagKey): Promise<boolean> {
    return (await this.resolve(organizationId))[key];
  }
}
