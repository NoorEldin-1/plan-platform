import type { PrismaClient } from '@plan/database';
import { fireRequestTimers } from '@plan/workflow-engine/store';
import { describeError, type Logger } from '../logger.js';
import { inTenant } from '../tenant.js';

export interface ApprovalTimersOptions {
  /** Pause between scans. */
  intervalMs: number;
  /** Requests examined per scan (the discovery function caps it at 500). */
  batchSize: number;
}

export interface ApprovalTimersDeps {
  db: PrismaClient;
  logger: Logger;
  options: ApprovalTimersOptions;
  /** Injected by tests; the system clock otherwise. */
  clock?: () => Date;
}

export interface TimersTickResult {
  /** Requests the discovery function returned. */
  due: number;
  /** Requests where a reminder and / or an escalation actually fired in this run. */
  fired: number;
  reminders: number;
  escalations: number;
  /** Requests that another runner handled first (nothing left to fire when the lock was granted). */
  skipped: number;
  failed: number;
}

interface DueRow {
  organization_id: string;
  request_id: string;
}

/**
 * Fires approval reminders and escalations (spec: delegation and escalation, p.6).
 *
 * Idempotent and safe with any number of workers:
 *  - discovery (`plan_approval_timers_due`) is a read-only, cross-tenant scan that only returns requests with
 *    a timer that has not fired yet;
 *  - each request is then handled in its own tenant transaction that locks the request row FOR UPDATE and
 *    re-evaluates under the lock. A second worker blocks until the first commits, then finds the timer
 *    already fired (`reminded_at` / `escalated_at` set) and does nothing. Each timer therefore fires, and
 *    emits its outbox event, exactly once;
 *  - one request failing never stops the others, and the next scan retries it.
 */
export class ApprovalTimerJob {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopping = false;
  private current: Promise<void> = Promise.resolve();
  private wake: (() => void) | undefined;
  private consecutiveFailures = 0;

  constructor(private readonly deps: ApprovalTimersDeps) {}

  /** One scan. Public so tests and operators can drive it deterministically. */
  async tick(): Promise<TimersTickResult> {
    const { db, logger, options } = this.deps;
    const now = (this.deps.clock ?? (() => new Date()))();
    const result: TimersTickResult = {
      due: 0,
      fired: 0,
      reminders: 0,
      escalations: 0,
      skipped: 0,
      failed: 0,
    };
    const rows = await db.$queryRaw<DueRow[]>`
      SELECT "organization_id", "request_id"
        FROM plan_approval_timers_due(${now}::timestamptz, ${options.batchSize}::int)`;
    result.due = rows.length;

    for (const row of rows) {
      const ref = { organizationId: row.organization_id, requestId: row.request_id };
      try {
        const fired = await inTenant(db, row.organization_id, (tx) =>
          fireRequestTimers(tx, row.organization_id, row.request_id, {
            now,
            actor: { userId: null },
            writer: 'definer',
          }),
        );
        if (!fired.fired) {
          result.skipped += 1;
          continue;
        }
        result.fired += 1;
        result.reminders += fired.reminders;
        result.escalations += fired.escalations;
        logger.info('approval timers fired', {
          ...ref,
          reminders: fired.reminders,
          escalations: fired.escalations,
        });
      } catch (error) {
        result.failed += 1;
        logger.error('approval timers failed', { ...ref, error: describeError(error) });
      }
    }
    return result;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    this.current = this.loop();
  }

  /** Stops scanning and waits for the scan in flight. */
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
        if (r.due >= options.batchSize && r.fired > 0) delay = 0; // more is waiting
      } catch (error) {
        this.consecutiveFailures += 1;
        delay = Math.min(60_000, options.intervalMs * 2 ** Math.min(this.consecutiveFailures, 5));
        logger.error('approval timer scan failed', {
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
