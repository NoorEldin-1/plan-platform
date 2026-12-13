import type { PrismaClient } from '@plan/database';
import {
  mergeFeatureFlags,
  parseFeatureFlagDefaults,
  type FeatureFlagKey,
  type FeatureFlagMap,
} from '@plan/types';
import { inTenant } from './tenant.js';

/**
 * Worker-side accessor for tenant feature flags (task 4.6a): the same table and platform defaults as the API's
 * `FeatureFlagsService`, read under the tenant's RLS context (the worker role has SELECT only).
 */
export interface WorkerFeatureFlags {
  resolve(organizationId: string): Promise<FeatureFlagMap>;
  isEnabled(organizationId: string, key: FeatureFlagKey): Promise<boolean>;
}

export function createWorkerFeatureFlags(
  db: PrismaClient,
  env: NodeJS.ProcessEnv = process.env,
): WorkerFeatureFlags {
  const defaults = parseFeatureFlagDefaults(env.FEATURE_FLAG_DEFAULTS);
  const resolve = (organizationId: string): Promise<FeatureFlagMap> =>
    inTenant(db, organizationId, async (tx) =>
      mergeFeatureFlags(
        defaults,
        await tx.tenantFeatureFlag.findMany({
          where: { organizationId },
          select: { key: true, enabled: true },
        }),
      ),
    );
  return {
    resolve,
    isEnabled: async (organizationId, key) => (await resolve(organizationId))[key],
  };
}
