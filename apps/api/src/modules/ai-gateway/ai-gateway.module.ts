import { Module } from '@nestjs/common';
import { AiDailyCap } from './ai-daily-cap.js';
import { AiGatewayController } from './ai-gateway.controller.js';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';
import { AI_FEATURE_FLAGS } from './ai-gateway.flags.js';
import {
  AI_OUTCOME_LISTENER,
  AiGatewayService,
  aiGatewayProviders,
  aiOutcomeMetricsListener,
} from './ai-gateway.service.js';
import { AiPolicyService } from './ai-policy.service.js';

/**
 * AI gateway (task 4.3): provider-independent gateway with per-tenant policy, budgets, redaction, usage ledger and
 * audit. Requires `DatabaseModule` (global `DB`), `AuthModule` (global guards) and `TenantSettingsModule` (global flags). Exports `AiGatewayService` for
 * the AI features.
 */
@Module({
  controllers: [AiGatewayController],
  providers: [
    // Per-tenant flags (`ai`, `ai.external_providers`) from the global TenantSettingsModule (task 4.6a).
    { provide: AI_FEATURE_FLAGS, useExisting: FeatureFlagsService },
    { provide: AI_OUTCOME_LISTENER, useFactory: () => aiOutcomeMetricsListener() },
    ...aiGatewayProviders,
    AiDailyCap,
    AiGatewayService,
    AiPolicyService,
  ],
  exports: [AiGatewayService],
})
export class AiGatewayModule {}
