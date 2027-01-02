import { Injectable } from '@nestjs/common';
import { type Prisma, type Tx } from '@plan/database';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { notFound } from '../organizations/errors.js';
import { actionExpired, actionNotPending } from './ai-agent.schemas.js';
import { ConversationsService } from './conversations.service.js';
import { resultOutline, ToolRunner, type ToolResult } from '../agent-tools/index.js';

/** How long a prepared write can be confirmed. */
export const ACTION_TTL_MS = 15 * 60 * 1000;
/** A `running` action this long after its expiry was interrupted (process crash between claim and settle). */
const STUCK_GRACE_MS = 5 * 60 * 1000;

export type ActionStatus = 'pending' | 'running' | 'confirmed' | 'rejected' | 'expired' | 'failed';

export interface PendingActionDto {
  id: string;
  conversationId: string;
  tool: string;
  args: Record<string, unknown>;
  summary: string;
  status: ActionStatus;
  result: unknown;
  expiresAt: string;
  createdAt: string;
  decidedAt: string | null;
}

type Row = Awaited<ReturnType<Tx['aiPendingAction']['findFirstOrThrow']>>;

export function toActionDto(row: Row, now = new Date()): PendingActionDto {
  const status =
    row.status === 'pending' && row.expiresAt <= now ? 'expired' : (row.status as ActionStatus);
  return {
    id: row.id,
    conversationId: row.conversationId,
    tool: row.tool,
    args: row.args as Record<string, unknown>,
    summary: row.summary,
    status,
    result: row.result ?? null,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
  };
}

/**
 * Writes the assistant prepared. Nothing is written to the domain until the owner confirms: confirm claims the
 * action exactly once (pending -> running), runs it through the shared ToolRunner with the user's own permissions
 * (channel `assistant`), and settles it. Double confirm is 409, after expiry 410, someone else's action 404.
 */
@Injectable()
export class PendingActionsService {
  constructor(
    private readonly conversations: ConversationsService,
    private readonly runner: ToolRunner,
  ) {}

  async create(
    actor: Actor,
    conversationId: string,
    tool: string,
    args: Record<string, unknown>,
    summary: string,
    now = new Date(),
  ): Promise<PendingActionDto> {
    const row = await this.conversations.tenant(actor, (tx) =>
      tx.aiPendingAction.create({
        data: {
          organizationId: actor.organizationId,
          conversationId,
          userId: actor.userId,
          tool,
          args: args as Prisma.InputJsonValue,
          summary,
          expiresAt: new Date(now.getTime() + ACTION_TTL_MS),
          createdAt: now,
        },
      }),
    );
    return toActionDto(row, now);
  }

  async forConversation(actor: Actor, conversationId: string): Promise<PendingActionDto[]> {
    const rows = await this.conversations.tenant(actor, (tx) =>
      tx.aiPendingAction.findMany({
        where: { organizationId: actor.organizationId, userId: actor.userId, conversationId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 200,
      }),
    );
    return rows.map((r) => toActionDto(r));
  }

  private async load(tx: Tx, actor: Actor, id: string): Promise<Row> {
    const row = await tx.aiPendingAction.findFirst({
      where: { id, organizationId: actor.organizationId, userId: actor.userId },
    });
    if (!row) throw notFound('Action');
    return row;
  }

  /** Claims the action (pending -> running) or explains why not (404 / 409 / 410). */
  private async claim(actor: Actor, id: string, now: Date): Promise<Row> {
    const outcome = await this.conversations.tenant(actor, async (tx) => {
      const row = await this.load(tx, actor, id);
      if (row.status === 'running' && row.expiresAt.getTime() + STUCK_GRACE_MS <= now.getTime()) {
        await tx.aiPendingAction.updateMany({
          where: { id, organizationId: actor.organizationId, status: 'running' },
          data: { status: 'failed', decidedAt: now, result: { error: 'INTERRUPTED' } },
        });
        return 'not_pending' as const;
      }
      if (row.status !== 'pending') return 'not_pending' as const;
      if (row.expiresAt <= now) {
        await tx.aiPendingAction.updateMany({
          where: { id, organizationId: actor.organizationId, status: 'pending' },
          data: { status: 'expired', decidedAt: now },
        });
        return 'expired' as const;
      }
      const claimed = await tx.aiPendingAction.updateMany({
        where: { id, organizationId: actor.organizationId, status: 'pending' },
        data: { status: 'running' },
      });
      return claimed.count === 1 ? row : ('not_pending' as const);
    });
    if (outcome === 'expired') throw actionExpired();
    if (outcome === 'not_pending') throw actionNotPending();
    return outcome;
  }

  async confirm(
    actor: Actor,
    id: string,
    opts: { mfa?: boolean } = {},
    now = new Date(),
  ): Promise<{ action: PendingActionDto; run: ToolResult }> {
    const row = await this.claim(actor, id, now);
    let run: ToolResult;
    try {
      run = await this.runner.run(actor, row.tool, row.args, {
        channel: 'assistant',
        mfa: opts.mfa === true,
      });
    } catch {
      run = { ok: false, code: 'CONFLICT', message: 'The action could not be completed' };
    }
    const settled = await this.conversations.tenant(actor, async (tx) => {
      await tx.aiPendingAction.updateMany({
        where: { id, organizationId: actor.organizationId, status: 'running' },
        data: {
          status: run.ok ? 'confirmed' : 'failed',
          decidedAt: new Date(),
          result: (run.ok
            ? { data: resultOutline(run.data) } // never what the tool answered: it may hold anything
            : { error: run.code, message: run.message }) as Prisma.InputJsonValue,
        },
      });
      await recordChange(tx, actor, {
        operation: 'ai.agent.action',
        resourceType: 'ai_pending_action',
        resourceId: id,
        summary: {
          tool: row.tool,
          status: run.ok ? 'confirmed' : 'failed',
          ...(run.ok ? {} : { error: run.code }),
        },
      });
      return tx.aiPendingAction.findFirstOrThrow({ where: { id } });
    });
    return { action: toActionDto(settled), run };
  }

  async reject(actor: Actor, id: string, now = new Date()): Promise<PendingActionDto> {
    const row = await this.conversations.tenant(actor, async (tx) => {
      const current = await this.load(tx, actor, id);
      if (current.status !== 'pending') return 'not_pending' as const;
      const done = await tx.aiPendingAction.updateMany({
        where: { id, organizationId: actor.organizationId, status: 'pending' },
        data: { status: current.expiresAt <= now ? 'expired' : 'rejected', decidedAt: now },
      });
      if (done.count !== 1) return 'not_pending' as const;
      return tx.aiPendingAction.findFirstOrThrow({ where: { id } });
    });
    if (row === 'not_pending') throw actionNotPending();
    return toActionDto(row, now);
  }
}
