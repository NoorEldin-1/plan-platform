import { Module } from '@nestjs/common';
import { AiGatewayController } from './ai-gateway.controller.js';
import { AI_FEATURE_FLAGS, PlatformDefaultAiFlags } from './ai-gateway.flags.js';
import {
  AI_OUTCOME_LISTENER,
  AiGatewayService,
  aiGatewayProviders,
  aiOutcomeMetricsListener,
} from './ai-gateway.service.js';
import { AiPolicyService } from './ai-policy.service.js';

/**
 * AI gateway (task 4.3): provider-independent gateway with per-tenant policy, budgets, redaction, usage ledger and
 * audit. Requires `DatabaseModule` (global `DB`) and `AuthModule` (global guards). Exports `AiGatewayService` for
 * the AI features.
 */
@Module({
  controllers: [AiGatewayController],
  providers: [
    { provide: AI_FEATURE_FLAGS, useClass: PlatformDefaultAiFlags },
    { provide: AI_OUTCOME_LISTENER, useFactory: () => aiOutcomeMetricsListener() },
    ...aiGatewayProviders,
    AiGatewayService,
    AiPolicyService,
  ],
  exports: [AiGatewayService],
})
export class AiGatewayModule {}
