import { randomUUID } from 'node:crypto';
import {
  AiGateway,
  mockEmbedding,
  type AiProvider,
  type ProviderChatRequest,
  type ProviderChatResult,
} from '@plan/ai-sdk';
import type { ActingClient } from '@plan/testing';
import { expect } from 'vitest';
import type { OrgAccessHarness } from '../../testing/org-access-harness.js';
import { AiGatewayService, PrismaAiGatewayStore } from '../ai-gateway/index.js';
import { FeatureFlagsService } from '../tenant-settings/index.js';
import type { PendingActionDto } from './pending-actions.service.js';

// Shared helpers of the assistant integration suites: a model scripted per step (never a real provider), the SSE
// reader and small request helpers.

export type Step = (req: ProviderChatRequest) => Partial<ProviderChatResult>;

export class AgentProvider implements AiProvider {
  readonly id = 'mock';
  readonly kind = 'local' as const;
  readonly chatModels = ['mock-chat'];
  readonly embeddingModel = 'mock-embed';
  readonly costPer1kTokensMicros = 0;
  readonly requests: ProviderChatRequest[] = [];
  constructor(private readonly steps: Step[] = []) {}
  async chat(req: ProviderChatRequest): Promise<ProviderChatResult> {
    this.requests.push(req);
    const next = this.steps.shift();
    return {
      content: 'ok',
      toolCalls: [],
      usage: { promptTokens: 10, completionTokens: 5 },
      finishReason: 'stop',
      ...(next ? next(req) : {}),
    };
  }
  async embed(req: { input: string[] }) {
    return {
      vectors: req.input.map((t) => mockEmbedding(t)),
      usage: { promptTokens: 1, completionTokens: 0 },
    };
  }
}

/** A provider whose every chat call fails (network-level), like a provider that is down. */
export class DownProvider extends AgentProvider {
  calls = 0;
  override async chat(): Promise<ProviderChatResult> {
    this.calls += 1;
    throw new Error('connection refused');
  }
}

export const call =
  (name: string, args: Record<string, unknown>): Step =>
  () => ({ content: null, toolCalls: [{ id: randomUUID(), name, arguments: args }] });

export const calls =
  (...list: [string, Record<string, unknown>][]): Step =>
  () => ({
    content: null,
    toolCalls: list.map(([name, args]) => ({ id: randomUUID(), name, arguments: args })),
  });

export const say =
  (text: string): Step =>
  () => ({ content: text, toolCalls: [] });

export async function withModel<T>(
  h: OrgAccessHarness,
  p: AiProvider,
  fn: () => Promise<T>,
  breaker = { failureThreshold: 100, cooldownMs: 1 },
): Promise<T> {
  const service = h.app.get(AiGatewayService) as unknown as { gateway: AiGateway };
  const original = service.gateway;
  service.gateway = new AiGateway({
    providers: [p],
    store: new PrismaAiGatewayStore(h.db),
    flags: h.app.get(FeatureFlagsService),
    timeoutMs: 2_000,
    breaker,
  });
  try {
    return await fn();
  } finally {
    service.gateway = original;
  }
}

export interface Ev {
  type: string;
  data: Record<string, unknown>;
}

export function events(text: string): Ev[] {
  return text
    .split('\n\n')
    .filter((b) => b.trim())
    .map((b) => {
      const type = /^event: (.+)$/m.exec(b)?.[1] ?? '';
      const data = JSON.parse(/^data: (.+)$/m.exec(b)?.[1] ?? '{}') as Record<string, unknown>;
      return { type, data };
    });
}

export async function conversation(api: ActingClient): Promise<string> {
  const res = await api.post<{ id: string }>('ai/agent/conversations', {});
  expect(res.status, res.text).toBe(201);
  return res.body.id;
}

export async function send(
  api: ActingClient,
  id: string,
  text: string,
  extra: Record<string, unknown> = {},
): Promise<Ev[]> {
  const res = await api.post(`ai/agent/conversations/${id}/messages`, { text, ...extra });
  expect(res.status, res.text).toBe(200);
  return events(res.text);
}

export const pendingOf = (evs: Ev[]): PendingActionDto[] =>
  evs.filter((e) => e.type === 'action_pending').map((e) => e.data.action as PendingActionDto);

export const typesOf = (evs: Ev[]): string[] => evs.map((e) => e.type);
