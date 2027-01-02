import { HttpException } from '@nestjs/common';
import {
  AiGateway,
  InMemoryAiGatewayStore,
  MockAiProvider,
  AiBudgetExceededError,
  AiFeatureDisabledError,
  AiPolicyDeniedError,
  AiUnavailableError,
} from '@plan/ai-sdk';
import type { PrismaClient } from '@plan/database';
import { createMetrics } from '@plan/observability';
import { describe, expect, it } from 'vitest';
import { toErrorResponse } from '../../common/error.filter.js';
import { assistDailyCap } from './ai-daily-cap.js';
import { toHttpError } from './ai-gateway.errors.js';
import { PlatformDefaultAiFlags } from './ai-gateway.flags.js';
import { aiOutcomeMetricsListener, createAiGateway, gatewayHooks } from './ai-gateway.service.js';
import { policyFromRow } from './ai-gateway.store.js';

const response = (e: unknown) => toErrorResponse(toHttpError(e), 'corr-1');

describe('AI gateway error mapping (HTTP contract)', () => {
  it('AiUnavailableError -> 503 AI_UNAVAILABLE (message kept, it is safe)', () => {
    expect(response(new AiUnavailableError('timeout'))).toEqual({
      status: 503,
      body: {
        error: {
          code: 'AI_UNAVAILABLE',
          message: 'AI assistance is temporarily unavailable',
          details: { reason: 'timeout' },
          correlationId: 'corr-1',
        },
      },
    });
  });

  it.each([
    [new AiBudgetExceededError('tokens'), 429, 'AI_BUDGET_EXCEEDED'],
    [new AiPolicyDeniedError('external_providers_disabled'), 403, 'AI_POLICY_DENIED'],
    [new AiFeatureDisabledError(), 404, 'FEATURE_DISABLED'],
  ])('%s -> %i %s', (error, status, code) => {
    const r = response(error);
    expect(r.status).toBe(status);
    expect(r.body.error.code).toBe(code);
  });

  it('leaves other errors untouched', () => {
    const e = new Error('boom');
    expect(toHttpError(e)).toBe(e);
    expect(toHttpError(new AiUnavailableError('timeout'))).toBeInstanceOf(HttpException);
  });
});

describe('platform default flags', () => {
  it('ai on, external providers off', async () => {
    const f = new PlatformDefaultAiFlags();
    expect(await f.isEnabled('org', 'ai')).toBe(true);
    expect(await f.isEnabled('org', 'ai.external_providers')).toBe(false);
  });
});

describe('policy row mapping', () => {
  it('default policy has a finite budget: no row = platform defaults (20 USD a month, 30 days retention, all redaction on, local providers only)', () => {
    expect(policyFromRow(null)).toEqual({
      allowedProviders: [],
      allowedModels: [],
      externalProvidersAllowed: false,
      defaultProvider: null,
      defaultModel: null,
      monthlyTokenBudget: null,
      monthlyCostBudgetMicros: 20_000_000,
      retentionDays: 30,
      redaction: { emails: true, phones: true, tokens: true, customPatterns: [] },
    });
  });
});

describe('assist daily cap', () => {
  it('defaults to 100 and accepts a sane override', () => {
    expect(assistDailyCap({})).toBe(100);
    expect(assistDailyCap({ AI_ASSIST_DAILY_CAP: '7' })).toBe(7);
    for (const bad of ['0', '-3', '1.5', 'lots', '10001'])
      expect(assistDailyCap({ AI_ASSIST_DAILY_CAP: bad }), bad).toBe(100);
  });
});

describe('gateway wiring', () => {
  const db = {} as PrismaClient;
  const flags = new PlatformDefaultAiFlags();

  it('production refuses the mock provider unless explicitly enabled', () => {
    expect(() =>
      createAiGateway(db, flags, undefined, { NODE_ENV: 'production', AI_MOCK_INPROCESS: 'true' }),
    ).toThrow('must never run in production');
    expect(() =>
      createAiGateway(db, flags, undefined, {
        NODE_ENV: 'production',
        AI_MOCK_URL: 'http://mock-llm:4910',
      }),
    ).toThrow('must never run in production');
  });

  it('production without providers boots with AI unavailable', () => {
    expect(
      createAiGateway(db, flags, undefined, { NODE_ENV: 'production' }).describeProviders(),
    ).toEqual([]);
  });

  it('development defaults to the in-process mock', () => {
    expect(
      createAiGateway(db, flags, undefined, { NODE_ENV: 'development' }).describeProviders(),
    ).toEqual([
      {
        id: 'mock',
        kind: 'local',
        chatModels: ['mock-chat'],
        embeddingModel: 'mock-embed',
        default: true,
      },
    ]);
  });
});

describe('plan_ai_requests_total', () => {
  it('a gateway call increments the counter by outcome only, with no tenant or prompt data in labels', async () => {
    const metrics = createMetrics();
    const store = new InMemoryAiGatewayStore();
    const gateway = new AiGateway({
      providers: [new MockAiProvider()],
      store,
      flags: new PlatformDefaultAiFlags(),
      timeoutMs: 500,
      breaker: { failureThreshold: 3, cooldownMs: 60_000 },
      onOutcome: aiOutcomeMetricsListener(metrics),
    });
    const orgId = '7d1f3b2a-1111-4c2d-9e8f-0123456789ab';
    const req = {
      orgId,
      actorId: 'user-secret-actor',
      purpose: 'assistant.summary',
      messages: [{ role: 'user' as const, content: 'mail me at owner@example.com' }],
      correlationId: 'corr-secret',
    };
    await gateway.complete(req);
    store.setPolicy(orgId, { monthlyTokenBudget: 1 });
    await expect(gateway.complete(req)).rejects.toBeInstanceOf(AiBudgetExceededError);

    const values = (await metrics.aiRequests.get()).values;
    expect(values.map((v) => [v.labels, v.value])).toEqual(
      expect.arrayContaining([
        [{ outcome: 'success' }, 1],
        [{ outcome: 'budget_exceeded' }, 1],
      ]),
    );
    for (const v of values) expect(Object.keys(v.labels)).toEqual(['outcome']);
    const text = await metrics.registry.metrics();
    for (const secret of [
      orgId,
      'user-secret-actor',
      'corr-secret',
      'owner@example.com',
      'assistant.summary',
      'mock',
    ])
      expect(text).not.toContain(secret);
  });
});

describe('settle failure and plan_ai_requests_total', () => {
  class FailingSettleStore extends InMemoryAiGatewayStore {
    override async settle(): Promise<void> {
      throw new Error('db down');
    }
  }
  const gatewayWith = (metrics: ReturnType<typeof createMetrics>, provider: MockAiProvider) =>
    new AiGateway({
      providers: [provider],
      store: new FailingSettleStore(),
      flags: new PlatformDefaultAiFlags(),
      timeoutMs: 500,
      breaker: { failureThreshold: 3, cooldownMs: 60_000 },
      ...gatewayHooks(aiOutcomeMetricsListener(metrics)),
    });
  const req = {
    orgId: '7d1f3b2a-1111-4c2d-9e8f-0123456789ab',
    actorId: 'u',
    purpose: 'assistant.summary',
    messages: [{ role: 'user' as const, content: 'hi' }],
    correlationId: 'c',
  };
  const total = async (m: ReturnType<typeof createMetrics>) =>
    (await m.aiRequests.get()).values.map((v) => [v.labels.outcome, v.value]);

  it('a success whose usage write fails is counted exactly once, as success', async () => {
    const metrics = createMetrics();
    await gatewayWith(metrics, new MockAiProvider()).complete(req);
    expect(await total(metrics)).toEqual([['success', 1]]);
  });

  it('a provider failure whose usage write fails is counted exactly once, as unavailable', async () => {
    const metrics = createMetrics();
    const provider = new MockAiProvider();
    provider.script('server_error');
    await expect(gatewayWith(metrics, provider).complete(req)).rejects.toBeInstanceOf(
      AiUnavailableError,
    );
    expect(await total(metrics)).toEqual([['unavailable', 1]]);
  });
});
