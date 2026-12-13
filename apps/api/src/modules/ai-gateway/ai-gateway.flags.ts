import type { AiFeatureFlags } from '@plan/ai-sdk';

/** Injection token for the feature flags the gateway reads (`ai`, `ai.external_providers`). */
export const AI_FEATURE_FLAGS = Symbol.for('plan:ai-feature-flags');

/**
 * Platform defaults of the AI flags (phase contract): `ai` on (local / mock providers only), `ai.external_providers`
 * off. The tenant-settings `FeatureFlagsService` has the same `isEnabled(orgId, key)` shape and replaces this
 * provider once it is part of the API (per-tenant overrides).
 */
export class PlatformDefaultAiFlags implements AiFeatureFlags {
  async isEnabled(_orgId: string, key: 'ai' | 'ai.external_providers'): Promise<boolean> {
    return key === 'ai';
  }
}
