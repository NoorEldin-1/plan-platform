import { describe, expect, it } from 'vitest';
import { startMockLlm } from '../mock-server/mock-llm.js';
import { isInsideDeployment, loadAiRuntimeConfig } from './config.js';
import { MockAiProvider } from './mock.js';

describe('loadAiRuntimeConfig', () => {
  it('outside production with nothing configured, uses the in-process mock', () => {
    const c = loadAiRuntimeConfig({ NODE_ENV: 'development' });
    expect(c.providers.map((p) => [p.id, p.kind])).toEqual([['mock', 'local']]);
    expect(c.providers[0]).toBeInstanceOf(MockAiProvider);
    expect(c).toMatchObject({
      timeoutMs: 30_000,
      breaker: { failureThreshold: 5, cooldownMs: 30_000 },
    });
  });

  it('in production with nothing configured there is NO provider (AI unavailable), never a mock', () => {
    expect(loadAiRuntimeConfig({ NODE_ENV: 'production' }).providers).toEqual([]);
  });

  it('configures an external OpenAI-compatible provider, an Ollama and the HTTP mock', () => {
    const c = loadAiRuntimeConfig({
      NODE_ENV: 'development',
      AI_OPENAI_BASE_URL: 'https://llm.example.com/v1',
      AI_OPENAI_API_KEY: 'k-123',
      AI_OPENAI_CHAT_MODELS: 'model-a, model-b',
      AI_OPENAI_EMBEDDING_MODEL: 'embed-a',
      AI_OPENAI_PRICE_PER_1K_TOKENS_MICROS: '1500',
      AI_OLLAMA_URL: 'http://ollama:11434/',
      AI_MOCK_URL: 'http://mock-llm:4910',
      AI_DEFAULT_PROVIDER: 'ollama',
      AI_TIMEOUT_MS: '5000',
    });
    expect(
      c.providers.map((p) => ({
        id: p.id,
        kind: p.kind,
        models: p.chatModels,
        embed: p.embeddingModel,
        cost: p.costPer1kTokensMicros,
      })),
    ).toEqual([
      {
        id: 'openai-compatible',
        kind: 'external',
        models: ['model-a', 'model-b'],
        embed: 'embed-a',
        cost: 1500,
      },
      { id: 'ollama', kind: 'local', models: ['llama3.2'], embed: 'nomic-embed-text', cost: 0 },
      { id: 'mock', kind: 'local', models: ['mock-chat'], embed: 'mock-embed', cost: 0 },
    ]);
    expect(c.defaultProvider).toBe('ollama');
    expect(c.timeoutMs).toBe(5000);
  });

  it('a LiteLLM / vLLM inside the deployment can be declared local and needs no key', () => {
    const c = loadAiRuntimeConfig({
      NODE_ENV: 'production',
      AI_OPENAI_BASE_URL: 'http://litellm:4000/v1',
      AI_OPENAI_KIND: 'local',
      AI_OPENAI_CHAT_MODELS: 'llama',
    });
    expect(c.providers.map((p) => [p.id, p.kind])).toEqual([['openai-compatible', 'local']]);
  });

  it.each([
    [
      { AI_OPENAI_BASE_URL: 'https://x/v1', AI_OPENAI_API_KEY: 'k' },
      'AI_OPENAI_CHAT_MODELS is required',
    ],
    [
      { AI_OPENAI_BASE_URL: 'https://x/v1', AI_OPENAI_CHAT_MODELS: 'm' },
      'AI_OPENAI_API_KEY is required',
    ],
    [
      {
        AI_OPENAI_BASE_URL: 'https://x/v1',
        AI_OPENAI_CHAT_MODELS: 'm',
        AI_OPENAI_API_KEY: 'k',
        AI_OPENAI_KIND: 'cloud',
      },
      'AI_OPENAI_KIND',
    ],
    [
      { AI_OPENAI_BASE_URL: 'ftp://x', AI_OPENAI_CHAT_MODELS: 'm', AI_OPENAI_API_KEY: 'k' },
      'http(s)',
    ],
    [{ AI_DEFAULT_PROVIDER: 'ollama' }, 'not a configured provider'],
    [{ AI_TIMEOUT_MS: '0' }, 'AI_TIMEOUT_MS'],
    [{ AI_BREAKER_FAILURE_THRESHOLD: 'x' }, 'AI_BREAKER_FAILURE_THRESHOLD'],
    [{ AI_MOCK_URL: 'http://m', AI_MOCK_INPROCESS: 'true' }, 'only one'],
  ])('fails fast on invalid configuration %#', (env, message) => {
    expect(() => loadAiRuntimeConfig({ NODE_ENV: 'development', ...env })).toThrow(message);
  });

  it('requires https for an external provider in production', () => {
    expect(() =>
      loadAiRuntimeConfig({
        NODE_ENV: 'production',
        AI_OPENAI_BASE_URL: 'http://llm.example.com/v1',
        AI_OPENAI_API_KEY: 'k',
        AI_OPENAI_CHAT_MODELS: 'm',
      }),
    ).toThrow('https');
  });
});

describe('the mock refuses production unless explicitly enabled', () => {
  it('in-process mock provider', () => {
    expect(() => new MockAiProvider({ env: { NODE_ENV: 'production' } })).toThrow(
      'must never run in production',
    );
    expect(() =>
      loadAiRuntimeConfig({ NODE_ENV: 'production', AI_MOCK_INPROCESS: 'true' }),
    ).toThrow('must never run in production');
    expect(
      new MockAiProvider({ env: { NODE_ENV: 'production', AI_MOCK_ALLOW_PRODUCTION: 'true' } }).id,
    ).toBe('mock');
  });

  it('HTTP mock configured as a provider', () => {
    expect(() =>
      loadAiRuntimeConfig({ NODE_ENV: 'production', AI_MOCK_URL: 'http://mock-llm:4910' }),
    ).toThrow('must never run in production');
  });

  it('the mock LLM server', async () => {
    await expect(startMockLlm({ env: { NODE_ENV: 'production' } })).rejects.toThrow(
      'must never run in production',
    );
    const mock = await startMockLlm({
      env: { NODE_ENV: 'production', AI_MOCK_ALLOW_PRODUCTION: 'true' },
    });
    await mock.close();
  });
});

describe('AI_OPENAI_KIND=local host check', () => {
  it.each([
    ['http://litellm:4000/v1', true],
    ['http://localhost:4000/v1', true],
    ['http://10.0.0.5/v1', true],
    ['http://192.168.1.2/v1', true],
    ['http://vllm.svc.internal/v1', true],
    ['https://api.openai.com/v1', false],
    ['http://8.8.8.8/v1', false],
  ])('%s inside deployment: %s', (url, inside) => {
    expect(isInsideDeployment(url)).toBe(inside);
  });

  it('refuses a public host declared local', () => {
    expect(() =>
      loadAiRuntimeConfig({
        NODE_ENV: 'development',
        AI_OPENAI_BASE_URL: 'https://api.example.com/v1',
        AI_OPENAI_KIND: 'local',
        AI_OPENAI_CHAT_MODELS: 'm',
      }),
    ).toThrow('public host is an external provider');
  });
});
