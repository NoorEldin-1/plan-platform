import {
  assertMockAllowed,
  MOCK_CHAT_MODEL,
  MOCK_EMBEDDING_MODEL,
} from '../mock-server/mock-llm.js';
import { MockAiProvider } from './mock.js';
import { OpenAiCompatibleProvider } from './openai-compatible.js';
import type { AiProvider, ProviderKind } from './types.js';

export interface AiRuntimeConfig {
  providers: AiProvider[];
  defaultProvider: string | undefined;
  timeoutMs: number;
  breaker: { failureThreshold: number; cooldownMs: number };
}

type Env = Record<string, string | undefined>;

/** Loopback, RFC 1918 / ULA addresses, single-label (compose / cluster service) names, `.internal` / `.local`. */
export function isInsideDeployment(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return false;
  }
  if (host === 'localhost' || host === '::1' || /^127\./.test(host)) return true;
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host))
    return true;
  if (/^f[cd][0-9a-f]{2}:/.test(host)) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) return false;
  return !host.includes('.') || host.endsWith('.internal') || host.endsWith('.local');
}

const csv = (raw: string | undefined): string[] =>
  (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

function intEnv(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
  return n;
}

/**
 * AI providers of this deployment, from the environment (see docs/integrations.md):
 *  - `AI_OPENAI_BASE_URL` (+ `AI_OPENAI_API_KEY`, `AI_OPENAI_CHAT_MODELS`, `AI_OPENAI_EMBEDDING_MODEL`,
 *    `AI_OPENAI_KIND=external|local`, `AI_OPENAI_PRICE_PER_1K_TOKENS_MICROS`): any OpenAI-compatible endpoint
 *    (hosted API, LiteLLM, vLLM). Provider id `openai-compatible`.
 *  - `AI_OLLAMA_URL` (+ `AI_OLLAMA_CHAT_MODELS`, `AI_OLLAMA_EMBEDDING_MODEL`): a local Ollama. Provider id `ollama`.
 *  - `AI_MOCK_URL`: the `mock-llm` test double over HTTP; `AI_MOCK_INPROCESS=true`: the in-process test double.
 *    Provider id `mock`. Both refuse production unless AI_MOCK_ALLOW_PRODUCTION=true.
 *  - Outside production, when nothing is configured, the in-process mock is used so a plain `pnpm dev` works.
 *    In production nothing configured means AI is unavailable (503 AI_UNAVAILABLE), never a mock.
 */
export function loadAiRuntimeConfig(
  env: Env = process.env,
  fetchImpl?: typeof fetch,
): AiRuntimeConfig {
  const production = env.NODE_ENV === 'production';
  const providers: AiProvider[] = [];

  const openaiUrl = env.AI_OPENAI_BASE_URL?.trim();
  if (openaiUrl) {
    const kindRaw = env.AI_OPENAI_KIND?.trim() || 'external';
    if (kindRaw !== 'external' && kindRaw !== 'local') {
      throw new Error('AI_OPENAI_KIND must be external or local');
    }
    const models = csv(env.AI_OPENAI_CHAT_MODELS);
    if (models.length === 0)
      throw new Error('AI_OPENAI_CHAT_MODELS is required with AI_OPENAI_BASE_URL');
    const apiKey = env.AI_OPENAI_API_KEY?.trim();
    if (kindRaw === 'external' && !apiKey) {
      throw new Error('AI_OPENAI_API_KEY is required for an external AI provider');
    }
    if (production && kindRaw === 'external' && !openaiUrl.startsWith('https://')) {
      throw new Error('AI_OPENAI_BASE_URL must use https for an external provider in production');
    }
    if (kindRaw === 'local' && !isInsideDeployment(openaiUrl)) {
      throw new Error(
        'AI_OPENAI_KIND=local needs a loopback, private or in-cluster host; a public host is an external provider',
      );
    }
    providers.push(
      new OpenAiCompatibleProvider({
        id: 'openai-compatible',
        kind: kindRaw as ProviderKind,
        baseUrl: openaiUrl,
        ...(apiKey ? { apiKey } : {}),
        chatModels: models,
        embeddingModel: env.AI_OPENAI_EMBEDDING_MODEL?.trim() || null,
        costPer1kTokensMicros: intEnv(
          env,
          'AI_OPENAI_PRICE_PER_1K_TOKENS_MICROS',
          0,
          0,
          1_000_000_000,
        ),
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      }),
    );
  }

  const ollamaUrl = env.AI_OLLAMA_URL?.trim();
  if (ollamaUrl) {
    providers.push(
      new OpenAiCompatibleProvider({
        id: 'ollama',
        kind: 'local',
        baseUrl: `${ollamaUrl.replace(/\/+$/, '')}/v1`,
        chatModels: csv(env.AI_OLLAMA_CHAT_MODELS).length
          ? csv(env.AI_OLLAMA_CHAT_MODELS)
          : ['llama3.2'],
        embeddingModel: env.AI_OLLAMA_EMBEDDING_MODEL?.trim() || 'nomic-embed-text',
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      }),
    );
  }

  const mockUrl = env.AI_MOCK_URL?.trim();
  const mockInProcess = env.AI_MOCK_INPROCESS?.trim() === 'true';
  if (mockUrl && mockInProcess)
    throw new Error('Set only one of AI_MOCK_URL and AI_MOCK_INPROCESS');
  if (mockUrl) {
    assertMockAllowed('AI_MOCK_URL (the mock LLM)', env);
    providers.push(
      new OpenAiCompatibleProvider({
        id: 'mock',
        kind: 'local',
        baseUrl: `${mockUrl.replace(/\/+$/, '')}/v1`,
        chatModels: [MOCK_CHAT_MODEL],
        embeddingModel: MOCK_EMBEDDING_MODEL,
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      }),
    );
  } else if (mockInProcess || (!production && providers.length === 0)) {
    providers.push(new MockAiProvider({ env }));
  }

  const defaultProvider = env.AI_DEFAULT_PROVIDER?.trim() || undefined;
  if (defaultProvider && !providers.some((p) => p.id === defaultProvider)) {
    throw new Error(`AI_DEFAULT_PROVIDER=${defaultProvider} is not a configured provider`);
  }
  return {
    providers,
    defaultProvider,
    timeoutMs: intEnv(env, 'AI_TIMEOUT_MS', 30_000, 100, 300_000),
    breaker: {
      failureThreshold: intEnv(env, 'AI_BREAKER_FAILURE_THRESHOLD', 5, 1, 100),
      cooldownMs: intEnv(env, 'AI_BREAKER_COOLDOWN_MS', 30_000, 0, 3_600_000),
    },
  };
}
