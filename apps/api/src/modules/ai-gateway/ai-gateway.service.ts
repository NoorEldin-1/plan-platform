import { getMetrics, type PlanMetrics } from '@plan/observability';
import { Inject, Injectable, Optional } from '@nestjs/common';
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
import { AiDailyCap } from './ai-daily-cap.js';
import { toHttpError } from './ai-gateway.errors.js';
import { AI_FEATURE_FLAGS } from './ai-gateway.flags.js';
import { PrismaAiGatewayStore, aiGatewayLogger } from './ai-gateway.store.js';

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

/**
 * Gateway hooks of the API: outcomes go to the metrics listener (the gateway reports exactly one per request);
 * a usage row that could not be settled is only logged for reconciliation (it stays pending, and the retention job
 * closes it as abandoned at its reserved estimate) and is NOT counted again as an outcome.
 */
export function gatewayHooks(onOutcome?: AiOutcomeListener): {
  onOutcome?: AiOutcomeListener;
  onSettleError: (error: unknown, usageId: string) => void;
} {
  return {
    ...(onOutcome ? { onOutcome } : {}),
    onSettleError: (error, usageId) => {
      aiGatewayLogger.error(`ai usage ${usageId} could not be settled: ${String(error)}`);
    },
  };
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
    ...gatewayHooks(onOutcome),
  });
}

/**
 * The AI gateway for API use-cases (task 4.4 builds on it). Same contract as `AiGateway` from `@plan/ai-sdk`, with
 * its errors already mapped to the HTTP contract: 503 `AI_UNAVAILABLE`, 429 `AI_BUDGET_EXCEEDED`,
 * 403 `AI_POLICY_DENIED`, 404 `FEATURE_DISABLED`; and 429 `AI_DAILY_CAP` in front of it.
 */
@Injectable()
export class AiGatewayService {
  constructor(
    @Inject(AI_GATEWAY) readonly gateway: AiGateway,
    @Optional() private readonly cap?: AiDailyCap,
  ) {}

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    await this.cap?.check(req);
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
