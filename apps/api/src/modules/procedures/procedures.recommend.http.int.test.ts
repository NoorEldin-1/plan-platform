import 'reflect-metadata';
import { createHash } from 'node:crypto';
import {
  AiGateway,
  mockEmbedding,
  type AiProvider,
  type ProviderChatRequest,
  type ProviderChatResult,
} from '@plan/ai-sdk';
import { withSystem } from '@plan/database';
import type { ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { AiGatewayService, PrismaAiGatewayStore } from '../ai-gateway/index.js';
import { FeatureFlagsService } from '../tenant-settings/index.js';
import {
  RECOMMEND_MAX_TOKENS,
  RECOMMEND_PURPOSE,
  type RecommendationDto,
} from './recommend.service.js';

// Delivery procedure (v1.2), task 6: template ranking through the AI gateway with the deterministic fallback.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

type Role = keyof OrgAccessHarness['fx']['orgA']['users'];
const as = (role: Role): ActingClient => h.api.as(h.fx.orgA.users[role], h.fx.orgA.id);
const owner = (): ActingClient => as('owner');
const sys = <T>(fn: Parameters<typeof withSystem<T>>[0]) =>
  withSystem(fn, { db: h.systemDb, context: { orgId: h.fx.orgA.id } });

const PDF_BRIEF =
  'An agent that classifies support tickets and drafts replies, connecting Zendesk and our CRM, small admin page';

/** A provider answering every chat with `content`; records the requests. */
class FixedProvider implements AiProvider {
  readonly id = 'mock';
  readonly kind = 'local' as const;
  readonly chatModels = ['mock-chat'];
  readonly embeddingModel = 'mock-embed';
  readonly costPer1kTokensMicros = 0;
  readonly requests: ProviderChatRequest[] = [];
  constructor(private readonly content: string) {}
  async chat(req: ProviderChatRequest): Promise<ProviderChatResult> {
    this.requests.push(req);
    return {
      content: this.content,
      toolCalls: [],
      usage: { promptTokens: 10, completionTokens: 10 },
      finishReason: 'stop',
    };
  }
  async embed(req: { input: string[] }) {
    return {
      vectors: req.input.map((t) => mockEmbedding(t)),
      usage: { promptTokens: req.input.length, completionTokens: 0 },
    };
  }
}

async function withProvider<T>(provider: AiProvider, fn: () => Promise<T>): Promise<T> {
  const service = h.app.get(AiGatewayService) as unknown as { gateway: AiGateway };
  const original = service.gateway;
  service.gateway = new AiGateway({
    providers: [provider],
    store: new PrismaAiGatewayStore(h.db),
    flags: h.app.get(FeatureFlagsService),
    timeoutMs: 2_000,
    breaker: { failureThreshold: 100, cooldownMs: 1 },
  });
  try {
    return await fn();
  } finally {
    service.gateway = original;
  }
}

const recommend = (brief: string, who = owner()) =>
  who.post<RecommendationDto>('procedure-templates/recommend', { brief });

describe('procedure template ranking', () => {
  it('AI off: the keyword rules rank the PDF brief T1, T4, T2', async () => {
    const off = await owner().patch('settings/feature-flags', { flags: { ai: false } });
    expect(off.status, off.text).toBe(200);
    try {
      const res = await recommend(PDF_BRIEF);
      expect(res.status, res.text).toBe(200);
      expect(res.body.source).toBe('rules');
      expect(res.body.ranking.map((r) => r.code)).toEqual(['T1', 'T4', 'T2']);
      expect(res.body.noStrongFit).toBe(false);
      expect(res.body.ranking[0]!.templateId).toMatch(/^[0-9a-f-]{36}$/);
    } finally {
      const on = await owner().patch('settings/feature-flags', { flags: { ai: true } });
      expect(on.status, on.text).toBe(200);
    }
  });

  it('a valid AI answer is used and stored with source ai (900 output tokens at most)', async () => {
    const provider = new FixedProvider(
      JSON.stringify({
        ranking: [
          { code: 'T4', score: 72, reasons: ['Two integrations'], tailoring: ['merge:S4->S3'] },
          { code: 'T1', score: 88, reasons: ['An AI agent'], tailoring: ['bogus'] },
          { code: 'ZZ', score: 99, reasons: ['unknown code'] },
          { code: 'T2', score: 40, reasons: [] },
        ],
      }),
    );
    const res = await withProvider(provider, () => recommend(PDF_BRIEF));
    expect(res.status, res.text).toBe(200);
    expect(res.body.source).toBe('ai');
    expect(res.body.ranking.map((r) => [r.code, r.score])).toEqual([
      ['T1', 88],
      ['T4', 72],
      ['T2', 40],
    ]);
    expect(res.body.ranking[0]!.tailoring).toEqual([]);
    expect(res.body.ranking[1]!.tailoring).toEqual(['merge:S4->S3']);
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]!.maxTokens).toBe(RECOMMEND_MAX_TOKENS);
    const row = await sys((tx) =>
      tx.templateRecommendation.findFirstOrThrow({ where: { id: res.body.recommendationId } }),
    );
    expect(row.source).toBe('ai');
    expect(row.briefHash).toBe(createHash('sha256').update(PDF_BRIEF).digest('hex'));
    const usage = await sys((tx) =>
      tx.aiUsage.findFirst({
        where: { purpose: RECOMMEND_PURPOSE },
        orderBy: { createdAt: 'desc' },
      }),
    );
    expect(usage).not.toBeNull();
  });

  it('an invalid AI answer falls back to the rules (no 500)', async () => {
    const res = await withProvider(new FixedProvider('Sure! T1 looks best.'), () =>
      recommend(PDF_BRIEF),
    );
    expect(res.status, res.text).toBe(200);
    expect(res.body.source).toBe('rules');
    expect(res.body.ranking.map((r) => r.code)).toEqual(['T1', 'T4', 'T2']);
  });

  it('no strong fit offers a hybrid of the top two', async () => {
    const res = await withProvider(new FixedProvider('not json'), () =>
      recommend('A small page with some data for the team to review weekly'),
    );
    expect(res.status, res.text).toBe(200);
    expect(res.body.noStrongFit).toBe(true);
    expect(res.body.hybrid).toEqual([res.body.ranking[0]!.code, res.body.ranking[1]!.code]);
  });

  it('a brief under 20 characters is refused (422)', async () => {
    const res = await recommend('too short');
    expect(res.status, res.text).toBe(422);
  });

  it('needs project.create', async () => {
    const res = await recommend(PDF_BRIEF, as('employee'));
    expect(res.status, res.text).toBe(403);
  });

  it('the audit keeps the brief hash, never the brief', async () => {
    const res = await recommend(`${PDF_BRIEF} and a private note 4711`);
    expect(res.status, res.text).toBe(200);
    const audit = await sys((tx) =>
      tx.auditLog.findFirstOrThrow({
        where: {
          operation: 'procedure.recommendation.created',
          resourceId: res.body.recommendationId,
        },
      }),
    );
    const text = JSON.stringify(audit.summary);
    expect(text).not.toContain('private note 4711');
    expect(text).toContain(
      createHash('sha256').update(`${PDF_BRIEF} and a private note 4711`).digest('hex'),
    );
  });

  it('creating the project records the chosen code and reason on the recommendation', async () => {
    const rec = await recommend(PDF_BRIEF);
    expect(rec.status, rec.text).toBe(200);
    const chosen = rec.body.ranking.find((r) => r.code === 'T4')!;
    const res = await owner().post<{ id: string }>('projects', {
      title: 'Ticket agent',
      code: `R${Math.floor(Math.random() * 90000 + 10000)}`,
      ownerMembershipId: h.fx.orgA.memberships.project_manager.id,
      startDate: '2026-12-21',
      targetDate: '2027-04-30',
      procedure: {
        templateId: chosen.templateId,
        recommendationId: rec.body.recommendationId,
        chosenReason: 'Integrations matter more than the agent',
      },
    });
    expect(res.status, res.text).toBe(201);
    const row = await sys((tx) =>
      tx.templateRecommendation.findFirstOrThrow({ where: { id: rec.body.recommendationId } }),
    );
    expect(row).toMatchObject({
      projectId: res.body.id,
      chosenCode: 'T4',
      chosenReason: 'Integrations matter more than the agent',
    });
  });
});
