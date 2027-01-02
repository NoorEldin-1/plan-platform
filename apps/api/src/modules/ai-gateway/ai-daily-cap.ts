import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient } from '@plan/database';
import { DB } from '../../database/database.module.js';
import { AI_ERROR } from './ai-gateway.errors.js';

/** A per-person daily cap from the environment: a whole number from 1 to 10000, otherwise the default. */
export function dailyCapFrom(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n <= 10_000 ? n : fallback;
}

/** AI requests one person may make per UTC day outside the assistant chat (`AI_ASSIST_DAILY_CAP`, default 100). */
export const assistDailyCap = (env: Record<string, string | undefined> = process.env): number =>
  dailyCapFrom(env.AI_ASSIST_DAILY_CAP, 100);

/** The assistant chat has its own cap, in messages (`AI_AGENT_DAILY_MESSAGE_CAP`). */
const CHAT_PURPOSE = 'assistant.agent';

export const assistDailyCapReached = (cap: number): HttpException =>
  new HttpException(
    {
      code: AI_ERROR.DAILY_CAP,
      message: `You reached today's limit of ${cap} AI requests`,
      details: { cap },
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );

/**
 * The daily cap of one person, counted from the usage ledger, so the web, the phone and MCP clients share it.
 * Checked in front of every model answer that a person asked for; background work (no user) has only the budget.
 */
@Injectable()
export class AiDailyCap {
  private readonly cap = assistDailyCap();

  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  async check(
    req: { orgId: string; actorId: string | null; purpose: string },
    now = new Date(),
  ): Promise<void> {
    const { orgId, actorId } = req;
    if (!actorId || req.purpose.startsWith(CHAT_PURPOSE)) return;
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const used = await withTenant(
      orgId,
      actorId,
      (tx) =>
        tx.aiUsage.count({
          where: {
            organizationId: orgId,
            actorUserId: actorId,
            kind: 'chat',
            createdAt: { gte: start },
            NOT: { purpose: { startsWith: CHAT_PURPOSE } },
          },
        }),
      { db: this.db },
    );
    if (used >= this.cap) throw assistDailyCapReached(this.cap);
  }
}
