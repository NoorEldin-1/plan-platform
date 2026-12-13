import { HttpException } from '@nestjs/common';
import {
  AiBudgetExceededError,
  AiFeatureDisabledError,
  AiPolicyDeniedError,
  AiUnavailableError,
} from '@plan/ai-sdk';
import type { PrismaClient } from '@plan/database';
import { describe, expect, it } from 'vitest';
import { toErrorResponse } from '../../common/error.filter.js';
import { toHttpError } from './ai-gateway.errors.js';
import { PlatformDefaultAiFlags } from './ai-gateway.flags.js';
import { createAiGateway } from './ai-gateway.service.js';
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
  it('no row = platform defaults (30 days retention, all redaction on, local providers only)', () => {
    expect(policyFromRow(null)).toEqual({
      allowedProviders: [],
      allowedModels: [],
      externalProvidersAllowed: false,
      defaultProvider: null,
      defaultModel: null,
      monthlyTokenBudget: null,
      monthlyCostBudgetMicros: null,
      retentionDays: 30,
      redaction: { emails: true, phones: true, tokens: true, customPatterns: [] },
    });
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
