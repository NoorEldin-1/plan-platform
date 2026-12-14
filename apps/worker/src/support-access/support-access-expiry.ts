import type { PrismaClient } from '@plan/database';
import { describeError, type Logger } from '../logger.js';

export interface SupportAccessExpiryOptions {
  /** Pause between scans. */
  intervalMs: number;
  /** Grants closed per call (the database function caps it at 500). */
  batchSize: number;
}

export interface SupportAccessExpiryDeps {
  db: PrismaClient;
  logger: Logger;
  options: SupportAccessExpiryOptions;
  clock?: () => Date;
}

/**
 * Support-access auto-expiry (task 4.8a): closes grants whose time is up (status `expired`) and writes the
 * `support_access.expired` audit row in the same transaction, through the `plan_support_access_expire` SECURITY
 * DEFINER function (the worker holds no privilege on the table itself). The API already refuses an expired grant on
 * the very next request; this job makes the state and the audit trail say so. Idempotent, safe with any number of
 * workers.
 */
export class SupportAccessExpiryJob {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopping = false;
  private current: Promise<void> = Promise.resolve();
  private wake: (() => void) | undefined;
  private consecutiveFailures = 0;

  constructor(private readonly deps: SupportAccessExpiryDeps) {}

  /** Returns the number of grants closed. */
  async tick(): Promise<number> {
    const { db, logger, options } = this.deps;
    const now = (this.deps.clock ?? (() => new Date()))();
    const rows = await db.$queryRaw<{ expired: number }[]>`
      SELECT plan_support_access_expire(${now}::timestamptz, ${options.batchSize}::int) AS "expired"`;
    const expired = Number(rows[0]?.expired ?? 0);
    if (expired > 0) logger.info('support access grants expired', { expired });
    return expired;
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
        const expired = await this.tick();
        this.consecutiveFailures = 0;
        if (expired >= options.batchSize) delay = 0; // more is waiting
      } catch (error) {
        this.consecutiveFailures += 1;
        delay = Math.min(600_000, options.intervalMs * 2 ** Math.min(this.consecutiveFailures, 5));
        logger.error('support access expiry failed', {
          error: describeError(error),
          retryInMs: delay,
        });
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
