import { Global, Module } from '@nestjs/common';
import {
  FEATURE_FLAG_CACHE_TTL_MS,
  FEATURE_FLAG_DEFAULTS,
  FeatureFlagsService,
  loadFeatureFlagCacheTtlMs,
  loadFeatureFlagDefaults,
} from './feature-flags.service.js';
import { IntegrationsController } from './integrations.controller.js';
import { FeatureGuard } from './require-feature.js';
import { TenantSettingsController } from './tenant-settings.controller.js';
import { TenantSettingsService } from './tenant-settings.service.js';

/**
 * Tenant settings and feature flags (task 4.6a). Global so any module can use `@RequireFeature(key)` or inject
 * `FeatureFlagsService` without importing this module. Requires `DatabaseModule` (global `DB`) and `AuthModule`.
 */
@Global()
@Module({
  controllers: [TenantSettingsController, IntegrationsController],
  providers: [
    { provide: FEATURE_FLAG_DEFAULTS, useFactory: () => loadFeatureFlagDefaults() },
    { provide: FEATURE_FLAG_CACHE_TTL_MS, useFactory: () => loadFeatureFlagCacheTtlMs() },
    FeatureFlagsService,
    FeatureGuard,
    TenantSettingsService,
  ],
  exports: [FeatureFlagsService, FeatureGuard],
})
export class TenantSettingsModule {}
