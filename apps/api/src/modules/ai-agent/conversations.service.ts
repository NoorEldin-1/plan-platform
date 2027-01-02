import { Inject, Injectable } from '@nestjs/common';
import type { ChatMessage, ToolCall } from '@plan/ai-sdk';
import { withTenant, type Prisma, type PrismaClient, type Tx } from '@plan/database';
import { DB } from '../../database/database.module.js';
import { resultOutline } from '../agent-tools/index.js';
import type { Actor } from '../organizations/actor.js';
import { notFound } from '../organizations/errors.js';

/** Messages of the thread sent to the model (most recent). */
export const HISTORY_MESSAGES = 20;
/** Rough character cap of that history (about 6k tokens). */
export const HISTORY_CHARS = 24_000;
const LIST_LIMIT = 30;

/** Stored message content, by role. */
export type StoredContent =
  | { text: string }
  | { text: string | null; toolCalls?: ToolCall[] }
  | { callId: string; ok: boolean; text: string }
  | {
      kind: 'action';
      actionId: string;
      status: string;
      text: string;
      /** Ids, codes and states of the record it changed. */
      outline?: Record<string, string | number | boolean>;
      /** Why it failed. */
      code?: string;
    };

export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content: StoredContent;
  toolName: string | null;
  createdAt: Date;
}

export interface ConversationDto {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

/** What the UI shows of a message: text, or a tool chip (`used: get_project`), or an action note. */
export interface MessageDto {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  text: string | null;
  toolName: string | null;
  ok: boolean | null;
  actionId: string | null;
  createdAt: string;
}

const toConversation = (r: {
  id: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
}): ConversationDto => ({
  id: r.id,
  title: r.title,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

export function toMessageDto(m: StoredMessage): MessageDto {
  const c = m.content as Record<string, unknown>;
  const isTool = m.role === 'tool';
  return {
    id: m.id,
    role: m.role,
    // tool results are for the model; the UI shows the chip, not the raw data
    text: isTool
      ? c.kind === 'action'
        ? String(c.text)
        : null
      : ((c.text as string | null) ?? null),
    toolName: m.toolName,
    ok: isTool ? (c.kind === 'action' ? c.status === 'confirmed' : Boolean(c.ok)) : null,
    actionId: typeof c.actionId === 'string' ? c.actionId : null,
    createdAt: m.createdAt.toISOString(),
  };
}

/**
 * The outcome of a prepared action as the model sees it: a fixed line built from the tool, the state and the outline.
 * The stored text is never replayed (older rows quote the changed record), and it is never a system message: what
 * people wrote must not gain the authority of an instruction.
 */
function actionNote(toolName: string | null, c: Record<string, unknown>): string {
  const tool = toolName ?? 'the action';
  if (c.status === 'rejected') return `The user cancelled ${tool}. Nothing was changed.`;
  if (c.status !== 'confirmed') {
    const code = typeof c.code === 'string' && /^[A-Z_]{1,40}$/.test(c.code) ? ` (${c.code})` : '';
    return `The user confirmed ${tool}, but it failed${code}.`;
  }
  const outline = Object.entries(resultOutline(c.outline)).map(([k, v]) => `${k} ${v}`);
  return `The user confirmed ${tool} and it was done${outline.length ? ` (${outline.join(', ')})` : ''}.`;
}

/** Model history from stored messages: last N, starting at a user message, within the character cap. */
export function historyFor(messages: readonly StoredMessage[]): ChatMessage[] {
  let slice = messages.slice(-HISTORY_MESSAGES);
  const firstUser = slice.findIndex((m) => m.role === 'user');
  slice = firstUser === -1 ? [] : slice.slice(firstUser);
  const out = slice.map((m): ChatMessage => {
    const c = m.content as Record<string, unknown>;
    if (m.role === 'user') return { role: 'user', content: String(c.text ?? '') };
    if (m.role === 'assistant') {
      const calls = c.toolCalls as ToolCall[] | undefined;
      return {
        role: 'assistant',
        content: (c.text as string | null) ?? '',
        ...(calls?.length ? { toolCalls: calls } : {}),
      };
    }
    if (c.kind === 'action') return { role: 'assistant', content: actionNote(m.toolName, c) };
    return { role: 'tool', content: String(c.text ?? ''), toolCallId: String(c.callId) };
  });
  const size = (ms: ChatMessage[]) =>
    ms.reduce((s, m) => s + m.content.length + JSON.stringify(m.toolCalls ?? []).length, 0);
  let trimmed = out;
  while (size(trimmed) > HISTORY_CHARS) {
    const next = trimmed.findIndex((m, i) => i > 0 && m.role === 'user');
    if (next === -1) break; // the current turn alone: keep it (the gateway enforces the hard cap)
    trimmed = trimmed.slice(next);
  }
  return trimmed;
}

/** Conversations and their messages, always private to the acting user (RLS on org AND user). */
@Injectable()
export class ConversationsService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  tenant<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  async create(actor: Actor, title?: string): Promise<ConversationDto> {
    const row = await this.tenant(actor, (tx) =>
      tx.aiConversation.create({
        data: {
          organizationId: actor.organizationId,
          userId: actor.userId,
          title: title ?? 'New conversation',
        },
      }),
    );
    return toConversation(row);
  }

  async list(actor: Actor): Promise<ConversationDto[]> {
    const rows = await this.tenant(actor, (tx) =>
      tx.aiConversation.findMany({
        where: { organizationId: actor.organizationId, userId: actor.userId },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: LIST_LIMIT,
      }),
    );
    return rows.map(toConversation);
  }

  async require(tx: Tx, actor: Actor, id: string) {
    const row = await tx.aiConversation.findFirst({
      where: { id, organizationId: actor.organizationId, userId: actor.userId },
    });
    if (!row) throw notFound('Conversation');
    return row;
  }

  async messages(tx: Tx, actor: Actor, conversationId: string): Promise<StoredMessage[]> {
    const rows = await tx.aiConversationMessage.findMany({
      where: { organizationId: actor.organizationId, conversationId, userId: actor.userId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 500,
    });
    return rows.map((r) => ({
      id: r.id,
      role: r.role as StoredMessage['role'],
      content: r.content as unknown as StoredContent,
      toolName: r.toolName,
      createdAt: r.createdAt,
    }));
  }

  async detail(actor: Actor, id: string) {
    return this.tenant(actor, async (tx) => {
      const c = await this.require(tx, actor, id);
      const messages = await this.messages(tx, actor, id);
      return { conversation: toConversation(c), messages };
    });
  }

  /** Appends one message (and bumps the conversation, titling it after the first user message). */
  async append(
    actor: Actor,
    conversationId: string,
    role: StoredMessage['role'],
    content: StoredContent,
    toolName: string | null = null,
  ): Promise<StoredMessage> {
    return this.tenant(actor, async (tx) => {
      const row = await tx.aiConversationMessage.create({
        data: {
          organizationId: actor.organizationId,
          conversationId,
          userId: actor.userId,
          role,
          content: content as unknown as Prisma.InputJsonValue,
          toolName,
        },
      });
      const conv = await this.require(tx, actor, conversationId);
      const firstUser = role === 'user' && conv.title === 'New conversation';
      await tx.aiConversation.updateMany({
        where: { id: conversationId, organizationId: actor.organizationId, userId: actor.userId },
        data: {
          updatedAt: new Date(),
          ...(firstUser ? { title: (content as { text: string }).text.slice(0, 80) } : {}),
        },
      });
      return {
        id: row.id,
        role,
        content,
        toolName,
        createdAt: row.createdAt,
      };
    });
  }

  /** User messages this user sent since the start of the UTC day (the daily cap). */
  async sentToday(actor: Actor, now = new Date()): Promise<number> {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    return this.tenant(actor, (tx) =>
      tx.aiConversationMessage.count({
        where: {
          organizationId: actor.organizationId,
          userId: actor.userId,
          role: 'user',
          createdAt: { gte: start },
        },
      }),
    );
  }
}
