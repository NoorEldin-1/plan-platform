import { HttpException, Injectable, Logger } from '@nestjs/common';
import type { ChatMessage, CompleteRequest, CompleteResult, ToolCall } from '@plan/ai-sdk';
import type { Actor } from '../organizations/actor.js';
import { AiGatewayService } from '../ai-gateway/index.js';
import {
  actionSummary,
  agentText,
  systemPrompt,
  type AgentLocale,
  type PageContext,
} from './agent-prompt.js';
import { findTools, modelTools, resolveCall, unrequestedKinds } from './agent-tools-adapter.js';
import { ConversationsService, historyFor } from './conversations.service.js';
import { PendingActionsService, type PendingActionDto } from './pending-actions.service.js';
import { ToolRunner, type ToolDef } from '../agent-tools/index.js';

/** Model steps per user message. */
export const MAX_STEPS = 6;
export const MAX_TOKENS = 600;
/** Characters of one tool result fed back to the model (keeps each request small and cheap). */
export const TOOL_RESULT_CHARS = 6_000;

/** Server-sent events of one turn (design §2.3). */
export type AgentEvent =
  | { type: 'token'; text: string }
  | { type: 'tool_call'; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; name: string; ok: boolean; code?: string }
  | { type: 'action_pending'; action: PendingActionDto }
  | { type: 'done'; conversationId: string; steps: number }
  | { type: 'error'; code: string; message: string };

export interface TurnInput {
  conversationId: string;
  text: string;
  locale: AgentLocale;
  context: PageContext;
}

type Complete = (req: CompleteRequest) => Promise<CompleteResult>;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…[truncated]` : s);

/**
 * One user turn of the Plan Assistant: system prompt + history + tools -> model; read tools run immediately and are
 * fed back; a write tool is NOT run — it becomes a pending action (an action card) and the turn ends after that step.
 * At most {@link MAX_STEPS} model calls, `max_tokens` 600, temperature 0. Everything goes through the AI gateway
 * (flags, policy, redaction, budget, circuit breaker, usage audit).
 */
@Injectable()
export class AgentLoop {
  private readonly logger = new Logger('AgentLoop');

  constructor(
    private readonly gateway: AiGatewayService,
    private readonly conversations: ConversationsService,
    private readonly actions: PendingActionsService,
    private readonly runner: ToolRunner,
  ) {}

  private complete: Complete = (req) => this.gateway.complete(req);

  async run(actor: Actor, input: TurnInput, emit: (e: AgentEvent) => void): Promise<void> {
    const { conversationId, locale } = input;
    const text = agentText(locale);
    const append = this.conversations.append.bind(this.conversations, actor, conversationId);
    // the user message is already stored (AgentService.prepareTurn)
    const permitted = await this.runner.list(actor);
    const byName = new Map(permitted.map((d) => [d.name, d]));
    const tools = modelTools(permitted);
    const system: ChatMessage = {
      role: 'system',
      content: systemPrompt(locale, input.context, new Date().toISOString().slice(0, 10)),
    };

    let steps = 0;
    try {
      for (;;) {
        if (steps >= MAX_STEPS) {
          await append('assistant', { text: text.stepLimit });
          emit({ type: 'token', text: text.stepLimit });
          break;
        }
        steps += 1;
        const stored = await this.conversations.tenant(actor, (tx) =>
          this.conversations.messages(tx, actor, conversationId),
        );
        const res = await this.complete({
          orgId: actor.organizationId,
          actorId: actor.userId,
          purpose: 'assistant.agent',
          permittedAction: 'propose_write',
          messages: [system, ...historyFor(stored)],
          tools,
          maxTokens: MAX_TOKENS,
          temperature: 0,
          correlationId: actor.correlationId ?? null,
        });
        if (res.toolCalls.length === 0) {
          const answer = res.content?.trim() || '…';
          await append('assistant', { text: answer });
          emit({ type: 'token', text: answer });
          break;
        }
        await append('assistant', { text: res.content ?? null, toolCalls: res.toolCalls });
        let prepared = false;
        for (const call of res.toolCalls) {
          prepared =
            (await this.handleCall(
              actor,
              conversationId,
              call,
              byName,
              permitted,
              input.text,
              emit,
            )) || prepared;
        }
        if (prepared) {
          // The turn ends with the action card(s); the model does not get another step before the user decides.
          break;
        }
      }
      emit({ type: 'done', conversationId, steps });
    } catch (error) {
      const http = error instanceof HttpException ? error : null;
      const body = (http?.getResponse() ?? {}) as { code?: string };
      const code = body.code ?? 'AI_AGENT_FAILED';
      if (!http) this.logger.error(`assistant turn failed: ${(error as Error)?.name ?? 'error'}`);
      const message = code === 'AI_BUDGET_EXCEEDED' ? text.budget : text.unavailable;
      emit({ type: 'error', code, message });
    }
  }

  /** Runs one tool call; returns true when it prepared a pending action. Always stores the tool answer. */
  private async handleCall(
    actor: Actor,
    conversationId: string,
    call: ToolCall,
    byName: Map<string, ToolDef>,
    permitted: readonly ToolDef[],
    userText: string,
    emit: (e: AgentEvent) => void,
  ): Promise<boolean> {
    const answer = (name: string, ok: boolean, payload: unknown) =>
      this.conversations.append(
        actor,
        conversationId,
        'tool',
        { callId: call.id, ok, text: clip(JSON.stringify(payload), TOOL_RESULT_CHARS) },
        name,
      );
    const target = resolveCall(call.name, call.arguments);
    if (target.kind === 'invalid') {
      await answer('call_tool', false, {
        error: 'VALIDATION',
        message: 'call_tool needs "name" and "args"',
      });
      emit({ type: 'tool_result', name: 'call_tool', ok: false, code: 'VALIDATION' });
      return false;
    }
    if (target.kind === 'find') {
      const found = findTools(permitted, target.args);
      emit({ type: 'tool_call', name: 'find_tools', args: call.arguments });
      await answer(
        'find_tools',
        found.ok,
        found.ok
          ? // the note first: a long answer is clipped at the end
            { ...(found.note ? { note: found.note } : {}), tools: found.tools }
          : { error: found.message },
      );
      emit({ type: 'tool_result', name: 'find_tools', ok: found.ok });
      return false;
    }
    const args = (target.args ?? {}) as Record<string, unknown>;
    emit({ type: 'tool_call', name: target.name, args });
    const def = byName.get(target.name);
    if (!def) {
      // unknown, or a tool this user may not use: indistinguishable for the model
      await answer(target.name, false, {
        error: 'NOT_AVAILABLE',
        message: 'No such tool for this user. Use find_tools.',
      });
      emit({ type: 'tool_result', name: target.name, ok: false, code: 'NOT_AVAILABLE' });
      return false;
    }
    if (def.kind === 'write') {
      const other = unrequestedKinds(def.name, userText);
      if (other.length > 0) {
        await answer(def.name, false, {
          error: 'NOT_REQUESTED',
          message:
            `${def.name} acts on a ${other.join(' ')}, which the user did not ask for. Do not offer it. Tell the ` +
            'user plainly that they cannot do what they asked with their role.',
        });
        emit({ type: 'tool_result', name: def.name, ok: false, code: 'NOT_REQUESTED' });
        return false;
      }
      const parsed = def.input.safeParse(args);
      if (!parsed.success) {
        await answer(def.name, false, {
          error: 'VALIDATION',
          message: clip(parsed.error.message, 1500),
        });
        emit({ type: 'tool_result', name: def.name, ok: false, code: 'VALIDATION' });
        return false;
      }
      const action = await this.actions.create(
        actor,
        conversationId,
        def.name,
        args,
        actionSummary(def.name, def.description, args),
      );
      await answer(def.name, true, {
        status: 'awaiting_user_confirmation',
        actionId: action.id,
        note: 'Not executed. The user sees an action card and decides.',
      });
      emit({ type: 'action_pending', action });
      return true;
    }
    // A tool that throws (a bug, not a refusal) must not end the whole turn: the model gets an error answer.
    const result = await this.runner
      .run(actor, def.name, args, { channel: 'assistant' })
      .catch((error: unknown): { ok: false; code: string; message: string } => {
        this.logger.error(
          `tool ${def.name} threw: ${error instanceof Error ? error.name : 'error'}`,
        );
        return {
          ok: false,
          code: 'TOOL_ERROR',
          message: 'The tool failed. Tell the user it is not available right now.',
        };
      });
    await answer(
      def.name,
      result.ok,
      result.ok
        ? { data: result.data, ...(result.truncated ? { truncated: true } : {}) }
        : { error: result.code, message: result.message },
    );
    emit({
      type: 'tool_result',
      name: def.name,
      ok: result.ok,
      ...(result.ok ? {} : { code: result.code }),
    });
    return false;
  }

  /** After a confirm or reject: one short model line (no tools), stored as an assistant message. Never throws. */
  async followUp(
    actor: Actor,
    conversationId: string,
    locale: AgentLocale,
    fallback: string,
  ): Promise<string> {
    try {
      const stored = await this.conversations.tenant(actor, (tx) =>
        this.conversations.messages(tx, actor, conversationId),
      );
      // the history holds tool calls, so the tools are offered again (any call the model makes here is ignored)
      const tools = modelTools(await this.runner.list(actor));
      const res = await this.complete({
        orgId: actor.organizationId,
        actorId: actor.userId,
        purpose: 'assistant.agent.follow_up',
        tools,
        messages: [
          {
            role: 'system',
            content: `${systemPrompt(locale, {}, new Date().toISOString().slice(0, 10))}\nIn one short sentence, tell the user the outcome of the action that was just decided.`,
          },
          ...historyFor(stored),
        ],
        maxTokens: 120,
        temperature: 0,
        correlationId: actor.correlationId ?? null,
      });
      // the model may answer with a tool call instead of text: the fixed line is used then
      return await this.say(actor, conversationId, res.content?.trim() || fallback);
    } catch {
      return await this.say(actor, conversationId, fallback).catch(() => fallback);
    }
  }

  /** Stores an assistant line in the conversation and returns it. */
  async say(actor: Actor, conversationId: string, line: string): Promise<string> {
    await this.conversations.append(actor, conversationId, 'assistant', { text: line });
    return line;
  }
}
