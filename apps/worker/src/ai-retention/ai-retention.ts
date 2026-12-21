import { setTenantContext, type PrismaClient } from '@plan/database';
import { describeError, type Logger } from '../logger.js';
import { inTenant } from '../tenant.js';

export interface AiRetentionOptions {
  /** Pause between scans. */
  intervalMs: number;
  /** Organizations handled per scan (the discovery function caps it at 500). */
  batchSize: number;
  /** A reservation still pending after this long was abandoned by a crashed process (60-86400). */
  pendingSeconds: number;
}

export interface AiRetentionDeps {
  db: PrismaClient;
  logger: Logger;
  options: AiRetentionOptions;
  clock?: () => Date;
}

export interface AiRetentionTickResult {
  organizations: number;
  purged: number;
  /** Proposals whose payload (model output) was emptied. */
  proposals: number;
  abandoned: number;
  /** Idle assistant conversations deleted (with their messages and prepared actions). */
  conversations: number;
  failed: number;
}

const DEFAULT_RETENTION_DAYS = 30;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/**
 * AI retention (task 4.3): removes stored prompts and outputs once they are older than the tenant's
 * `ai_policies.retention_days` (default 30; the ledger metadata and the audit rows are kept), empties the payload of
 * decided or expired AI proposals on the same schedule (task 4.4: it is model output; 0 = right away), and closes usage
 * reservations abandoned by a crashed process (closed as `abandoned`; they keep counting their reserved
 * estimate against the budget, since the provider may have answered).
 *
 * Discovery (`plan_ai_retention_due`) is a read-only cross-tenant scan returning organization ids only; each tenant is
 * then handled in its own transaction under RLS with column-level privileges (the worker can null the content but
 * never read it). Idempotent, safe with any number of workers.
 */
export class AiRetentionJob {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopping = false;
  private current: Promise<void> = Promise.resolve();
  private wake: (() => void) | undefined;
  private consecutiveFailures = 0;

  constructor(private readonly deps: AiRetentionDeps) {}

  async tick(): Promise<AiRetentionTickResult> {
    const { db, logger, options } = this.deps;
    const now = (this.deps.clock ?? (() => new Date()))();
    const result: AiRetentionTickResult = {
      organizations: 0,
      purged: 0,
      proposals: 0,
      abandoned: 0,
      conversations: 0,
      failed: 0,
    };
    const rows = await db.$queryRaw<{ organization_id: string }[]>`
      SELECT "organization_id"
        FROM plan_ai_retention_due(${now}::timestamptz, ${options.pendingSeconds}::int, ${options.batchSize}::int)`;
    result.organizations = rows.length;
    for (const row of rows) {
      const orgId = row.organization_id;
      try {
        const done = await inTenant(db, orgId, async (tx) => {
          const policy = await tx.aiPolicy.findFirst({
            where: { organizationId: orgId },
            select: { retentionDays: true },
          });
          const days = policy?.retentionDays ?? DEFAULT_RETENTION_DAYS;
          // a legal hold on a user keeps that user's prompts and outputs until it is released
          const held = await tx.legalHold.findMany({
            where: { organizationId: orgId, status: 'active', scope: 'user' },
            select: { userId: true },
          });
          const heldUsers = held.flatMap((h) => (h.userId ? [h.userId] : []));
          const purged = await tx.aiUsage.updateMany({
            where: {
              organizationId: orgId,
              outcome: 'success',
              contentPurgedAt: null,
              createdAt: { lt: new Date(now.getTime() - days * DAY_MS) },
              ...(heldUsers.length
                ? { OR: [{ actorUserId: null }, { actorUserId: { notIn: heldUsers } }] }
                : {}),
            },
            data: { prompt: null, output: null, contentPurgedAt: now },
          });
          const abandoned = await tx.aiUsage.updateMany({
            where: {
              organizationId: orgId,
              status: 'pending',
              createdAt: { lt: new Date(now.getTime() - options.pendingSeconds * 1000) },
            },
            data: {
              status: 'settled',
              outcome: 'abandoned',
              errorCode: 'abandoned',
              settledAt: now,
            },
          });
          // Proposals (model output): kept while they can still be decided; after that they follow the same retention
          // (0 = as soon as they are decided or have expired). The row stays as the audit trail, the payload is emptied.
          const cutoff = new Date(now.getTime() - days * DAY_MS);
          const proposals = await tx.aiProposal.updateMany({
            where: {
              organizationId: orgId,
              payloadPurgedAt: null,
              OR: [
                {
                  status: { in: ['applied', 'rejected', 'failed'] },
                  decidedAt: { lt: cutoff },
                },
                { status: { in: ['pending', 'applying'] }, expiresAt: { lt: cutoff } },
              ],
            },
            data: { payload: {}, payloadPurgedAt: now },
          });
          return {
            purged: purged.count,
            proposals: proposals.count,
            abandoned: abandoned.count,
            cutoff,
            heldUsers,
          };
        });
        const conversations = await this.purgeConversations(
          orgId,
          now,
          done.cutoff,
          done.heldUsers,
        );
        result.purged += done.purged;
        result.proposals += done.proposals;
        result.abandoned += done.abandoned;
        result.conversations += conversations;
        if (done.purged || done.proposals || done.abandoned || conversations)
          logger.info('ai retention applied', {
            organizationId: orgId,
            purged: done.purged,
            proposals: done.proposals,
            abandoned: done.abandoned,
            conversations,
          });
      } catch (error) {
        result.failed += 1;
        logger.error('ai retention failed', { organizationId: orgId, error: describeError(error) });
      }
    }
    return result;
  }

  /**
   * Plan Assistant conversations: deleted whole (prepared actions, messages, the thread) once idle past the retention,
   * never before one hour idle (retention 0 must not cut a conversation in progress). They are private to their user
   * (RLS on organization AND user), so the owners come from a discovery function and each is handled in its own
   * context. Users under a legal hold keep theirs.
   */
  private async purgeConversations(
    orgId: string,
    now: Date,
    cutoff: Date,
    heldUsers: readonly string[],
  ): Promise<number> {
    const { db } = this.deps;
    const owners = await db.$queryRaw<{ user_id: string }[]>`
      SELECT "user_id" FROM plan_ai_conversation_owners_due(${orgId}::uuid, ${now}::timestamptz)`;
    const idleCutoff = new Date(Math.min(cutoff.getTime(), now.getTime() - HOUR_MS));
    let deleted = 0;
    for (const { user_id: userId } of owners) {
      if (heldUsers.includes(userId)) continue;
      deleted += await db.$transaction(
        async (tx) => {
          await setTenantContext(tx, { orgId, userId });
          const idle = await tx.aiConversation.findMany({
            where: { organizationId: orgId, userId, updatedAt: { lt: idleCutoff } },
            select: { id: true },
            take: 500,
          });
          const ids = idle.map((c) => c.id);
          if (ids.length === 0) return 0;
          const inIds = { organizationId: orgId, userId, conversationId: { in: ids } };
          await tx.aiPendingAction.deleteMany({ where: inIds });
          await tx.aiConversationMessage.deleteMany({ where: inIds });
          await tx.aiConversation.deleteMany({
            where: { organizationId: orgId, userId, id: { in: ids } },
          });
          return ids.length;
        },
        { timeout: 15_000, maxWait: 5_000 },
      );
    }
    return deleted;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    this.current = this.loop();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.wake?.();
    await this.current;
    this.running = false;
  }

  private async loop(): Promise<void> {
    const { logger, options } = this.deps;
    while (!this.stopping) {
      let delay = options.intervalMs;
      try {
        const r = await this.tick();
        this.consecutiveFailures = 0;
        if (r.organizations >= options.batchSize && r.failed === 0) delay = 0; // more is waiting
      } catch (error) {
        this.consecutiveFailures += 1;
        delay = Math.min(600_000, options.intervalMs * 2 ** Math.min(this.consecutiveFailures, 5));
        logger.error('ai retention scan failed', { error: describeError(error), retryInMs: delay });
      }
      if (this.stopping) break;
      if (delay > 0) {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
          this.timer = setTimeout(resolve, delay);
        });
        this.wake = undefined;
      }
    }
  }
}
