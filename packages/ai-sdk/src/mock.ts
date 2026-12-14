import {
  MOCK_CHAT_MODEL,
  MOCK_EMBEDDING_MODEL,
  MockScript,
  assertMockAllowed,
  mockChatResponse,
  mockEmbedding,
  mockTokenCount,
  type MockOutcome,
} from '../mock-server/mock-llm.js';
import { AiProviderError } from './errors.js';
import type {
  AiProvider,
  ProviderChatRequest,
  ProviderChatResult,
  ProviderEmbedRequest,
  ProviderEmbedResult,
  ProviderKind,
} from './types.js';

export { MOCK_CHAT_MODEL, MOCK_EMBEDDING_MODEL, type MockOutcome };

export interface MockAiProviderOptions {
  id?: string;
  kind?: ProviderKind;
  chatModels?: readonly string[];
  costPer1kTokensMicros?: number;
  env?: Record<string, string | undefined>;
}

/**
 * Deterministic in-process provider (test double), scriptable per call: ok, timeout, server error, rate limit,
 * tool call, malformed tool call. Same answers as the `mock-llm` HTTP server. Refuses production unless
 * AI_MOCK_ALLOW_PRODUCTION=true.
 */
export class MockAiProvider implements AiProvider {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly chatModels: readonly string[];
  readonly embeddingModel = MOCK_EMBEDDING_MODEL;
  readonly costPer1kTokensMicros: number;
  private readonly outcomes = new MockScript();
  /** Every text received, to prove redaction happened before sending. */
  readonly received: string[] = [];
  calls = 0;

  constructor(o: MockAiProviderOptions = {}) {
    assertMockAllowed('The mock AI provider', o.env ?? process.env);
    this.id = o.id ?? 'mock';
    this.kind = o.kind ?? 'local';
    this.chatModels = o.chatModels ?? [MOCK_CHAT_MODEL];
    this.costPer1kTokensMicros = o.costPer1kTokensMicros ?? 0;
  }

  script(...outcomes: MockOutcome[]): this {
    this.outcomes.push(outcomes);
    return this;
  }

  reset(): void {
    this.outcomes.reset();
    this.received.length = 0;
    this.calls = 0;
  }

  private async fail(outcome: MockOutcome, signal: AbortSignal): Promise<void> {
    if (outcome === 'server_error')
      throw new AiProviderError('server_error', `${this.id}: upstream error (503)`);
    if (outcome === 'rate_limit')
      throw new AiProviderError('rate_limited', `${this.id}: rate limited`, 2);
    if (outcome === 'timeout') {
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      throw new AiProviderError('timeout', `${this.id}: request timed out`);
    }
  }

  async chat(req: ProviderChatRequest): Promise<ProviderChatResult> {
    this.calls += 1;
    for (const m of req.messages) this.received.push(m.content);
    const outcome = this.outcomes.next();
    await this.fail(outcome, req.signal);
    const res = mockChatResponse(
      {
        model: req.model,
        messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
        ...(req.tools
          ? {
              tools: req.tools.map((t) => ({
                function: { name: t.name, parameters: t.parameters },
              })),
            }
          : {}),
      },
      outcome as 'ok' | 'tool_call' | 'malformed_tool_call',
    );
    const message = res.choices[0]!.message;
    const toolCalls = (message.tool_calls ?? []).map((c) => {
      let args: unknown;
      try {
        args = JSON.parse(c.function.arguments);
      } catch {
        throw new AiProviderError(
          'malformed_response',
          `${this.id}: tool call arguments are not JSON`,
        );
      }
      return { id: c.id, name: c.function.name, arguments: args as Record<string, unknown> };
    });
    return {
      content: message.content,
      toolCalls,
      finishReason: res.choices[0]!.finish_reason,
      usage: {
        promptTokens: res.usage.prompt_tokens,
        completionTokens: res.usage.completion_tokens,
      },
    };
  }

  async embed(req: ProviderEmbedRequest): Promise<ProviderEmbedResult> {
    this.calls += 1;
    this.received.push(...req.input);
    await this.fail(this.outcomes.next(), req.signal);
    return {
      vectors: req.input.map((t) => mockEmbedding(t)),
      usage: {
        promptTokens: req.input.reduce((s, t) => s + mockTokenCount(t), 0),
        completionTokens: 0,
      },
    };
  }
}
