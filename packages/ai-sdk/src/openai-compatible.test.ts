import { describe, expect, it } from 'vitest';
import { OpenAiCompatibleProvider } from './openai-compatible.js';

function providerAnswering(status: number, body: unknown, headers: Record<string, string> = {}) {
  const seen: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers,
    });
  }) as unknown as typeof fetch;
  const p = new OpenAiCompatibleProvider({
    id: 'p',
    kind: 'external',
    baseUrl: 'https://llm.example.com/v1/',
    apiKey: 'secret-key',
    chatModels: ['m'],
    embeddingModel: 'e',
    fetch: fetchImpl,
  });
  return { p, seen };
}

const chatReq = (tools = true) => ({
  model: 'm',
  messages: [{ role: 'user' as const, content: 'hi' }],
  ...(tools ? { tools: [{ name: 'known', parameters: { type: 'object' } }] } : {}),
  maxTokens: 10,
  signal: AbortSignal.timeout(1000),
});

describe('OpenAiCompatibleProvider', () => {
  it('sends an OpenAI-compatible request with the bearer key and no redirects', async () => {
    const { p, seen } = providerAnswering(200, {
      choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
      usage: { prompt_tokens: 3, completion_tokens: 1 },
    });
    expect(await p.chat(chatReq())).toEqual({
      content: 'ok',
      toolCalls: [],
      finishReason: 'stop',
      usage: { promptTokens: 3, completionTokens: 1 },
    });
    expect(seen[0]!.url).toBe('https://llm.example.com/v1/chat/completions');
    expect((seen[0]!.init.headers as Record<string, string>).authorization).toBe(
      'Bearer secret-key',
    );
    expect(seen[0]!.init.redirect).toBe('error');
    expect(JSON.parse(String(seen[0]!.init.body))).toMatchObject({
      model: 'm',
      max_tokens: 10,
      tools: [{ type: 'function', function: { name: 'known' } }],
    });
  });

  it('replays assistant tool calls and tool answers in the history, with the temperature', async () => {
    const { p, seen } = providerAnswering(200, {
      choices: [{ finish_reason: 'stop', message: { content: 'done' } }],
      usage: { prompt_tokens: 3, completion_tokens: 1 },
    });
    await p.chat({
      ...chatReq(),
      temperature: 0,
      messages: [
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'c1', name: 'known', arguments: { a: 1 } }],
        },
        { role: 'tool', content: '{"ok":true}', toolCallId: 'c1' },
      ],
    });
    const body = JSON.parse(String(seen[0]!.init.body)) as Record<string, unknown>;
    expect(body.temperature).toBe(0);
    expect(body.messages).toEqual([
      { role: 'user', content: 'hi' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'known', arguments: '{"a":1}' } },
        ],
      },
      { role: 'tool', content: '{"ok":true}', tool_call_id: 'c1' },
    ]);
  });

  it.each([
    ['not JSON', 'nope'],
    ['no choices', {}],
    ['empty answer', { choices: [{ message: { content: null } }] }],
    ['non-string content', { choices: [{ message: { content: 42 } }] }],
    [
      'unknown tool',
      {
        choices: [
          {
            message: {
              content: null,
              tool_calls: [{ id: '1', function: { name: 'evil', arguments: '{}' } }],
            },
          },
        ],
      },
    ],
    [
      'array arguments',
      {
        choices: [
          {
            message: {
              content: null,
              tool_calls: [{ id: '1', function: { name: 'known', arguments: '[]' } }],
            },
          },
        ],
      },
    ],
    [
      'missing id',
      {
        choices: [
          {
            message: {
              content: null,
              tool_calls: [{ function: { name: 'known', arguments: '{}' } }],
            },
          },
        ],
      },
    ],
  ])('rejects a malformed answer: %s', async (_name, body) => {
    const { p } = providerAnswering(200, body);
    await expect(p.chat(chatReq())).rejects.toMatchObject({ failure: 'malformed_response' });
  });

  it.each([
    [400, 'rejected'],
    [401, 'rejected'],
    [408, 'timeout'],
    [429, 'rate_limited'],
    [500, 'server_error'],
    [503, 'server_error'],
    [504, 'timeout'],
  ])('classifies HTTP %i as %s, without leaking the key', async (status, failure) => {
    const { p } = providerAnswering(status, { error: 'x' });
    const err = (await p.chat(chatReq()).catch((e: unknown) => e)) as Error;
    expect(err).toMatchObject({ failure });
    expect(err.message).not.toContain('secret-key');
  });

  it('rejects embeddings of the wrong dimension or count', async () => {
    const wrongDim = providerAnswering(200, { data: [{ index: 0, embedding: [0.1, 0.2] }] });
    await expect(
      wrongDim.p.embed({ model: 'e', input: ['x'], signal: AbortSignal.timeout(1000) }),
    ).rejects.toMatchObject({ failure: 'malformed_response' });
    const wrongCount = providerAnswering(200, { data: [] });
    await expect(
      wrongCount.p.embed({ model: 'e', input: ['x'], signal: AbortSignal.timeout(1000) }),
    ).rejects.toMatchObject({ failure: 'malformed_response' });
    const nan = providerAnswering(200, {
      data: [{ index: 0, embedding: new Array(768).fill('x') }],
    });
    await expect(
      nan.p.embed({ model: 'e', input: ['x'], signal: AbortSignal.timeout(1000) }),
    ).rejects.toMatchObject({
      failure: 'malformed_response',
    });
  });

  it('asks text-embedding-3 models for the platform dimension, other models unchanged', async () => {
    const ok = {
      data: [{ index: 0, embedding: new Array(768).fill(0.1) }],
      usage: { prompt_tokens: 1 },
    };
    const oa = providerAnswering(200, ok);
    await oa.p.embed({
      model: 'text-embedding-3-small',
      input: ['x'],
      signal: AbortSignal.timeout(1000),
    });
    expect(JSON.parse(String(oa.seen[0]!.init.body))).toMatchObject({ dimensions: 768 });
    const other = providerAnswering(200, ok);
    await other.p.embed({ model: 'e', input: ['x'], signal: AbortSignal.timeout(1000) });
    expect(JSON.parse(String(other.seen[0]!.init.body))).not.toHaveProperty('dimensions');
  });

  it('validates its options', () => {
    expect(
      () =>
        new OpenAiCompatibleProvider({
          id: 'x',
          kind: 'local',
          baseUrl: 'not a url',
          chatModels: ['m'],
        }),
    ).toThrow('valid URL');
    expect(
      () =>
        new OpenAiCompatibleProvider({
          id: 'x',
          kind: 'local',
          baseUrl: 'http://x',
          chatModels: [],
        }),
    ).toThrow('chat model');
  });
});
