import type { PrismaClient } from '@plan/database';
import { finalKey, incomingKey, type ObjectStore } from '@plan/storage';
import { describeError, type Logger } from '../logger.js';
import { inTenant } from '../tenant.js';

export interface ChatRetentionOptions {
  /** Pause between scans. */
  intervalMs: number;
  /** Organizations handled per scan (the discovery function caps it at 500). */
  batchSize: number;
  /** Threads deleted in one transaction (1-1000). */
  threads: number;
}

export interface ChatRetentionDeps {
  db: PrismaClient;
  logger: Logger;
  options: ChatRetentionOptions;
  /** Absent: no file could ever be attached in this setup. */
  store?: Pick<ObjectStore, 'delete'> | undefined;
  clock?: () => Date;
}

export interface ChatRetentionTickResult {
  organizations: number;
  messages: number;
  files: number;
  failed: number;
}

/** One scan never keeps the worker busy with one organization for longer than this many transactions. */
const MAX_ROUNDS = 50;

/**
 * Deletes chat messages older than the organization's limit (`tenant_settings.chat_retention_days`; none by default),
 * with their history, reactions, mentions and files. The database function does the deletion and respects legal holds;
 * the worker never sees a message. Files leave the object store before the transaction commits: when that fails, the
 * rows stay too and the next scan tries again. Idempotent, safe with any number of workers.
 */
export class ChatRetentionJob {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopping = false;
  private current: Promise<void> = Promise.resolve();
  private wake: (() => void) | undefined;
  private consecutiveFailures = 0;

  constructor(private readonly deps: ChatRetentionDeps) {}

  async tick(): Promise<ChatRetentionTickResult> {
    const { db, logger, options } = this.deps;
    const now = (this.deps.clock ?? (() => new Date()))();
    const result: ChatRetentionTickResult = { organizations: 0, messages: 0, files: 0, failed: 0 };
    const rows = await db.$queryRaw<{ organization_id: string }[]>`
      SELECT "organization_id" FROM plan_chat_retention_due(${now}::timestamptz, ${options.batchSize}::int)`;
    result.organizations = rows.length;
    for (const { organization_id: organizationId } of rows) {
      if (this.stopping) break;
      const done = { messages: 0, files: 0 };
      try {
        for (let round = 0; round < MAX_ROUNDS && !this.stopping; round++) {
          const r = await this.purge(organizationId, now);
          done.messages += r.messages;
          done.files += r.files;
          if (r.threads < options.threads) break;
        }
      } catch (error) {
        result.failed += 1;
        logger.error('chat retention failed', { organizationId, error: describeError(error) });
      }
      result.messages += done.messages;
      result.files += done.files;
      if (done.messages) logger.info('chat retention applied', { organizationId, ...done });
    }
    return result;
  }

  private purge(
    organizationId: string,
    now: Date,
  ): Promise<{ threads: number; messages: number; files: number }> {
    const { db, store, options } = this.deps;
    return inTenant(db, organizationId, async (tx) => {
      const [r] = await tx.$queryRaw<
        { threads: number; messages: number; file_ids: string[] }[]
      >`SELECT "threads", "messages", "file_ids"
          FROM plan_chat_retention_purge(${organizationId}::uuid, ${now}::timestamptz, ${options.threads}::int)`;
      const files = r!.file_ids;
      if (files.length && !store) throw new Error('the object store is not configured');
      for (const id of files) {
        await store!.delete(finalKey(organizationId, id));
        await store!.delete(incomingKey(organizationId, id));
      }
      return { threads: r!.threads, messages: r!.messages, files: files.length };
    });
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
        await this.tick();
        this.consecutiveFailures = 0;
      } catch (error) {
        this.consecutiveFailures += 1;
        delay = Math.min(600_000, options.intervalMs * 2 ** Math.min(this.consecutiveFailures, 5));
        logger.error('chat retention scan failed', {
          error: describeError(error),
          retryInMs: delay,
        });
      }
      if (this.stopping) break;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
        this.timer = setTimeout(resolve, delay);
      });
      this.wake = undefined;
    }
  }
}
