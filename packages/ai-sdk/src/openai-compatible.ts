import { AiProviderError } from './errors.js';
import {
  EMBEDDING_DIMENSION,
  type AiProvider,
  type ProviderChatRequest,
  type ProviderChatResult,
  type ProviderEmbedRequest,
  type ProviderEmbedResult,
  type ProviderKind,
  type ToolCall,
} from './types.js';

export interface OpenAiCompatibleOptions {
  id: string;
  kind: ProviderKind;
  /** Base URL including the version segment, e.g. `https://api.example.com/v1` or `http://litellm:4000/v1`. */
  baseUrl: string;
  /** Sent as `Authorization: Bearer ...`; never logged, never part of an error message. */
  apiKey?: string;
  chatModels: readonly string[];
  embeddingModel?: string | null;
  costPer1kTokensMicros?: number;
  fetch?: typeof fetch;
}

const MAX_RESPONSE_BYTES = 4_000_000;

function retryAfter(res: Response): number | undefined {
  const raw = res.headers.get('retry-after');
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 3600) : undefined;
}

/**
 * A provider that speaks the OpenAI-compatible HTTP API. Covers hosted APIs, LiteLLM, vLLM and Ollama (`/v1`).
 * Failures are classified (timeout, 5xx, rate limit, malformed answer, network) so the gateway can degrade
 * gracefully; error messages carry no request or response content.
 */
export class OpenAiCompatibleProvider implements AiProvider {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly chatModels: readonly string[];
  readonly embeddingModel: string | null;
  readonly costPer1kTokensMicros: number;
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(o: OpenAiCompatibleOptions) {
    if (o.chatModels.length === 0)
      throw new Error(`AI provider ${o.id}: at least one chat model is required`);
    let url: URL;
    try {
      url = new URL(o.baseUrl);
    } catch {
      throw new Error(`AI provider ${o.id}: base URL is not a valid URL`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(`AI provider ${o.id}: base URL must be http(s)`);
    }
    this.id = o.id;
    this.kind = o.kind;
    this.chatModels = [...o.chatModels];
    this.embeddingModel = o.embeddingModel ?? null;
    this.costPer1kTokensMicros = o.costPer1kTokensMicros ?? 0;
    this.baseUrl = o.baseUrl.replace(/\/+$/, '');
    this.apiKey = o.apiKey;
    this.fetchImpl = o.fetch ?? fetch;
  }

  private async post(path: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal,
        redirect: 'error',
      });
    } catch (error) {
      if (signal.aborted) throw new AiProviderError('timeout', `${this.id}: request timed out`);
      throw new AiProviderError(
        'network_error',
        `${this.id}: network error (${(error as Error).name})`,
      );
    }
    if (res.status === 429) {
      await res.body?.cancel().catch(() => undefined);
      throw new AiProviderError('rate_limited', `${this.id}: rate limited`, retryAfter(res));
    }
    if (res.status === 408 || res.status === 504) {
      await res.body?.cancel().catch(() => undefined);
      throw new AiProviderError('timeout', `${this.id}: upstream timeout (${res.status})`);
    }
    if (res.status >= 500) {
      await res.body?.cancel().catch(() => undefined);
      throw new AiProviderError('server_error', `${this.id}: upstream error (${res.status})`);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new AiProviderError('rejected', `${this.id}: request rejected (${res.status})`);
    }
    let text: string;
    try {
      text = await res.text();
    } catch {
      if (signal.aborted) throw new AiProviderError('timeout', `${this.id}: request timed out`);
      throw new AiProviderError('network_error', `${this.id}: response interrupted`);
    }
    if (text.length > MAX_RESPONSE_BYTES) {
      throw new AiProviderError('malformed_response', `${this.id}: response too large`);
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new AiProviderError('malformed_response', `${this.id}: response is not JSON`);
    }
  }

  async chat(req: ProviderChatRequest): Promise<ProviderChatResult> {
    const body = {
      model: req.model,
      messages: req.messages.map((m) =>
        m.role === 'tool'
          ? { role: 'tool', content: m.content, tool_call_id: m.toolCallId }
          : m.role === 'assistant' && m.toolCalls?.length
            ? {
                role: 'assistant',
                content: m.content === '' ? null : m.content,
                tool_calls: m.toolCalls.map((c) => ({
                  id: c.id,
                  type: 'function',
                  function: { name: c.name, arguments: JSON.stringify(c.arguments) },
                })),
              }
            : { role: m.role, content: m.content },
      ),
      max_tokens: req.maxTokens,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.tools?.length
        ? {
            tools: req.tools.map((t) => ({
              type: 'function',
              function: {
                name: t.name,
                ...(t.description ? { description: t.description } : {}),
                parameters: t.parameters,
              },
            })),
          }
        : {}),
    };
    const raw = (await this.post('/chat/completions', body, req.signal)) as {
      choices?: {
        finish_reason?: unknown;
        message?: {
          content?: unknown;
          tool_calls?: { id?: unknown; function?: { name?: unknown; arguments?: unknown } }[];
        };
      }[];
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
    };
    const choice = raw?.choices?.[0];
    const message = choice?.message;
    if (
      !message ||
      (message.content !== null &&
        message.content !== undefined &&
        typeof message.content !== 'string')
    ) {
      throw new AiProviderError('malformed_response', `${this.id}: response has no message`);
    }
    const allowed = new Set((req.tools ?? []).map((t) => t.name));
    const toolCalls: ToolCall[] = [];
    for (const call of message.tool_calls ?? []) {
      const name = call.function?.name;
      const args = call.function?.arguments;
      if (typeof call.id !== 'string' || typeof name !== 'string' || typeof args !== 'string') {
        throw new AiProviderError('malformed_response', `${this.id}: malformed tool call`);
      }
      if (!allowed.has(name)) {
        throw new AiProviderError('malformed_response', `${this.id}: tool call to an unknown tool`);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(args);
      } catch {
        throw new AiProviderError(
          'malformed_response',
          `${this.id}: tool call arguments are not JSON`,
        );
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new AiProviderError(
          'malformed_response',
          `${this.id}: tool call arguments are not an object`,
        );
      }
      toolCalls.push({ id: call.id, name, arguments: parsed as Record<string, unknown> });
    }
    const content = typeof message.content === 'string' ? message.content : null;
    if (content === null && toolCalls.length === 0) {
      throw new AiProviderError('malformed_response', `${this.id}: empty answer`);
    }
    return {
      content,
      toolCalls,
      finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : 'stop',
      usage: {
        promptTokens: nonNegativeInt(raw.usage?.prompt_tokens),
        completionTokens: nonNegativeInt(raw.usage?.completion_tokens),
      },
    };
  }

  async embed(req: ProviderEmbedRequest): Promise<ProviderEmbedResult> {
    if (!this.embeddingModel)
      throw new AiProviderError('rejected', `${this.id}: no embedding model`);
    const raw = (await this.post(
      '/embeddings',
      {
        model: req.model,
        input: req.input,
        // OpenAI text-embedding-3 models return 1536+ dimensions unless asked; the platform stores 768
        ...(/^text-embedding-3/.test(req.model) ? { dimensions: EMBEDDING_DIMENSION } : {}),
      },
      req.signal,
    )) as {
      data?: { index?: unknown; embedding?: unknown }[];
      usage?: { prompt_tokens?: unknown };
    };
    const data = raw?.data;
    if (!Array.isArray(data) || data.length !== req.input.length) {
      throw new AiProviderError('malformed_response', `${this.id}: embedding count mismatch`);
    }
    const vectors: number[][] = new Array(req.input.length);
    for (const [i, item] of data.entries()) {
      const index = typeof item.index === 'number' ? item.index : i;
      const v = item.embedding;
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= req.input.length ||
        vectors[index] !== undefined ||
        !Array.isArray(v) ||
        v.length !== EMBEDDING_DIMENSION ||
        !v.every((x) => typeof x === 'number' && Number.isFinite(x))
      ) {
        throw new AiProviderError('malformed_response', `${this.id}: malformed embedding`);
      }
      vectors[index] = v as number[];
    }
    return {
      vectors,
      usage: { promptTokens: nonNegativeInt(raw.usage?.prompt_tokens), completionTokens: 0 },
    };
  }
}

function nonNegativeInt(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
}
