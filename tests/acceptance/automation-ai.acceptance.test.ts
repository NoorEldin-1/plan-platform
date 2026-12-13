/* eslint-disable @typescript-eslint/no-explicit-any */
import { AiGateway, MockAiProvider, type AiFeatureFlags, type CompleteRequest } from '@plan/ai-sdk';
import type { TwoOrgsFixture } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AI_FEATURE_FLAGS,
  AiGatewayService,
  PrismaAiGatewayStore,
} from '../../apps/api/src/modules/ai-gateway/index.js';
import { bootWorld, expectError, expectOk, type World } from './support/harness.js';
import { seeded, v1, type Person, type RoleKey } from './support/work.js';

/**
 * Scenario "Automation and AI" (AI half): policy gating and audit visibility of every AI request, through the
 * gateway the API itself is wired with (deployment default provider = the local mock double). The automation half
 * (event replay, loop prevention) lives in automation.acceptance.test.ts. Every title carries its criterion (AI-n).
 */
let w: World;
let t: TwoOrgsFixture;
let service: AiGatewayService;
let flags: AiFeatureFlags;
beforeAll(async () => {
  w = await bootWorld();
  t = await w.freshTenants();
  service = w.api.app.get(AiGatewayService);
  flags = w.api.app.get(AI_FEATURE_FLAGS);
});
afterAll(async () => {
  await w?.close();
});

type Org = TwoOrgsFixture['orgA'];
const person = (org: Org, role: RoleKey): Person => seeded(w, org, role);

let seq = 0;
const ask = (org: Org, over: Partial<CompleteRequest> = {}): CompleteRequest => ({
  orgId: org.id,
  actorId: org.users.owner.id,
  purpose: 'assistant.summary',
  permittedAction: 'propose',
  messages: [{ role: 'user', content: 'Summarize: write to sara@example.com or +20 10 1234 5678' }],
  correlationId: `acc-ai-${Date.now().toString(36)}-${++seq}`,
  ...over,
});

const httpError = async (p: Promise<unknown>): Promise<{ status: number; body: any }> => {
  const err = await p.then(
    () => {
      throw new Error('expected the AI request to be refused');
    },
    (e: unknown) => e,
  );
  // The Nest HttpException the API maps gateway errors to (status + contract body).
  const http = err as { getStatus(): number; getResponse(): unknown };
  expect(typeof http.getStatus).toBe('function');
  return { status: http.getStatus(), body: http.getResponse() };
};

async function putPolicy(org: Org, over: Record<string, unknown>): Promise<any> {
  const api = person(org, 'owner').client;
  const current = expectOk(await api.get(v1('ai/policy')));
  return expectOk(
    await api.put(v1('ai/policy'), {
      expectedVersion: current.version,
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
    }),
  );
}

async function setFlags(org: Org, f: Record<string, boolean>): Promise<void> {
  expectOk(await person(org, 'owner').client.patch(v1('settings/feature-flags'), { flags: f }));
}

const auditOf = async (org: Org, operation: string): Promise<any[]> =>
  expectOk(await person(org, 'owner').client.get(v1('audit-logs'), { query: { operation } })).items;

describe('Automation and AI: policy gating', () => {
  it('AI-1 the ai feature switched off refuses every request (404 FEATURE_DISABLED) for that tenant only', async () => {
    await setFlags(t.orgA, { ai: false });
    const off = await httpError(service.complete(ask(t.orgA)));
    expect(off.status).toBe(404);
    expect(off.body).toMatchObject({ code: 'FEATURE_DISABLED' });
    // Another tenant is not affected by A's switch.
    expect((await service.complete(ask(t.orgB))).provider).toBe('mock');
    await setFlags(t.orgA, { ai: true });
    expect((await service.complete(ask(t.orgA))).provider).toBe('mock');
  });

  it('AI-2 an external provider is used only when the flag AND the tenant policy allow it; every denial is audited', async () => {
    const hosted = new MockAiProvider({ id: 'hosted', kind: 'external' });
    const gateway = new AiGateway({
      providers: [new MockAiProvider(), hosted],
      store: new PrismaAiGatewayStore(w.appDb),
      flags,
      timeoutMs: 2_000,
      breaker: { failureThreshold: 3, cooldownMs: 60_000 },
    });
    const viaHosted = ask(t.orgA, { provider: 'hosted' });
    // Defaults: flag off, policy off.
    await expect(gateway.complete(viaHosted)).rejects.toMatchObject({
      code: 'AI_POLICY_DENIED',
      reason: 'external_providers_disabled',
    });
    // Policy on, flag still off.
    await putPolicy(t.orgA, {
      externalProvidersAllowed: true,
      allowedProviders: ['hosted', 'mock'],
    });
    await expect(gateway.complete(viaHosted)).rejects.toMatchObject({
      reason: 'external_providers_disabled',
    });
    expect(hosted.calls).toBe(0);
    // Both on: served, and the prompt left the platform redacted.
    await setFlags(t.orgA, { 'ai.external_providers': true });
    const ok = await gateway.complete(viaHosted);
    expect(ok.provider).toBe('hosted');
    expect(hosted.received.join('\n')).not.toMatch(/sara@example\.com|1234 5678/);
    // Org B never opted in: still denied for B with the same gateway.
    await expect(gateway.complete(ask(t.orgB, { provider: 'hosted' }))).rejects.toMatchObject({
      code: 'AI_POLICY_DENIED',
    });
    await setFlags(t.orgA, { 'ai.external_providers': false });

    const denied = (await auditOf(t.orgA, 'ai.denied')).filter(
      (r) => r.summary?.provider === 'hosted',
    );
    expect(denied.map((r) => [r.outcome, r.summary.reason, r.summary.provider])).toEqual([
      ['denied', 'external_providers_disabled', 'hosted'],
      ['denied', 'external_providers_disabled', 'hosted'],
    ]);
  });

  it('AI-3 the monthly token budget is enforced: over budget is 429 AI_BUDGET_EXCEEDED and nothing is sent', async () => {
    await putPolicy(t.orgB, { monthlyTokenBudget: 1 });
    const refused = await httpError(service.complete(ask(t.orgB)));
    expect(refused.status).toBe(429);
    expect(refused.body).toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
    await putPolicy(t.orgB, { monthlyTokenBudget: null });
    expect((await service.complete(ask(t.orgB))).provider).toBe('mock');
  });

  it('AI-4 only the policy holder manages the AI policy and reads usage; other roles get 403', async () => {
    for (const role of ['employee', 'project_manager', 'client'] as const) {
      const api = person(t.orgA, role).client;
      expectError(await api.get(v1('ai/policy')), 403);
      expectError(await api.get(v1('ai/usage')), 403);
    }
    expectOk(await person(t.orgA, 'owner').client.get(v1('ai/usage')));
  });
});

describe('Automation and AI: audit visibility', () => {
  it('AI-5 every request is audited with metadata only (no prompt text), linked to its usage row, per tenant', async () => {
    const req = ask(t.orgB, { purpose: 'assistant.audit-check' });
    const res = await service.complete(req);
    expect(res.redactions).toBe(2);

    const usage = expectOk(await person(t.orgB, 'owner').client.get(v1('ai/usage')));
    const item = usage.items.find((i: any) => i.id === res.usageId);
    expect(item).toMatchObject({
      actorUserId: t.orgB.users.owner.id,
      purpose: 'assistant.audit-check',
      permittedAction: 'propose',
      provider: 'mock',
      outcome: 'success',
      redactions: 2,
      correlationId: req.correlationId,
    });
    expect(JSON.stringify(usage)).not.toContain('sara@example.com');

    const audit = (await auditOf(t.orgB, 'ai.request')).filter(
      (r) => r.correlationId === req.correlationId,
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      outcome: 'success',
      actorUserId: t.orgB.users.owner.id,
      summary: { provider: 'mock', purpose: 'assistant.audit-check', permittedAction: 'propose' },
    });
    expect(JSON.stringify(audit[0])).not.toMatch(/Summarize|sara|1234 5678/);

    // Tenant A sees none of B's AI activity.
    expect(
      (await auditOf(t.orgA, 'ai.request')).some((r) => r.correlationId === req.correlationId),
    ).toBe(false);
    const aUsage = expectOk(await person(t.orgA, 'owner').client.get(v1('ai/usage')));
    expect(aUsage.items.some((i: any) => i.id === res.usageId)).toBe(false);
  });

  it('AI-6 retention 0 keeps no prompt or output, while the audit trail stays complete', async () => {
    await putPolicy(t.orgA, { retentionDays: 0 });
    const req = ask(t.orgA);
    const res = await service.complete(req);
    const row = await w.inOrg(t.orgA.id, (tx) =>
      tx.aiUsage.findFirstOrThrow({ where: { id: res.usageId } }),
    );
    expect(row).toMatchObject({ prompt: null, output: null, outcome: 'success' });
    const audit = (await auditOf(t.orgA, 'ai.request')).filter(
      (r) => r.correlationId === req.correlationId,
    );
    expect(audit).toHaveLength(1);
    await putPolicy(t.orgA, { retentionDays: 30 });
  });
});
