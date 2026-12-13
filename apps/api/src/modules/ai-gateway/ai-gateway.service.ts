import { getMetrics, type PlanMetrics } from '@plan/observability';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { PrismaClient } from '@plan/database';
import {
  AiGateway,
  loadAiRuntimeConfig,
  type AiFeatureFlags,
  type AiRequestOutcome,
  type CompleteRequest,
  type CompleteResult,
  type EmbedRequest,
  type EmbedResult,
} from '@plan/ai-sdk';
import { DB } from '../../database/database.module.js';
import { toHttpError } from './ai-gateway.errors.js';
import { AI_FEATURE_FLAGS } from './ai-gateway.flags.js';
import { PrismaAiGatewayStore } from './ai-gateway.store.js';

/** Injection token of the process-wide {@link AiGateway} (one circuit breaker per provider per process). */
export const AI_GATEWAY = Symbol.for('plan:ai-gateway');

/** Metrics hook for `plan_ai_requests_total{outcome}` (bound by `AiGatewayModule` to the process metrics). */
export const AI_OUTCOME_LISTENER = Symbol.for('plan:ai-outcome-listener');
export type AiOutcomeListener = (outcome: AiRequestOutcome) => void;

/**
 * Counts every gateway request in `plan_ai_requests_total{outcome}`. The only label is the fixed outcome enum: no
 * org, actor, purpose, model or prompt data ever becomes a label.
 */
export function aiOutcomeMetricsListener(
  metrics: Pick<PlanMetrics, 'aiRequests'> = getMetrics(),
): AiOutcomeListener {
  return (outcome) => metrics.aiRequests.inc({ outcome });
}

export function createAiGateway(
  db: PrismaClient,
  flags: AiFeatureFlags,
  onOutcome?: AiOutcomeListener,
  env: Record<string, string | undefined> = process.env,
): AiGateway {
  const config = loadAiRuntimeConfig(env);
  return new AiGateway({
    providers: config.providers,
    ...(config.defaultProvider ? { defaultProvider: config.defaultProvider } : {}),
    store: new PrismaAiGatewayStore(db),
    flags,
    timeoutMs: config.timeoutMs,
    breaker: config.breaker,
    ...(onOutcome ? { onOutcome } : {}),
    onSettleError: (error, usageId) => {
      // The row stays pending: the retention job closes it as abandoned; logged for reconciliation.
      new Logger('AiGateway').error(`ai usage ${usageId} could not be settled: ${String(error)}`);
      try {
        onOutcome?.('error');
      } catch {
        // metrics never break a request
      }
    },
  });
}

/**
 * The AI gateway for API use-cases (task 4.4 builds on it). Same contract as `AiGateway` from `@plan/ai-sdk`, with
 * its errors already mapped to the HTTP contract: 503 `AI_UNAVAILABLE`, 429 `AI_BUDGET_EXCEEDED`,
 * 403 `AI_POLICY_DENIED`, 404 `FEATURE_DISABLED`.
 */
@Injectable()
export class AiGatewayService {
  constructor(@Inject(AI_GATEWAY) readonly gateway: AiGateway) {}

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    try {
      return await this.gateway.complete(req);
    } catch (error) {
      throw toHttpError(error);
    }
  }

  async embed(req: EmbedRequest): Promise<EmbedResult> {
    try {
      return await this.gateway.embed(req);
    } catch (error) {
      throw toHttpError(error);
    }
  }

  providers() {
    return this.gateway.describeProviders();
  }
}

export const aiGatewayProviders = [
  {
    provide: AI_GATEWAY,
    inject: [DB, AI_FEATURE_FLAGS, { token: AI_OUTCOME_LISTENER, optional: true }],
    useFactory: (db: PrismaClient, flags: AiFeatureFlags, onOutcome?: AiOutcomeListener) =>
      createAiGateway(db, flags, onOutcome),
  },
];
