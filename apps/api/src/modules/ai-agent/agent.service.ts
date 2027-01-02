import { Injectable } from '@nestjs/common';
import type { Actor } from '../organizations/actor.js';
import { FeatureFlagsService, featureDisabled } from '../tenant-settings/index.js';
import { resultOutline } from '../agent-tools/index.js';
import { AgentLoop, type AgentEvent } from './agent-loop.js';
import { agentText, type AgentLocale } from './agent-prompt.js';
import { dailyCapReached, type SendMessageBody } from './ai-agent.schemas.js';
import {
  ConversationsService,
  toMessageDto,
  type ConversationDto,
  type MessageDto,
} from './conversations.service.js';
import { PendingActionsService, type PendingActionDto } from './pending-actions.service.js';

const DEFAULT_DAILY_CAP = 50;

/** Per-user daily message cap (`AI_AGENT_DAILY_MESSAGE_CAP`, default 50). */
export function dailyCap(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.AI_AGENT_DAILY_MESSAGE_CAP);
  return Number.isInteger(n) && n > 0 && n <= 10_000 ? n : DEFAULT_DAILY_CAP;
}

export interface ConversationDetailDto {
  conversation: ConversationDto;
  messages: MessageDto[];
  actions: PendingActionDto[];
}

export interface DecisionDto {
  action: PendingActionDto;
  /** The assistant's one-line follow-up, when the model answered. */
  followUp: string | null;
}

@Injectable()
export class AgentService {
  private readonly cap = dailyCap();

  constructor(
    private readonly conversations: ConversationsService,
    private readonly actions: PendingActionsService,
    private readonly loop: AgentLoop,
    private readonly flags: FeatureFlagsService,
  ) {}

  /** The assistant needs `ai` too (the gateway would refuse anyway; this answers before anything is stored). */
  private async requireAi(actor: Actor): Promise<void> {
    if (!(await this.flags.isEnabled(actor.organizationId, 'ai'))) throw featureDisabled('ai');
  }

  async createConversation(actor: Actor, title?: string): Promise<ConversationDto> {
    await this.requireAi(actor);
    return this.conversations.create(actor, title);
  }

  list(actor: Actor): Promise<ConversationDto[]> {
    return this.conversations.list(actor);
  }

  async detail(actor: Actor, id: string): Promise<ConversationDetailDto> {
    const { conversation, messages } = await this.conversations.detail(actor, id);
    return {
      conversation,
      messages: messages.map(toMessageDto),
      actions: await this.actions.forConversation(actor, id),
    };
  }

  /**
   * Checks everything that can fail before the stream starts (404 conversation, 404 flag, 429 cap) so those are plain
   * HTTP errors; returns the turn to run while streaming.
   */
  async prepareTurn(
    actor: Actor,
    conversationId: string,
    body: SendMessageBody,
  ): Promise<(emit: (e: AgentEvent) => void) => Promise<void>> {
    await this.requireAi(actor);
    await this.conversations.tenant(actor, (tx) =>
      this.conversations.require(tx, actor, conversationId),
    );
    if ((await this.conversations.sentToday(actor)) >= this.cap) throw dailyCapReached(this.cap);
    // Saved before the stream starts: a client that goes away (closed tab, cut proxy) never loses its message, and
    // the turn below still runs to the end, so the answer is in the history when the person comes back.
    await this.conversations.append(actor, conversationId, 'user', { text: body.text });
    return (emit) =>
      this.loop.run(
        actor,
        { conversationId, text: body.text, locale: body.locale, context: body.context },
        emit,
      );
  }

  async confirm(actor: Actor, id: string, locale: AgentLocale): Promise<DecisionDto> {
    const { action, run } = await this.actions.confirm(actor, id);
    const t = agentText(locale);
    await this.conversations.append(
      actor,
      action.conversationId,
      'tool',
      {
        kind: 'action',
        actionId: action.id,
        status: action.status,
        text: run.ok ? t.confirmed(action.tool) : t.failed(action.tool, run.code),
        ...(run.ok ? { outline: resultOutline(run.data) } : { code: run.code }),
      },
      action.tool,
    );
    // A failed write gets a fixed, localized line (no model call); a done one asks the model, with a fixed fallback.
    const fallback = run.ok ? t.doneLine : t.failedLine(run.code);
    const followUp = run.ok
      ? await this.loop.followUp(actor, action.conversationId, locale, fallback)
      : await this.loop.say(actor, action.conversationId, fallback);
    return { action, followUp };
  }

  async reject(actor: Actor, id: string, locale: AgentLocale): Promise<DecisionDto> {
    const action = await this.actions.reject(actor, id);
    await this.conversations.append(
      actor,
      action.conversationId,
      'tool',
      {
        kind: 'action',
        actionId: action.id,
        status: action.status,
        text: agentText(locale).rejected(action.tool),
      },
      action.tool,
    );
    return { action, followUp: null };
  }
}
