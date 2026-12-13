import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AiProviderError } from '../src/errors.js';
import { AiGateway } from '../src/gateway.js';
import { InMemoryAiGatewayStore } from '../src/memory-store.js';
import { MockAiProvider } from '../src/mock.js';
import { OpenAiCompatibleProvider } from '../src/openai-compatible.js';
import { EMBEDDING_DIMENSION } from '../src/types.js';
import { MOCK_CHAT_MODEL, MOCK_EMBEDDING_MODEL, startMockLlm, type MockLlm } from './mock-llm.js';

// Contract tests: the OpenAI-compatible client (the code path real providers use) against the mock LLM server,
// for every scripted outcome. The in-process mock must give the same answers.

let mock: MockLlm;
let provider: OpenAiCompatibleProvider;

beforeAll(async () => {
  mock = await startMockLlm({ stallMs: 5_000 });
  provider = new OpenAiCompatibleProvider({
    id: 'mock-http',
    kind: 'local',
    baseUrl: `${mock.url}/v1`,
    apiKey: 'test-key',
    chatModels: [MOCK_CHAT_MODEL],
    embeddingModel: MOCK_EMBEDDING_MODEL,
  });
});
afterAll(async () => {
  await mock?.close();
});
beforeEach(() => mock.reset());

const signal = (ms = 2_000): AbortSignal => AbortSignal.timeout(ms);
const chat = (tools = false, ms?: number) =>
  provider.chat({
    model: MOCK_CHAT_MODEL,
    messages: [
      { role: 'system', content: 'You are terse.' },
      { role: 'user', content: 'Summarize the sprint' },
    ],
    ...(tools ? { tools: [{ name: 'create_task', parameters: { type: 'object' } }] } : {}),
    maxTokens: 64,
    signal: signal(ms),
  });

describe('OpenAI-compatible client vs mock LLM server', () => {
  it('ok: a deterministic answer with usage', async () => {
    const a = await chat();
    const b = await chat();
    expect(a).toEqual(b);
    expect(a).toMatchObject({
      content: '[mock:mock-chat] Summarize the sprint',
      toolCalls: [],
      finishReason: 'stop',
    });
    expect(a.usage.promptTokens).toBeGreaterThan(0);
    expect(a.usage.completionTokens).toBeGreaterThan(0);
    expect(mock.state()).toMatchObject({ chatRequests: 2 });
  });

  it('tool_call: a parsed tool call', async () => {
    mock.script(['tool_call']);
    const r = await chat(true);
    expect(r.content).toBeNull();
    expect(r.toolCalls).toEqual([
      { id: expect.any(String), name: 'create_task', arguments: { input: 'Summarize the sprint' } },
    ]);
  });

  it.each([
    ['malformed_tool_call', 'malformed_response'],
    ['server_error', 'server_error'],
    ['rate_limit', 'rate_limited'],
  ] as const)('%s is classified as %s', async (outcome, failure) => {
    mock.script([outcome]);
    const err = await chat(true).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiProviderError);
    expect(err).toMatchObject({ failure });
    expect(String((err as Error).message)).not.toContain('test-key');
  });

  it('rate_limit carries retry-after', async () => {
    mock.script(['rate_limit']);
    await expect(chat()).rejects.toMatchObject({ retryAfterSeconds: 2 });
  });

  it('timeout: the client gives up at its deadline', async () => {
    mock.script(['timeout']);
    const started = Date.now();
    await expect(chat(false, 200)).rejects.toMatchObject({ failure: 'timeout' });
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('embeddings: 768-d deterministic vectors in input order', async () => {
    const r = await provider.embed({
      model: MOCK_EMBEDDING_MODEL,
      input: ['alpha', 'beta'],
      signal: signal(),
    });
    expect(r.vectors).toHaveLength(2);
    expect(r.vectors[0]).toHaveLength(EMBEDDING_DIMENSION);
    const norm = Math.sqrt(r.vectors[0]!.reduce((s, v) => s + v * v, 0));
    expect(norm).toBeCloseTo(1, 3);
    const again = await provider.embed({
      model: MOCK_EMBEDDING_MODEL,
      input: ['beta'],
      signal: signal(),
    });
    expect(again.vectors[0]).toEqual(r.vectors[1]);
  });

  it('embedding failures are classified too', async () => {
    mock.script(['server_error']);
    await expect(
      provider.embed({ model: MOCK_EMBEDDING_MODEL, input: ['x'], signal: signal() }),
    ).rejects.toMatchObject({ failure: 'server_error' });
  });

  it('a bad request is "rejected" (4xx), an unreachable server a network error', async () => {
    const bad = await fetch(`${mock.url}/v1/chat/completions`, { method: 'POST', body: '{}' });
    expect(bad.status).toBe(400);
    const dead = new OpenAiCompatibleProvider({
      id: 'dead',
      kind: 'local',
      baseUrl: 'http://127.0.0.1:1/v1',
      chatModels: ['m'],
    });
    await expect(
      dead.chat({
        model: 'm',
        messages: [{ role: 'user', content: 'x' }],
        maxTokens: 1,
        signal: signal(),
      }),
    ).rejects.toMatchObject({ failure: 'network_error' });
  });

  it('the in-process mock gives exactly the same answers', async () => {
    const inproc = new MockAiProvider();
    const messages = [
      { role: 'system' as const, content: 'You are terse.' },
      { role: 'user' as const, content: 'Summarize the sprint' },
    ];
    const a = await inproc.chat({
      model: MOCK_CHAT_MODEL,
      messages,
      maxTokens: 64,
      signal: signal(),
    });
    const b = await chat();
    expect(a).toEqual(b);
    const e1 = await inproc.embed({
      model: MOCK_EMBEDDING_MODEL,
      input: ['alpha'],
      signal: signal(),
    });
    const e2 = await provider.embed({
      model: MOCK_EMBEDDING_MODEL,
      input: ['alpha'],
      signal: signal(),
    });
    expect(e1.vectors).toEqual(e2.vectors);
  });

  it('the gateway over HTTP redacts before the request leaves the process', async () => {
    const gateway = new AiGateway({
      providers: [provider],
      store: new InMemoryAiGatewayStore(),
      flags: { isEnabled: async () => true },
      timeoutMs: 2_000,
      breaker: { failureThreshold: 3, cooldownMs: 1_000 },
    });
    await gateway.complete({
      orgId: 'o',
      actorId: null,
      purpose: 'test',
      messages: [{ role: 'user', content: 'reach me at sara@example.com or +20 10 1234 5678' }],
      correlationId: null,
    });
    const sent = mock.state().receivedTexts.join('\n');
    expect(sent).toBe('reach me at [EMAIL] or [PHONE]');
  });

  it('control endpoints: script, state, reset, models', async () => {
    const s = await fetch(`${mock.url}/__control/script`, {
      method: 'POST',
      body: JSON.stringify({ outcomes: ['server_error', 'ok'] }),
    });
    expect(await s.json()).toEqual({ pendingOutcomes: 2 });
    const models = (await (await fetch(`${mock.url}/v1/models`)).json()) as {
      data: { id: string }[];
    };
    expect(models.data.map((m) => m.id)).toEqual([MOCK_CHAT_MODEL, MOCK_EMBEDDING_MODEL]);
    await fetch(`${mock.url}/__control/reset`, { method: 'POST' });
    expect(mock.state()).toEqual({
      chatRequests: 0,
      embeddingRequests: 0,
      receivedTexts: [],
      pendingOutcomes: 0,
    });
    const bad = await fetch(`${mock.url}/__control/script`, {
      method: 'POST',
      body: JSON.stringify({ outcomes: ['explode'] }),
    });
    expect(bad.status).toBe(400);
  });
});
