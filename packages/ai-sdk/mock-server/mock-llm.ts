// Mock LLM (test double). Self-contained, erasable TypeScript only (no enums, no parameter properties, only `node:`
// imports) so `node --experimental-strip-types` can run it in the `mock-llm` compose service, and the in-process
// `MockAiProvider` reuses the same deterministic core. It speaks the OpenAI-compatible API (`/v1/chat/completions`,
// `/v1/embeddings`, `/v1/models`) and can be scripted to answer: ok, timeout, 5xx, rate limit, a tool call or a
// malformed tool call. It refuses to run in production unless AI_MOCK_ALLOW_PRODUCTION=true.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

/** Fixed embedding dimension of the platform (the mock produces deterministic vectors of this size). */
export const MOCK_EMBEDDING_DIMENSION = 768;
export const MOCK_CHAT_MODEL = 'mock-chat';
export const MOCK_EMBEDDING_MODEL = 'mock-embed';

export type MockOutcome =
  'ok' | 'timeout' | 'server_error' | 'rate_limit' | 'tool_call' | 'malformed_tool_call';

export const MOCK_OUTCOMES: readonly MockOutcome[] = [
  'ok',
  'timeout',
  'server_error',
  'rate_limit',
  'tool_call',
  'malformed_tool_call',
];

/** Refuses production unless explicitly enabled (a dev/test surface). */
export function assertMockAllowed(
  what: string,
  env: Record<string, string | undefined> = process.env,
): void {
  if (env.NODE_ENV === 'production' && env.AI_MOCK_ALLOW_PRODUCTION !== 'true') {
    throw new Error(
      `${what} is a test double and must never run in production (set AI_MOCK_ALLOW_PRODUCTION=true to override)`,
    );
  }
}

/** Rough, deterministic token count (about 4 characters per token, at least 1 for non-empty text). */
export function mockTokenCount(text: string): number {
  return text.length === 0 ? 0 : Math.max(1, Math.ceil(text.length / 4));
}

/** A deterministic unit vector of {@link MOCK_EMBEDDING_DIMENSION} floats derived from the text (SHA-256 stream). */
export function mockEmbedding(text: string): number[] {
  const out: number[] = [];
  let block = 0;
  while (out.length < MOCK_EMBEDDING_DIMENSION) {
    const digest = createHash('sha256').update(`${block}:${text}`).digest();
    for (let i = 0; i + 1 < digest.length && out.length < MOCK_EMBEDDING_DIMENSION; i += 2) {
      out.push(digest.readUInt16BE(i) / 32767.5 - 1);
    }
    block += 1;
  }
  const norm = Math.sqrt(out.reduce((s, v) => s + v * v, 0)) || 1;
  return out.map((v) => Number((v / norm).toFixed(6)));
}

export interface MockChatMessage {
  role: string;
  content: string | null;
}

export interface MockChatRequest {
  model?: string;
  messages: MockChatMessage[];
  tools?: { type?: string; function: { name: string; parameters?: unknown } }[];
}

type JsonSchema = {
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
};

/**
 * Deterministic arguments that satisfy a (simple) JSON Schema: strings are derived from the user's text, numbers
 * use their minimum, enums their first value, arrays get two items (within minItems / maxItems). Lets the mock
 * answer a structured tool the way a real model would, so features built on typed tools work end to end.
 */
export function mockArgsFor(schema: unknown, text: string, path = 'value', index = 1): unknown {
  const s = (schema ?? {}) as JsonSchema;
  if (Array.isArray(s.enum) && s.enum.length > 0) return s.enum[0];
  switch (s.type) {
    case 'object': {
      const out: Record<string, unknown> = {};
      for (const [key, sub] of Object.entries(s.properties ?? {})) {
        out[key] = mockArgsFor(sub, text, key, index);
      }
      return out;
    }
    case 'array': {
      const count = Math.min(Math.max(2, s.minItems ?? 0), s.maxItems ?? 2);
      return Array.from({ length: count }, (_, i) => mockArgsFor(s.items, text, path, i + 1));
    }
    case 'integer':
    case 'number':
      return s.minimum ?? 1;
    case 'boolean':
      return false;
    case 'string': {
      const base = `${path} ${index}: ${text.replace(/\s+/g, ' ').trim() || 'mock'}`;
      const max = s.maxLength ?? 120;
      const value = base.slice(0, Math.max(1, max));
      return value.length >= (s.minLength ?? 0) ? value : value.padEnd(s.minLength ?? 0, '.');
    }
    default:
      return null;
  }
}

/** The first offered tool with a declared object schema (a real model asked for typed output calls it). */
function structuredTool(req: MockChatRequest): { name: string; parameters: unknown } | undefined {
  const t = req.tools?.find((x) => {
    const p = x.function.parameters as JsonSchema | undefined;
    return p?.type === 'object' && Object.keys(p.properties ?? {}).length > 0;
  });
  return t ? { name: t.function.name, parameters: t.function.parameters } : undefined;
}

export interface MockChatResponse {
  id: string;
  object: 'chat.completion';
  model: string;
  choices: {
    index: number;
    finish_reason: string;
    message: {
      role: 'assistant';
      content: string | null;
      tool_calls?: {
        id: string;
        type: 'function';
        function: { name: string; arguments: string };
      }[];
    };
  }[];
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}

/** The tool every Plan Assistant (agent) request offers; its presence switches the mock to agent mode. */
export const MOCK_AGENT_MARKER_TOOL = 'find_tools';

/**
 * `#tool <name> <json args>` lines of a user message: the scripted tool calls of the mock in agent mode, made one per
 * model step in order (a step after the last one answers with text). Lets end-to-end tests drive the assistant
 * deterministically, e.g. `#tool create_task {"projectId":"...","title":"X"}`.
 */
export function mockAgentDirectives(
  text: string,
): { name: string; args: Record<string, unknown> }[] {
  const out: { name: string; args: Record<string, unknown> }[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*#tool\s+([a-z][a-z0-9_]{0,63})\s*(\{.*\})?\s*$/.exec(line);
    if (!m) continue;
    let args: unknown;
    try {
      args = m[2] ? JSON.parse(m[2]) : {};
    } catch {
      args = {};
    }
    out.push({
      name: m[1]!,
      args:
        typeof args === 'object' && args !== null && !Array.isArray(args)
          ? (args as Record<string, unknown>)
          : {},
    });
  }
  return out;
}

function agentResponse(
  req: MockChatRequest,
  id: string,
  model: string,
  promptTokens: number,
): MockChatResponse {
  const lastUserIndex = req.messages.map((m) => m.role).lastIndexOf('user');
  const lastUser = req.messages[lastUserIndex]?.content ?? '';
  const after = req.messages.slice(lastUserIndex + 1);
  const answered = after.filter((m) => m.role === 'tool');
  const next = mockAgentDirectives(lastUser)[answered.length];
  const offered = new Set((req.tools ?? []).map((t) => t.function.name));
  if (next) {
    const direct = offered.has(next.name);
    const call = {
      id: `${id}-call-${answered.length}`,
      type: 'function' as const,
      function: direct
        ? { name: next.name, arguments: JSON.stringify(next.args) }
        : { name: 'call_tool', arguments: JSON.stringify({ name: next.name, args: next.args }) },
    };
    return {
      id,
      object: 'chat.completion',
      model,
      choices: [
        {
          index: 0,
          finish_reason: 'tool_calls',
          message: { role: 'assistant', content: null, tool_calls: [call] },
        },
      ],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: 12,
        total_tokens: promptTokens + 12,
      },
    };
  }
  const last = answered.at(-1)?.content;
  const content = last
    ? `[mock:${model}] ${last.replace(/\s+/g, ' ').trim().slice(0, 160)}`
    : `[mock:${model}] ${lastUser.replace(/\s+/g, ' ').trim().slice(0, 200)}`;
  const completionTokens = mockTokenCount(content);
  return {
    id,
    object: 'chat.completion',
    model,
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  };
}

/** The deterministic answer of the mock for a successful (`ok` / `tool_call` / `malformed_tool_call`) outcome. */
export function mockChatResponse(
  req: MockChatRequest,
  outcome: 'ok' | 'tool_call' | 'malformed_tool_call',
): MockChatResponse {
  const model = req.model || MOCK_CHAT_MODEL;
  const prompt = req.messages.map((m) => m.content ?? '').join('\n');
  const lastUser = [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const id = `mock-${createHash('sha256').update(prompt).digest('hex').slice(0, 16)}`;
  const promptTokens = mockTokenCount(prompt);
  if (outcome === 'ok' && req.tools?.some((t) => t.function.name === MOCK_AGENT_MARKER_TOOL)) {
    return agentResponse(req, id, model, promptTokens);
  }
  const tool = req.tools?.[0]?.function.name;
  const typed = outcome === 'ok' ? structuredTool(req) : undefined;
  if (typed) {
    return {
      id,
      object: 'chat.completion',
      model,
      choices: [
        {
          index: 0,
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: `${id}-call`,
                type: 'function',
                function: {
                  name: typed.name,
                  arguments: JSON.stringify(mockArgsFor(typed.parameters, lastUser.slice(0, 80))),
                },
              },
            ],
          },
        },
      ],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: 16,
        total_tokens: promptTokens + 16,
      },
    };
  }
  if (outcome !== 'ok' && tool) {
    const args =
      outcome === 'tool_call' ? JSON.stringify({ input: lastUser.slice(0, 200) }) : '{"input": ';
    return {
      id,
      object: 'chat.completion',
      model,
      choices: [
        {
          index: 0,
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              { id: `${id}-call`, type: 'function', function: { name: tool, arguments: args } },
            ],
          },
        },
      ],
      usage: { prompt_tokens: promptTokens, completion_tokens: 8, total_tokens: promptTokens + 8 },
    };
  }
  const content = `[mock:${model}] ${lastUser.replace(/\s+/g, ' ').trim().slice(0, 200)}`;
  const completionTokens = mockTokenCount(content);
  return {
    id,
    object: 'chat.completion',
    model,
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  };
}

/** A FIFO of scripted outcomes; `ok` once empty. */
export class MockScript {
  private queue: MockOutcome[] = [];

  push(outcomes: readonly MockOutcome[]): void {
    for (const o of outcomes) {
      if (!MOCK_OUTCOMES.includes(o)) throw new Error(`unknown mock outcome: ${String(o)}`);
      this.queue.push(o);
    }
  }

  next(): MockOutcome {
    return this.queue.shift() ?? 'ok';
  }

  pending(): number {
    return this.queue.length;
  }

  reset(): void {
    this.queue = [];
  }
}

export interface MockLlmState {
  chatRequests: number;
  embeddingRequests: number;
  /** Every prompt text received (to prove redaction happened BEFORE sending). */
  receivedTexts: string[];
  pendingOutcomes: number;
}

export interface MockLlm {
  url: string;
  close(): Promise<void>;
  script(outcomes: MockOutcome[]): void;
  state(): MockLlmState;
  reset(): void;
}

export interface MockLlmOptions {
  port?: number;
  host?: string;
  /** How long a `timeout` outcome stalls before answering (the client is expected to give up first). */
  stallMs?: number;
  env?: Record<string, string | undefined>;
}

/** Starts the HTTP mock. Refuses production unless explicitly enabled. */
export async function startMockLlm(opts: MockLlmOptions = {}): Promise<MockLlm> {
  assertMockAllowed('The mock LLM server', opts.env ?? process.env);
  const script = new MockScript();
  const stallMs = opts.stallMs ?? 60_000;
  let chatRequests = 0;
  let embeddingRequests = 0;
  let receivedTexts: string[] = [];
  const timers = new Set<NodeJS.Timeout>();

  const json = (
    res: ServerResponse,
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ): void => {
    res.writeHead(status, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      ...headers,
    });
    res.end(JSON.stringify(body));
  };

  const readBody = async (req: IncomingMessage): Promise<unknown> => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > 2_000_000) throw new Error('body too large');
      chunks.push(chunk as Buffer);
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    return raw ? JSON.parse(raw) : {};
  };

  const failWith = (res: ServerResponse, outcome: MockOutcome): boolean => {
    if (outcome === 'server_error') {
      json(res, 503, { error: { message: 'mock upstream failure', type: 'server_error' } });
      return true;
    }
    if (outcome === 'rate_limit') {
      json(
        res,
        429,
        { error: { message: 'mock rate limit', type: 'rate_limit' } },
        { 'retry-after': '2' },
      );
      return true;
    }
    if (outcome === 'timeout') {
      const t = setTimeout(() => {
        timers.delete(t);
        if (!res.writableEnded)
          json(res, 504, { error: { message: 'mock stalled', type: 'timeout' } });
      }, stallMs);
      timers.add(t);
      return true;
    }
    return false;
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      try {
        const path = (req.url ?? '/').split('?')[0];
        if (req.method === 'GET' && path === '/__control/state') {
          return json(res, 200, {
            chatRequests,
            embeddingRequests,
            receivedTexts,
            pendingOutcomes: script.pending(),
          } satisfies MockLlmState);
        }
        if (req.method === 'POST' && path === '/__control/script') {
          const body = (await readBody(req)) as { outcomes?: MockOutcome[] };
          script.push(body.outcomes ?? []);
          return json(res, 200, { pendingOutcomes: script.pending() });
        }
        if (req.method === 'POST' && path === '/__control/reset') {
          script.reset();
          chatRequests = 0;
          embeddingRequests = 0;
          receivedTexts = [];
          return json(res, 200, { ok: true });
        }
        if (req.method === 'GET' && path === '/v1/models') {
          return json(res, 200, {
            object: 'list',
            data: [MOCK_CHAT_MODEL, MOCK_EMBEDDING_MODEL].map((id) => ({
              id,
              object: 'model',
              owned_by: 'mock',
            })),
          });
        }
        if (req.method === 'POST' && path === '/v1/chat/completions') {
          chatRequests += 1;
          const body = (await readBody(req)) as MockChatRequest;
          if (!Array.isArray(body.messages)) {
            return json(res, 400, {
              error: { message: 'messages is required', type: 'invalid_request_error' },
            });
          }
          for (const m of body.messages) receivedTexts.push(m.content ?? '');
          const outcome = script.next();
          if (failWith(res, outcome)) return;
          return json(
            res,
            200,
            mockChatResponse(body, outcome as 'ok' | 'tool_call' | 'malformed_tool_call'),
          );
        }
        if (req.method === 'POST' && path === '/v1/embeddings') {
          embeddingRequests += 1;
          const body = (await readBody(req)) as { model?: string; input?: string | string[] };
          const input = typeof body.input === 'string' ? [body.input] : body.input;
          if (!Array.isArray(input)) {
            return json(res, 400, {
              error: { message: 'input is required', type: 'invalid_request_error' },
            });
          }
          receivedTexts.push(...input);
          const outcome = script.next();
          if (failWith(res, outcome)) return;
          const tokens = input.reduce((s, t) => s + mockTokenCount(t), 0);
          return json(res, 200, {
            object: 'list',
            model: body.model || MOCK_EMBEDDING_MODEL,
            data: input.map((t, index) => ({
              object: 'embedding',
              index,
              embedding: mockEmbedding(t),
            })),
            usage: { prompt_tokens: tokens, total_tokens: tokens },
          });
        }
        return json(res, 404, { error: { message: 'not found', type: 'not_found' } });
      } catch (error) {
        if (!res.headersSent)
          json(res, 400, { error: { message: String(error), type: 'invalid_request_error' } });
      }
    })();
  });

  await new Promise<void>((done) => server.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', done));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : opts.port;
  const host = opts.host && opts.host !== '0.0.0.0' ? opts.host : '127.0.0.1';
  return {
    url: `http://${host}:${port}`,
    close: () =>
      new Promise<void>((done) => {
        for (const t of timers) clearTimeout(t);
        timers.clear();
        server.closeAllConnections();
        server.close(() => done());
      }),
    script: (outcomes) => script.push(outcomes),
    state: () => ({
      chatRequests,
      embeddingRequests,
      receivedTexts: [...receivedTexts],
      pendingOutcomes: script.pending(),
    }),
    reset: () => {
      script.reset();
      chatRequests = 0;
      embeddingRequests = 0;
      receivedTexts = [];
    },
  };
}
