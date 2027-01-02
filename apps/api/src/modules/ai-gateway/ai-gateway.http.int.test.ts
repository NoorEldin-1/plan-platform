import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import {
  AiBudgetExceededError,
  AiGateway,
  AiPolicyDeniedError,
  AiUnavailableError,
  MockAiProvider,
  type AiFeatureFlags,
  type AiProvider,
  type CompleteRequest,
  type ProviderChatResult,
} from '@plan/ai-sdk';
import { setTenantContext, withSystem } from '@plan/database';
import { expectForbidden, expectUnauthorized } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  bootOrgAccess,
  type OrgAccessHarness,
  type TestOrg,
} from '../../testing/org-access-harness.js';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';
import { AI_FEATURE_FLAGS } from './ai-gateway.flags.js';
import { AiGatewayService } from './ai-gateway.service.js';
import { PrismaAiGatewayStore } from './ai-gateway.store.js';
import type { AiPolicyDto, AiUsageDto } from './ai-policy.service.js';

// Task 4.3: the AI gateway against the real module stack and PostgreSQL (RLS, grants, advisory-lock budget).

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

interface ErrBody {
  error: { code: string; details?: Record<string, unknown> };
}
const code = (res: { body: unknown }) => (res.body as ErrBody).error?.code;

const flags = (
  over: Partial<Record<'ai' | 'ai.external_providers', boolean>> = {},
): AiFeatureFlags => {
  const v = { ai: true, 'ai.external_providers': false, ...over };
  return { isEnabled: async (_o, k) => v[k] };
};

function gatewayFor(
  providers: AiProvider[],
  f: AiFeatureFlags = flags(),
  timeoutMs = 2_000,
): AiGateway {
  return new AiGateway({
    providers,
    store: new PrismaAiGatewayStore(h.db),
    flags: f,
    timeoutMs,
    breaker: { failureThreshold: 3, cooldownMs: 60_000 },
  });
}

const policyBody = (over: Record<string, unknown> = {}) => ({
  allowedProviders: [],
  allowedModels: [],
  externalProvidersAllowed: false,
  defaultProvider: null,
  defaultModel: null,
  monthlyTokenBudget: null,
  monthlyCostBudgetMicros: null,
  retentionDays: 30,
  redaction: { emails: true, phones: true, tokens: true, customPatterns: [] },
  ...over,
});

async function setPolicy(org: TestOrg, over: Record<string, unknown> = {}): Promise<AiPolicyDto> {
  const api = h.api.as(org.owner.user, org.org.id);
  const current = await api.get<AiPolicyDto>('ai/policy');
  const res = await api.put<AiPolicyDto>(
    'ai/policy',
    policyBody({ expectedVersion: current.body.version, ...over }),
  );
  expect(res.status, res.text).toBe(200);
  return res.body;
}

const ask = (org: TestOrg, over: Partial<CompleteRequest> = {}): CompleteRequest => ({
  orgId: org.org.id,
  actorId: org.owner.user.id,
  purpose: 'assistant.summary',
  permittedAction: 'propose',
  messages: [{ role: 'user', content: 'Summarize: mail sara@example.com, call +20 10 1234 5678' }],
  correlationId: `corr-${Math.random().toString(36).slice(2)}`,
  ...over,
});

describe('auth: 401 / 403', () => {
  it.each([
    ['GET', 'ai/policy'],
    ['PUT', 'ai/policy'],
    ['GET', 'ai/usage'],
  ])('%s /%s without a token is 401', async (method, path) => {
    await expectUnauthorized(
      await h.api
        .anonymous(h.fx.orgA.id)
        .request(method, path, { body: method === 'GET' ? undefined : {} }),
    );
  });

  it.each([
    'executive',
    'department_manager',
    'project_manager',
    'employee',
    'marketing_manager',
  ] as const)('%s (no ai.manage_policy) gets 403 on every route', async (role) => {
    const api = h.api.as(h.fx.orgA.users[role], h.fx.orgA.id);
    await expectForbidden(await api.get('ai/policy'));
    await expectForbidden(await api.put('ai/policy', policyBody()));
    await expectForbidden(await api.get('ai/usage'));
  });
});

describe('policy CRUD', () => {
  it('reads the platform defaults, creates, updates (versioned) and audits the change', async () => {
    const org = await h.freshOrg('AiPolicy');
    const api = h.api.as(org.owner.user, org.org.id);
    const initial = await api.get<AiPolicyDto>('ai/policy');
    expect(initial.status).toBe(200);
    expect(initial.headers.get('cache-control')).toBe('no-store');
    expect(initial.body).toMatchObject({
      version: null,
      updatedAt: null,
      policy: { retentionDays: 30, externalProvidersAllowed: false, allowedProviders: [] },
    });
    expect(initial.body.providers.map((p) => p.id)).toContain('mock');

    const created = await api.put<AiPolicyDto>(
      'ai/policy',
      policyBody({
        allowedProviders: ['mock', 'mock'],
        defaultProvider: 'mock',
        allowedModels: ['mock-chat'],
        defaultModel: 'mock-chat',
        monthlyTokenBudget: 100_000,
        monthlyCostBudgetMicros: 5_000_000,
        retentionDays: 7,
        redaction: {
          emails: true,
          phones: false,
          tokens: true,
          customPatterns: [{ name: 'client code', pattern: 'CL-\\d{4}' }],
        },
      }),
    );
    expect(created.status, created.text).toBe(200);
    expect(created.body.version).toBe(1);
    expect(created.body.policy).toMatchObject({
      allowedProviders: ['mock'],
      monthlyTokenBudget: 100_000,
      monthlyCostBudgetMicros: 5_000_000,
      retentionDays: 7,
      redaction: { phones: false, customPatterns: [{ name: 'client code', pattern: 'CL-\\d{4}' }] },
    });

    const updated = await api.put<AiPolicyDto>(
      'ai/policy',
      policyBody({ expectedVersion: 1, retentionDays: 0 }),
    );
    expect(updated.status, updated.text).toBe(200);
    expect(updated.body).toMatchObject({
      version: 2,
      policy: { retentionDays: 0, allowedProviders: [] },
    });

    const audit = await api.get<{
      items: {
        operation: string;
        summary: { before: { retentionDays: number }; after: { retentionDays: number } };
      }[];
    }>('audit-logs', { query: { operation: 'ai.policy.update' } });
    expect(audit.status, audit.text).toBe(200);
    expect(
      audit.body.items.map((i) => [i.summary.before.retentionDays, i.summary.after.retentionDays]),
    ).toEqual([
      [7, 0],
      [30, 7],
    ]);
  });

  it('stale or missing versions are 409 STALE_VERSION', async () => {
    const org = await h.freshOrg('AiStale');
    const api = h.api.as(org.owner.user, org.org.id);
    expect(code(await api.put('ai/policy', policyBody({ expectedVersion: 1 })))).toBe(
      'STALE_VERSION',
    );
    expect((await api.put('ai/policy', policyBody())).status).toBe(200);
    const again = await api.put('ai/policy', policyBody());
    expect(again.status).toBe(409);
    expect(code(again)).toBe('STALE_VERSION');
    expect(code(await api.put('ai/policy', policyBody({ expectedVersion: 7 })))).toBe(
      'STALE_VERSION',
    );
  });

  it.each([
    ['unknown field', { surprise: true }, 'VALIDATION_FAILED'],
    ['negative retention', { retentionDays: -1 }, 'VALIDATION_FAILED'],
    ['retention over 10 years', { retentionDays: 3651 }, 'VALIDATION_FAILED'],
    ['fractional budget', { monthlyTokenBudget: 1.5 }, 'VALIDATION_FAILED'],
    ['bad provider id', { allowedProviders: ['Open AI'] }, 'VALIDATION_FAILED'],
    [
      'too many models',
      { allowedModels: Array.from({ length: 51 }, (_, i) => `m${i}`) },
      'VALIDATION_FAILED',
    ],
    [
      'catastrophic pattern',
      {
        redaction: {
          emails: true,
          phones: true,
          tokens: true,
          customPatterns: [{ name: 'x', pattern: '(a+)+$' }],
        },
      },
      'AI_REDACTION_PATTERN_INVALID',
    ],
    [
      'pattern matching nothing but the empty string',
      {
        redaction: {
          emails: true,
          phones: true,
          tokens: true,
          customPatterns: [{ name: 'x', pattern: 'a*' }],
        },
      },
      'AI_REDACTION_PATTERN_INVALID',
    ],
    [
      'duplicate pattern names',
      {
        redaction: {
          emails: true,
          phones: true,
          tokens: true,
          customPatterns: [
            { name: 'A', pattern: 'x1' },
            { name: 'a', pattern: 'x2' },
          ],
        },
      },
      'AI_POLICY_INVALID',
    ],
    [
      'default provider outside the allow-list',
      { allowedProviders: ['mock'], defaultProvider: 'ollama' },
      'AI_POLICY_INVALID',
    ],
    [
      'default model outside the allow-list',
      { allowedModels: ['mock-chat'], defaultModel: 'other' },
      'AI_POLICY_INVALID',
    ],
  ])('rejects %s with 422 %s', async (_name, over, errorCode) => {
    const org = await h.freshOrg('AiInvalid');
    const res = await h.api.as(org.owner.user, org.org.id).put('ai/policy', policyBody(over));
    expect(res.status, res.text).toBe(422);
    expect(code(res)).toBe(errorCode);
  });

  it('usage query is validated', async () => {
    const api = h.api.as(h.fx.orgA.users.owner, h.fx.orgA.id);
    expect((await api.get('ai/usage', { query: { limit: 0 } })).status).toBe(422);
    expect((await api.get('ai/usage', { query: { limit: 101 } })).status).toBe(422);
    expect((await api.get('ai/usage', { query: { cursor: 'x' } })).status).toBe(422);
  });
});

describe('gateway requests through the PostgreSQL store', () => {
  it('records usage + an audit row (provider, model, actor, purpose, permitted action, outcome, correlation id), redacted', async () => {
    const org = await h.freshOrg('AiUse');
    const provider = new MockAiProvider();
    const gateway = gatewayFor([provider]);
    const req = ask(org);
    const res = await gateway.complete(req);
    expect(res.redactions).toBe(2);
    expect(provider.received.join('\n')).not.toMatch(/sara@example\.com|1234 5678/);

    const usage = await h.api.as(org.owner.user, org.org.id).get<AiUsageDto>('ai/usage');
    expect(usage.status, usage.text).toBe(200);
    expect(usage.body.items).toHaveLength(1);
    const item = usage.body.items[0]!;
    expect(item).toMatchObject({
      id: res.usageId,
      actorUserId: org.owner.user.id,
      purpose: 'assistant.summary',
      permittedAction: 'propose',
      kind: 'chat',
      provider: 'mock',
      model: 'mock-chat',
      status: 'settled',
      outcome: 'success',
      redactions: 2,
      correlationId: req.correlationId,
      contentRetained: true,
    });
    expect(usage.body.tokensUsed).toBe(item.promptTokens + item.completionTokens);
    expect(JSON.stringify(usage.body)).not.toContain('sara@example.com');
    expect(JSON.stringify(usage.body)).not.toContain('[EMAIL]'); // the prompt text is never listed

    // Stored content is the REDACTED text; the audit row is linked and holds metadata only.
    const row = await h.db.$transaction(async (tx) => {
      await setTenantContext(tx, { orgId: org.org.id });
      return tx.aiUsage.findFirstOrThrow({ where: { id: res.usageId } });
    });
    expect(row.prompt).toContain('[EMAIL]');
    expect(row.prompt).not.toContain('sara@example.com');
    expect(row.auditLogId).not.toBeNull();
    const audit = await h.api.as(org.owner.user, org.org.id).get<{
      items: {
        id: string;
        operation: string;
        outcome: string;
        correlationId: string;
        actorUserId: string;
        summary: Record<string, unknown>;
      }[];
    }>('audit-logs', { query: { operation: 'ai.request' } });
    expect(audit.body.items).toHaveLength(1);
    expect(audit.body.items[0]).toMatchObject({
      id: row.auditLogId,
      outcome: 'success',
      correlationId: req.correlationId,
      actorUserId: org.owner.user.id,
      summary: {
        provider: 'mock',
        model: 'mock-chat',
        purpose: 'assistant.summary',
        permittedAction: 'propose',
        outcome: 'success',
      },
    });
    expect(JSON.stringify(audit.body.items[0]!.summary)).not.toMatch(/Summarize|EMAIL|sara/);
  });

  it('retention 0 stores no prompt or output', async () => {
    const org = await h.freshOrg('AiNoKeep');
    await setPolicy(org, { retentionDays: 0 });
    const res = await gatewayFor([new MockAiProvider()]).complete(ask(org));
    const row = await h.db.$transaction(async (tx) => {
      await setTenantContext(tx, { orgId: org.org.id });
      return tx.aiUsage.findFirstOrThrow({ where: { id: res.usageId } });
    });
    expect(row).toMatchObject({ prompt: null, output: null, outcome: 'success' });
  });

  it('the unavailable path: a failing provider is a 503-class error, settled and audited as a failure', async () => {
    const org = await h.freshOrg('AiDown');
    const provider = new MockAiProvider().script('server_error', 'timeout');
    const gateway = gatewayFor([provider], flags(), 300);
    await expect(gateway.complete(ask(org))).rejects.toMatchObject({
      code: 'AI_UNAVAILABLE',
      reason: 'server_error',
    });
    await expect(gateway.complete(ask(org))).rejects.toMatchObject({
      code: 'AI_UNAVAILABLE',
      reason: 'timeout',
    });
    const usage = await h.api.as(org.owner.user, org.org.id).get<AiUsageDto>('ai/usage');
    expect(
      usage.body.items.map((i) => [i.outcome, i.errorCode, i.promptTokens, i.contentRetained]),
    ).toEqual([
      ['unavailable', 'timeout', 0, false],
      ['unavailable', 'server_error', 0, false],
    ]);
    expect(usage.body.tokensUsed).toBe(0);
    const audit = await h.api
      .as(org.owner.user, org.org.id)
      .get<{ items: { outcome: string }[] }>('audit-logs', { query: { operation: 'ai.request' } });
    expect(audit.body.items.map((i) => i.outcome)).toEqual(['failure', 'failure']);

    // Through the Nest service the same failure is the HTTP contract error (503 AI_UNAVAILABLE).
    const service = new AiGatewayService(gatewayFor([new MockAiProvider().script('rate_limit')]));
    const err = await service.complete(ask(org)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(503);
    expect((err as HttpException).getResponse()).toMatchObject({
      code: 'AI_UNAVAILABLE',
      details: { reason: 'rate_limited' },
    });
  });

  it('the wired AiGatewayService answers through the deployment default provider', async () => {
    const org = await h.freshOrg('AiWired');
    const service = h.app.get(AiGatewayService);
    const res = await service.complete(ask(org));
    expect(res).toMatchObject({ provider: 'mock', model: 'mock-chat' });
    const vectors = await service.embed({
      orgId: org.org.id,
      actorId: null,
      purpose: 'index',
      input: ['hello'],
      correlationId: null,
    });
    expect(vectors.vectors[0]).toHaveLength(768);
  });

  it('external providers are blocked unless the flag AND the policy allow them (denial audited)', async () => {
    const org = await h.freshOrg('AiExternal');
    const hosted = new MockAiProvider({ id: 'hosted', kind: 'external' });
    const local = new MockAiProvider();
    await expect(
      gatewayFor([local, hosted]).complete(ask(org, { provider: 'hosted' })),
    ).rejects.toBeInstanceOf(AiPolicyDeniedError);
    // Flag on but policy off: still blocked.
    await expect(
      gatewayFor([local, hosted], flags({ 'ai.external_providers': true })).complete(
        ask(org, { provider: 'hosted' }),
      ),
    ).rejects.toMatchObject({ reason: 'external_providers_disabled' });
    expect(hosted.calls).toBe(0);
    // The API refuses listing an external provider without allowing external providers (none is configured here,
    // so the policy simply stores the name); allowed + flagged = served.
    await setPolicy(org, { externalProvidersAllowed: true, allowedProviders: ['hosted', 'mock'] });
    const ok = await gatewayFor([local, hosted], flags({ 'ai.external_providers': true })).complete(
      ask(org, { provider: 'hosted' }),
    );
    expect(ok.provider).toBe('hosted');
    // Policy on but flag off: blocked again.
    await expect(
      gatewayFor([local, hosted]).complete(ask(org, { provider: 'hosted' })),
    ).rejects.toMatchObject({
      reason: 'external_providers_disabled',
    });
    const denied = await h.api
      .as(org.owner.user, org.org.id)
      .get<{ items: { outcome: string; summary: { reason: string; provider: string } }[] }>(
        'audit-logs',
        {
          query: { operation: 'ai.denied' },
        },
      );
    expect(denied.body.items.map((i) => [i.outcome, i.summary.reason, i.summary.provider])).toEqual(
      [
        ['denied', 'external_providers_disabled', 'hosted'],
        ['denied', 'external_providers_disabled', 'hosted'],
        ['denied', 'external_providers_disabled', 'hosted'],
      ],
    );
  });

  it('the ai feature flag off refuses every request with FEATURE_DISABLED', async () => {
    const org = await h.freshOrg('AiOff');
    const provider = new MockAiProvider();
    await expect(
      gatewayFor([provider], flags({ ai: false })).complete(ask(org)),
    ).rejects.toMatchObject({
      code: 'FEATURE_DISABLED',
      httpStatus: 404,
    });
    expect(provider.calls).toBe(0);
  });

  it('budget: concurrent requests can never overspend the monthly token budget (atomic reservation)', async () => {
    const org = await h.freshOrg('AiBudget');
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    const slow: AiProvider = {
      id: 'mock',
      kind: 'local',
      chatModels: ['mock-chat'],
      embeddingModel: null,
      costPer1kTokensMicros: 0,
      async chat(): Promise<ProviderChatResult> {
        calls += 1;
        await gate;
        return {
          content: 'ok',
          toolCalls: [],
          finishReason: 'stop',
          usage: { promptTokens: 1, completionTokens: 1 },
        };
      },
      async embed() {
        throw new Error('unused');
      },
    };
    const gateway = gatewayFor([slow], flags(), 30_000);
    const one = ask(org, { messages: [{ role: 'user', content: 'abcd' }], maxTokens: 94 }); // reserves 2 + 4 + 94 = 100
    await setPolicy(org, { monthlyTokenBudget: 300 });
    let decidedRefusals = 0;
    const settled = Promise.allSettled(
      Array.from({ length: 10 }, () =>
        gateway.complete({ ...one }).catch((error: unknown) => {
          decidedRefusals += 1;
          throw error;
        }),
      ),
    );
    // Hold every admitted call until all 10 reservations are decided: exactly 3 fit, 7 are refused.
    await expect.poll(() => calls, { timeout: 20_000 }).toBe(3);
    await expect.poll(() => decidedRefusals, { timeout: 20_000 }).toBe(7);
    expect(calls).toBe(3);
    release();
    const results = await settled;
    const ok = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter(
      (r) => r.status === 'rejected' && r.reason instanceof AiBudgetExceededError,
    );
    expect(ok).toHaveLength(3);
    expect(refused).toHaveLength(7);
    const usage = await h.api.as(org.owner.user, org.org.id).get<AiUsageDto>('ai/usage');
    expect(usage.body.items).toHaveLength(3);
    expect(usage.body.tokensUsed).toBe(6);
    // Released allowance is usable again.
    expect((await gateway.complete({ ...one })).usageId).toEqual(expect.any(String));
  });
});

describe('abandoned reservations', () => {
  it('daily cap: a person has 100 AI requests a day next to the assistant chat; colleagues keep theirs', async () => {
    const org = await h.freshOrg('AiDaily');
    const mate = await org.addMember('employee');
    const gate = h.app.get(AiGatewayService);
    const seed = (purpose: string, count: number, createdAt = new Date()) =>
      withSystem(
        (tx) =>
          tx.aiUsage.createMany({
            data: Array.from({ length: count }, () => ({
              organizationId: org.org.id,
              actorUserId: org.owner.user.id,
              purpose,
              permittedAction: 'read_only',
              kind: 'chat',
              provider: 'mock',
              model: 'mock-chat',
              reservedTokens: 1,
              createdAt,
            })),
          }),
        { db: h.systemDb, context: { orgId: org.org.id } },
      );
    // Chat messages have their own cap, and yesterday does not count.
    await seed('assistant.agent', 150);
    await seed('assistant.summary', 150, new Date(Date.now() - 86_400_000));
    await seed('assistant.summary', 99);
    await gate.complete(ask(org)); // the 100th
    const err = await gate.complete(ask(org)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(429);
    expect((err as HttpException).getResponse()).toMatchObject({
      code: 'AI_DAILY_CAP',
      details: { cap: 100 },
    });
    await gate.complete(ask(org, { purpose: 'assistant.agent' }));
    await gate.complete(ask(org, { actorId: mate.user.id }));
  });

  it('a pending row closed as abandoned keeps counting its reservation toward the budget', async () => {
    const org = await h.freshOrg('AiAbandoned');
    await setPolicy(org, { monthlyTokenBudget: 150 });
    // A reservation whose settle never happened (crashed process).
    const row = await h.db.$transaction(async (tx) => {
      await setTenantContext(tx, { orgId: org.org.id });
      return tx.aiUsage.create({
        data: {
          organizationId: org.org.id,
          purpose: 'assistant.summary',
          permittedAction: 'read_only',
          kind: 'chat',
          provider: 'mock',
          model: 'mock-chat',
          reservedTokens: 100,
        },
        select: { id: true },
      });
    });
    const api = h.api.as(org.owner.user, org.org.id);
    expect((await api.get<AiUsageDto>('ai/usage')).body.tokensUsed).toBe(100);
    // What the worker's retention job does to it (same columns, same values).
    await h.db.$transaction(async (tx) => {
      await setTenantContext(tx, { orgId: org.org.id });
      await tx.aiUsage.updateMany({
        where: { id: row.id },
        data: {
          status: 'settled',
          outcome: 'abandoned',
          errorCode: 'abandoned',
          settledAt: new Date(),
        },
      });
    });
    const after = await api.get<AiUsageDto>('ai/usage');
    expect(after.body.items[0]).toMatchObject({ outcome: 'abandoned', promptTokens: 0 });
    expect(after.body.tokensUsed).toBe(100);
    // 100 used + a 100-token reservation exceeds 150: refused.
    await expect(
      gatewayFor([new MockAiProvider()]).complete(
        ask(org, { messages: [{ role: 'user', content: 'abcd' }], maxTokens: 94 }),
      ),
    ).rejects.toBeInstanceOf(AiBudgetExceededError);
  });
});

describe('cross-tenant isolation', () => {
  it('usage, audit rows and the policy of one tenant are invisible to another', async () => {
    const a = await h.freshOrg('AiTenantA');
    const b = await h.freshOrg('AiTenantB');
    await setPolicy(a, { retentionDays: 3 });
    const res = await gatewayFor([new MockAiProvider()]).complete(ask(a));

    const bApi = h.api.as(b.owner.user, b.org.id);
    expect((await bApi.get<AiUsageDto>('ai/usage')).body.items).toEqual([]);
    expect((await bApi.get<AiPolicyDto>('ai/policy')).body).toMatchObject({
      version: null,
      policy: { retentionDays: 30 },
    });
    const bAudit = await bApi.get<{ items: unknown[] }>('audit-logs', {
      query: { operation: 'ai.request' },
    });
    expect(bAudit.body.items).toEqual([]);
    // B's owner acting with A's org header is refused (not a member).
    expect((await h.api.as(b.owner.user, a.org.id).get('ai/usage')).status).toBe(403);

    // RLS: under B's context, A's ledger row does not exist and cannot be touched.
    const seen = await h.db.$transaction(async (tx) => {
      await setTenantContext(tx, { orgId: b.org.id });
      const rows = await tx.aiUsage.findMany({ where: { id: res.usageId } });
      const touched = await tx.aiUsage.updateMany({
        where: { id: res.usageId },
        data: { prompt: null },
      });
      const policies = await tx.aiPolicy.findMany({ where: { organizationId: a.org.id } });
      return { rows: rows.length, touched: touched.count, policies: policies.length };
    });
    expect(seen).toEqual({ rows: 0, touched: 0, policies: 0 });

    // A gateway request naming another tenant's provider policy cannot borrow it: B still has defaults.
    await expect(gatewayFor([new MockAiProvider()]).complete(ask(b))).resolves.toMatchObject({
      provider: 'mock',
    });
  });

  it('a settled ledger row is immutable except for the content purge', async () => {
    const org = await h.freshOrg('AiImmutable');
    const res = await gatewayFor([new MockAiProvider()]).complete(ask(org));
    const attempt = (data: Record<string, unknown>) =>
      h.db.$transaction(async (tx) => {
        await setTenantContext(tx, { orgId: org.org.id });
        return tx.aiUsage.updateMany({ where: { id: res.usageId }, data });
      });
    await expect(attempt({ promptTokens: 0 })).rejects.toThrow();
    await expect(attempt({ outcome: 'error' })).rejects.toThrow();
    await expect(attempt({ prompt: 'rewritten' })).rejects.toThrow();
    const before = await h.db.$transaction(async (tx) => {
      await setTenantContext(tx, { orgId: org.org.id });
      return tx.aiUsage.findFirstOrThrow({ where: { id: res.usageId } });
    });
    expect(before).toMatchObject({ outcome: 'success', promptTokens: res.usage.promptTokens });
    expect(before.prompt).toContain('[EMAIL]');
    await expect(attempt({ prompt: null, output: null })).resolves.toMatchObject({ count: 1 });
  });
});

describe('errors are typed for callers', () => {
  it('AiUnavailableError is what callers catch to degrade gracefully', async () => {
    const org = await h.freshOrg('AiTyped');
    const err = await gatewayFor([new MockAiProvider().script('server_error')])
      .complete(ask(org))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiUnavailableError);
  });
});

describe('per-tenant feature flags (4.6a) are what the gateway reads', () => {
  const setFlags = async (org: TestOrg, flagMap: Record<string, boolean | null>) => {
    const res = await h.api.as(org.owner.user, org.org.id).patch('settings/feature-flags', {
      flags: flagMap,
    });
    expect(res.status, res.text).toBe(200);
  };

  it('AI_FEATURE_FLAGS is bound to the real FeatureFlagsService', () => {
    expect(h.app.get(AI_FEATURE_FLAGS)).toBe(h.app.get(FeatureFlagsService));
  });

  it('404 FEATURE_DISABLED when ai is off for an org, and not for another org; policy and usage stay reachable', async () => {
    const off = await h.freshOrg('AiFlagOff');
    const on = await h.freshOrg('AiFlagOn');
    await setFlags(off, { ai: false });
    const service = h.app.get(AiGatewayService);
    const err = await service.complete(ask(off)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(404);
    expect(JSON.stringify((err as HttpException).getResponse())).toContain('FEATURE_DISABLED');
    await expect(service.complete(ask(on))).resolves.toMatchObject({ redactions: 2 });
    const api = h.api.as(off.owner.user, off.org.id);
    expect((await api.get('ai/policy')).status).toBe(200);
    expect((await api.get('ai/usage')).status).toBe(200);
    await setFlags(off, { ai: true }); // PATCH invalidates the cache at once
    await expect(service.complete(ask(off))).resolves.toBeDefined();
  });

  it('refuses external providers when ai.external_providers is off, allows them when on', async () => {
    const org = await h.freshOrg('AiFlagExt');
    const hosted = new MockAiProvider({ id: 'hosted', kind: 'external' });
    const gateway = gatewayFor([new MockAiProvider(), hosted], h.app.get(FeatureFlagsService));
    await setPolicy(org, { externalProvidersAllowed: true, allowedProviders: ['hosted', 'mock'] });
    await expect(gateway.complete(ask(org, { provider: 'hosted' }))).rejects.toMatchObject({
      reason: 'external_providers_disabled',
    });
    await setFlags(org, { 'ai.external_providers': true });
    await expect(gateway.complete(ask(org, { provider: 'hosted' }))).resolves.toBeDefined();
  });
});
