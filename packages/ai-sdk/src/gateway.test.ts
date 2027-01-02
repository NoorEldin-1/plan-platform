import { describe, expect, it } from 'vitest';
import {
  AiBudgetExceededError,
  AiFeatureDisabledError,
  AiPolicyDeniedError,
  AiUnavailableError,
} from './errors.js';
import { AiGateway, type AiRequestOutcome } from './gateway.js';
import { InMemoryAiGatewayStore } from './memory-store.js';
import { MockAiProvider } from './mock.js';
import {
  EMBEDDING_DIMENSION,
  type AiFeatureFlags,
  type AiProvider,
  type CompleteRequest,
} from './types.js';

const ORG = 'org-a';

function flags(
  over: Partial<Record<'ai' | 'ai.external_providers', boolean>> = {},
): AiFeatureFlags {
  const v = { ai: true, 'ai.external_providers': false, ...over };
  return { isEnabled: async (_org, key) => v[key] };
}

function setup(o: { flags?: AiFeatureFlags; timeoutMs?: number; threshold?: number } = {}) {
  const local = new MockAiProvider({ chatModels: ['mock-chat', 'mock-large'] });
  const hosted = new MockAiProvider({
    id: 'hosted',
    kind: 'external',
    costPer1kTokensMicros: 1000,
  });
  const store = new InMemoryAiGatewayStore();
  const outcomes: AiRequestOutcome[] = [];
  const gateway = new AiGateway({
    providers: [local, hosted],
    store,
    flags: o.flags ?? flags(),
    timeoutMs: o.timeoutMs ?? 200,
    breaker: { failureThreshold: o.threshold ?? 3, cooldownMs: 60_000 },
    onOutcome: (x) => outcomes.push(x),
  });
  return { gateway, store, local, hosted, outcomes };
}

const req = (over: Partial<CompleteRequest> = {}): CompleteRequest => ({
  orgId: ORG,
  actorId: 'user-1',
  purpose: 'assistant.summary',
  messages: [{ role: 'user', content: 'Summarize the sprint' }],
  correlationId: 'corr-1',
  ...over,
});

describe('AiGateway.complete', () => {
  it('answers through the default local provider and settles usage with audit fields', async () => {
    const { gateway, store, outcomes } = setup();
    const res = await gateway.complete(req({ permittedAction: 'propose' }));
    expect(res).toMatchObject({
      provider: 'mock',
      model: 'mock-chat',
      toolCalls: [],
      redactions: 0,
      costMicros: 0,
    });
    expect(res.content).toBe('[mock:mock-chat] Summarize the sprint');
    const row = store.usage[0]!;
    expect(row.status).toBe('settled');
    expect(row.settlement).toMatchObject({
      orgId: ORG,
      actorId: 'user-1',
      purpose: 'assistant.summary',
      permittedAction: 'propose',
      correlationId: 'corr-1',
      provider: 'mock',
      model: 'mock-chat',
      outcome: 'success',
      errorCode: null,
    });
    expect(row.settlement!.usage.promptTokens).toBeGreaterThan(0);
    expect(row.settlement!.prompt).toContain('Summarize the sprint');
    expect(outcomes).toEqual(['success']);
  });

  it('redacts every message BEFORE it reaches the provider', async () => {
    const { gateway, store, local } = setup();
    const res = await gateway.complete(
      req({
        messages: [
          { role: 'user', content: 'Mail sara@example.com, key sk-live-abcdefghijklmnopqrstu' },
        ],
      }),
    );
    expect(res.redactions).toBe(2);
    expect(local.received.join(' ')).not.toMatch(/sara@example\.com|sk-live/);
    expect(local.received.join(' ')).toContain('[EMAIL]');
    expect(store.usage[0]!.settlement!.prompt).not.toContain('sara@example.com');
  });

  it('honours tenant redaction patterns', async () => {
    const { gateway, store, local } = setup();
    store.setPolicy(ORG, {
      redaction: {
        emails: false,
        phones: false,
        tokens: false,
        customPatterns: [{ name: 'code', pattern: 'CL-\\d+' }],
      },
    });
    await gateway.complete(req({ messages: [{ role: 'user', content: 'client CL-77 a@b.com' }] }));
    expect(local.received[0]).toBe('client [CODE] a@b.com');
  });

  it('does not store prompt or output when the tenant retains nothing', async () => {
    const { gateway, store } = setup();
    store.setPolicy(ORG, { retentionDays: 0 });
    await gateway.complete(req());
    expect(store.usage[0]!.settlement).toMatchObject({
      prompt: null,
      output: null,
      outcome: 'success',
    });
  });

  it('returns validated tool calls', async () => {
    const { gateway, local } = setup();
    local.script('tool_call');
    const res = await gateway.complete(
      req({ tools: [{ name: 'create_task', parameters: { type: 'object' } }] }),
    );
    expect(res.toolCalls).toEqual([
      { id: expect.any(String), name: 'create_task', arguments: { input: 'Summarize the sprint' } },
    ]);
  });

  describe('provider and model selection', () => {
    it('uses the explicit model, then the tenant default model, then the provider default', async () => {
      const { gateway, store } = setup();
      expect((await gateway.complete(req({ model: 'mock-large' }))).model).toBe('mock-large');
      store.setPolicy(ORG, { defaultModel: 'mock-large' });
      expect((await gateway.complete(req())).model).toBe('mock-large');
    });

    it('refuses a model the provider does not offer and a model outside the allow-list (audited)', async () => {
      const { gateway, store } = setup();
      await expect(gateway.complete(req({ model: 'gpt-x' }))).rejects.toMatchObject({
        code: 'AI_POLICY_DENIED',
        reason: 'model_not_available',
      });
      store.setPolicy(ORG, { allowedModels: ['mock-chat'] });
      await expect(gateway.complete(req({ model: 'mock-large' }))).rejects.toMatchObject({
        reason: 'model_not_allowed',
        httpStatus: 403,
      });
      expect(store.denied.map((d) => d.reason)).toEqual([
        'model_not_available',
        'model_not_allowed',
      ]);
      expect(store.denied[1]).toMatchObject({
        orgId: ORG,
        actorId: 'user-1',
        correlationId: 'corr-1',
        model: 'mock-large',
      });
      expect(store.usage).toHaveLength(0);
    });

    it('refuses a local provider outside a non-empty allow-list', async () => {
      const { gateway, store } = setup();
      store.setPolicy(ORG, { allowedProviders: ['ollama'] });
      await expect(gateway.complete(req())).rejects.toMatchObject({
        reason: 'provider_not_allowed',
      });
    });

    it('blocks external providers unless the flag, the policy switch AND the allow-list all permit it', async () => {
      const off = setup();
      off.store.setPolicy(ORG, { externalProvidersAllowed: true, allowedProviders: ['hosted'] });
      await expect(off.gateway.complete(req({ provider: 'hosted' }))).rejects.toMatchObject({
        reason: 'external_providers_disabled',
      });
      expect(off.hosted.calls).toBe(0);

      const on = setup({ flags: flags({ 'ai.external_providers': true }) });
      await expect(on.gateway.complete(req({ provider: 'hosted' }))).rejects.toMatchObject({
        reason: 'external_providers_disabled',
      });
      on.store.setPolicy(ORG, { externalProvidersAllowed: true });
      await expect(on.gateway.complete(req({ provider: 'hosted' }))).rejects.toMatchObject({
        reason: 'provider_not_allowed',
      });
      on.store.setPolicy(ORG, { allowedProviders: ['hosted'] });
      const res = await on.gateway.complete(req({ provider: 'hosted' }));
      expect(res.provider).toBe('hosted');
      expect(res.costMicros).toBeGreaterThan(0);
      expect(on.hosted.calls).toBe(1);
    });

    it('an unknown provider is unavailable, not a crash', async () => {
      const { gateway } = setup();
      await expect(gateway.complete(req({ provider: 'nope' }))).rejects.toMatchObject({
        code: 'AI_UNAVAILABLE',
        reason: 'provider_not_configured',
      });
    });

    it('a deployment without providers is unavailable', async () => {
      const gateway = new AiGateway({
        providers: [],
        store: new InMemoryAiGatewayStore(),
        flags: flags(),
        timeoutMs: 100,
        breaker: { failureThreshold: 1, cooldownMs: 1 },
      });
      await expect(gateway.complete(req())).rejects.toBeInstanceOf(AiUnavailableError);
    });
  });

  it('refuses everything when the ai feature is off (404 FEATURE_DISABLED)', async () => {
    const { gateway, local, outcomes } = setup({ flags: flags({ ai: false }) });
    const err = await gateway.complete(req()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiFeatureDisabledError);
    expect(err).toMatchObject({ code: 'FEATURE_DISABLED', httpStatus: 404 });
    expect(local.calls).toBe(0);
    expect(outcomes).toEqual(['feature_disabled']);
  });

  describe('budget', () => {
    it('refuses with AiBudgetExceededError (429) once the monthly token budget is used, and audits it', async () => {
      const { gateway, store, local } = setup();
      // A call reserves 10 (prompt estimate) + 30 (allowance) = 40 and actually uses 5 + 10 = 15 tokens.
      store.setPolicy(ORG, { monthlyTokenBudget: 50 });
      await gateway.complete(req({ maxTokens: 30 }));
      const err = await gateway.complete(req({ maxTokens: 30 })).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AiBudgetExceededError);
      expect(err).toMatchObject({ code: 'AI_BUDGET_EXCEEDED', httpStatus: 429, budget: 'tokens' });
      expect(local.calls).toBe(1);
      expect(store.denied).toEqual([
        expect.objectContaining({ code: 'AI_BUDGET_EXCEEDED', reason: 'tokens', provider: 'mock' }),
      ]);
    });

    it('settles the reservation down to the actual usage (unused allowance is released)', async () => {
      const { gateway, store } = setup();
      store.setPolicy(ORG, { monthlyTokenBudget: 1100 });
      // each call reserves ~1010 tokens but uses ~15, so several calls fit
      for (let i = 0; i < 3; i++) await gateway.complete(req({ maxTokens: 1000 }));
      expect(store.usage.every((u) => u.status === 'settled')).toBe(true);
    });

    it('the default policy has a finite budget, in tokens where the provider has no price', async () => {
      const { gateway, store } = setup();
      await gateway.complete(req({ maxTokens: 30 }));
      expect(store.usage[0]!.reservation).toMatchObject({
        monthlyCostBudgetMicros: 20_000_000,
        monthlyTokenBudget: 50_000_000,
      });
      // An administrator who empties both fields chose "no limit".
      store.setPolicy(ORG, { monthlyCostBudgetMicros: null, monthlyTokenBudget: null });
      await gateway.complete(req({ maxTokens: 30 }));
      expect(store.usage[1]!.reservation).toMatchObject({
        monthlyCostBudgetMicros: null,
        monthlyTokenBudget: null,
      });
    });

    it('enforces the cost budget for priced providers', async () => {
      const { gateway, store } = setup({ flags: flags({ 'ai.external_providers': true }) });
      store.setPolicy(ORG, {
        externalProvidersAllowed: true,
        allowedProviders: ['hosted'],
        monthlyCostBudgetMicros: 10,
      });
      await expect(
        gateway.complete(req({ provider: 'hosted', maxTokens: 100 })),
      ).rejects.toMatchObject({
        budget: 'cost',
      });
    });
  });

  describe('graceful unavailability', () => {
    it.each([
      ['server_error', 'server_error'],
      ['rate_limit', 'rate_limited'],
      ['malformed_tool_call', 'malformed_response'],
    ] as const)(
      'maps a %s answer to AiUnavailableError(%s) and settles the usage as unavailable',
      async (o, reason) => {
        const { gateway, store, local, outcomes } = setup();
        local.script(o);
        const err = await gateway
          .complete(req({ tools: [{ name: 't', parameters: { type: 'object' } }] }))
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(AiUnavailableError);
        expect(err).toMatchObject({ code: 'AI_UNAVAILABLE', httpStatus: 503, reason });
        expect(store.usage[0]!.settlement).toMatchObject({
          outcome: 'unavailable',
          errorCode: reason,
          usage: { promptTokens: 0, completionTokens: 0 },
          prompt: null,
        });
        expect(outcomes).toEqual(['unavailable']);
      },
    );

    it('carries retry-after on a rate limit', async () => {
      const { gateway, local } = setup();
      local.script('rate_limit');
      await expect(gateway.complete(req())).rejects.toMatchObject({ retryAfterSeconds: 2 });
    });

    it('times out a stalled provider', async () => {
      const { gateway, local } = setup({ timeoutMs: 50 });
      local.script('timeout');
      const started = Date.now();
      await expect(gateway.complete(req())).rejects.toMatchObject({ reason: 'timeout' });
      expect(Date.now() - started).toBeLessThan(2000);
    });

    it('opens the circuit after repeated failures and stops calling the provider', async () => {
      const { gateway, local, store } = setup({ threshold: 2 });
      local.script('server_error', 'server_error');
      await expect(gateway.complete(req())).rejects.toMatchObject({ reason: 'server_error' });
      await expect(gateway.complete(req())).rejects.toMatchObject({ reason: 'server_error' });
      expect(gateway.circuitState('mock')).toBe('open');
      await expect(gateway.complete(req())).rejects.toMatchObject({ reason: 'circuit_open' });
      expect(local.calls).toBe(2);
      expect(store.usage[2]!.settlement).toMatchObject({
        outcome: 'unavailable',
        errorCode: 'circuit_open',
      });
    });
  });

  it('validates its input', async () => {
    const { gateway } = setup();
    await expect(gateway.complete(req({ messages: [] }))).rejects.toBeInstanceOf(RangeError);
    await expect(
      gateway.complete(req({ messages: [{ role: 'user', content: 'x'.repeat(200_001) }] })),
    ).rejects.toBeInstanceOf(RangeError);
  });
});

describe('AiGateway.embed', () => {
  it('returns deterministic 768-d vectors and records usage', async () => {
    const { gateway, store } = setup();
    const a = await gateway.embed({
      orgId: ORG,
      actorId: null,
      purpose: 'index',
      input: ['hello', 'world'],
      correlationId: null,
    });
    const b = await gateway.embed({
      orgId: ORG,
      actorId: null,
      purpose: 'index',
      input: ['hello'],
      correlationId: null,
    });
    expect(a.vectors).toHaveLength(2);
    expect(a.vectors[0]).toHaveLength(EMBEDDING_DIMENSION);
    expect(b.vectors[0]).toEqual(a.vectors[0]);
    expect(a.vectors[1]).not.toEqual(a.vectors[0]);
    expect(a.model).toBe('mock-embed');
    expect(store.usage[0]!.reservation.kind).toBe('embedding');
    expect(store.usage[0]!.settlement).toMatchObject({
      outcome: 'success',
      prompt: null,
      output: null,
    });
  });

  it('redacts the input before embedding', async () => {
    const { gateway, local } = setup();
    await gateway.embed({
      orgId: ORG,
      actorId: null,
      purpose: 'index',
      input: ['ping a@b.com'],
      correlationId: null,
    });
    expect(local.received).toEqual(['ping [EMAIL]']);
  });

  it('validates the input size', async () => {
    const { gateway } = setup();
    await expect(
      gateway.embed({
        orgId: ORG,
        actorId: null,
        purpose: 'index',
        input: [],
        correlationId: null,
      }),
    ).rejects.toBeInstanceOf(RangeError);
  });
});

describe('construction', () => {
  it('rejects duplicate providers, an unknown default and a bad timeout', () => {
    const store = new InMemoryAiGatewayStore();
    const p = new MockAiProvider();
    const base = {
      store,
      flags: flags(),
      timeoutMs: 10,
      breaker: { failureThreshold: 1, cooldownMs: 1 },
    };
    expect(() => new AiGateway({ ...base, providers: [p, p] })).toThrow('duplicate');
    expect(() => new AiGateway({ ...base, providers: [p], defaultProvider: 'x' })).toThrow(
      'not configured',
    );
    expect(() => new AiGateway({ ...base, providers: [p], timeoutMs: 0 })).toThrow('timeoutMs');
  });

  it('describes its providers', () => {
    const { gateway } = setup();
    expect(gateway.describeProviders()).toEqual([
      {
        id: 'mock',
        kind: 'local',
        chatModels: ['mock-chat', 'mock-large'],
        embeddingModel: 'mock-embed',
        default: true,
      },
      {
        id: 'hosted',
        kind: 'external',
        chatModels: ['mock-chat'],
        embeddingModel: 'mock-embed',
        default: false,
      },
    ]);
  });
});

describe('errors', () => {
  it('carry stable codes and statuses', () => {
    expect(new AiPolicyDeniedError('model_not_allowed')).toMatchObject({
      code: 'AI_POLICY_DENIED',
      httpStatus: 403,
    });
    expect(new AiBudgetExceededError('cost').details).toEqual({ budget: 'cost' });
    expect(new AiUnavailableError('timeout').message).not.toMatch(/timeout/);
  });
});

describe('review fixes', () => {
  const noUsage = (): AiProvider => ({
    id: 'mock',
    kind: 'local',
    chatModels: ['mock-chat'],
    embeddingModel: null,
    costPer1kTokensMicros: 0,
    chat: async () => ({
      content: 'ok',
      toolCalls: [],
      finishReason: 'stop',
      usage: { promptTokens: 0, completionTokens: 0 },
    }),
    embed: async () => {
      throw new Error('unused');
    },
  });
  const base = (
    providers: AiProvider[],
    store: InMemoryAiGatewayStore,
    onSettleError?: (e: unknown, id: string) => void,
  ) =>
    new AiGateway({
      providers,
      store,
      flags: flags(),
      timeoutMs: 200,
      breaker: { failureThreshold: 3, cooldownMs: 60_000 },
      ...(onSettleError ? { onSettleError } : {}),
    });

  it('a provider that omits usage is charged the reserved estimate, never 0', async () => {
    const store = new InMemoryAiGatewayStore();
    const res = await base([noUsage()], store).complete(req({ maxTokens: 50 }));
    const row = store.usage[0]!;
    expect(res.usage.promptTokens).toBe(row.reservedTokens);
    expect(row.settlement!.usage).toEqual({
      promptTokens: row.reservedTokens,
      completionTokens: 0,
    });
  });

  it('a chat answer without completion tokens bills the rest of the reservation for that part', async () => {
    const store = new InMemoryAiGatewayStore();
    const promptOnly: AiProvider = {
      ...noUsage(),
      chat: async () => ({
        content: 'ok',
        toolCalls: [],
        finishReason: 'stop',
        usage: { promptTokens: 3, completionTokens: 0 },
      }),
    };
    const res = await base([promptOnly], store).complete(req({ maxTokens: 50 }));
    const row = store.usage[0]!;
    expect(row.reservedTokens).toBeGreaterThan(50);
    expect(res.usage).toEqual({ promptTokens: 3, completionTokens: row.reservedTokens - 3 });
    expect(row.settlement!.usage).toEqual(res.usage);
  });

  class FailingSettleStore extends InMemoryAiGatewayStore {
    override async settle(): Promise<void> {
      throw new Error('db down');
    }
  }

  it('success path: a settle failure still returns the answer and is reported for reconciliation', async () => {
    const store = new FailingSettleStore();
    const errors: string[] = [];
    const res = await base([new MockAiProvider()], store, (_e, id) => errors.push(id)).complete(
      req(),
    );
    expect(res.content).toContain('[mock:mock-chat]');
    expect(errors).toEqual([res.usageId]);
    expect(store.usage[0]!.status).toBe('pending');
  });

  it('failure path: a settle failure still surfaces AiUnavailableError (503), reported', async () => {
    const store = new FailingSettleStore();
    const errors: unknown[] = [];
    const err = await base([new MockAiProvider().script('server_error')], store, (e) =>
      errors.push(e),
    )
      .complete(req())
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiUnavailableError);
    expect(errors).toHaveLength(1);
  });

  it('redacts tool descriptions and the stored output', async () => {
    const store = new InMemoryAiGatewayStore();
    const local = new MockAiProvider();
    const gw = base([local], store);
    await gw.complete(req({ messages: [{ role: 'user', content: 'echo a@b.com' }] }));
    expect(store.usage[0]!.settlement!.output).not.toContain('a@b.com');
    const seen: string[] = [];
    const spy: AiProvider = {
      ...noUsage(),
      chat: async (r) => {
        seen.push(r.tools?.[0]?.description ?? '');
        return {
          content: 'x',
          toolCalls: [],
          finishReason: 'stop',
          usage: { promptTokens: 1, completionTokens: 1 },
        };
      },
    };
    await base([spy], new InMemoryAiGatewayStore()).complete(
      req({
        tools: [{ name: 't', description: 'mail ops@corp.com', parameters: { type: 'object' } }],
      }),
    );
    expect(seen).toEqual(['mail [EMAIL]']);
  });
});
