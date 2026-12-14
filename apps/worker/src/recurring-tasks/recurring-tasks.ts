import type { PrismaClient } from '@plan/database';
import { localDateOf, nextOccurrence, recurrenceRule } from '@plan/validation';
import { describeError, type Logger } from '../logger.js';
import { inTenant } from '../tenant.js';

export interface RecurringTasksOptions {
  /** Pause between scans. */
  intervalMs: number;
  /** Recurring templates examined per scan (the discovery function caps it at 500). */
  batchSize: number;
  /** Occurrences handled for one template per scan; the rest wait for the next scan. */
  maxPerTemplate: number;
  /** An occurrence missed by longer than this (the worker was down) is recorded as skipped, not created late. */
  catchUpMs: number;
}

export interface RecurringTasksDeps {
  db: PrismaClient;
  logger: Logger;
  options: RecurringTasksOptions;
  /** Injected by tests; the system clock otherwise. */
  clock?: () => Date;
}

export interface RecurringTasksTickResult {
  due: number;
  created: number;
  skipped: number;
  /** The occurrence already existed (another runner got there first) or the template changed under the lock. */
  duplicates: number;
  failed: number;
}

interface DueRow {
  organization_id: string;
  template_id: string;
}

interface TemplateRow {
  recurrence_rule: unknown;
  recurrence_time_zone: string | null;
  next_occurrence_at: Date | null;
}

/**
 * Generates the tasks of recurring templates (the rule, its time zone and the next occurrence are stored on the
 * template). The database is the source of truth and the work is idempotent:
 *  - discovery (`plan_task_recurrence_due`) returns ids only, across tenants;
 *  - each occurrence runs in its own tenant transaction through `plan_generate_recurring_task`, which locks the
 *    template, checks that the occurrence it was told about is still the template's next one, records the occurrence
 *    under the unique (template, occurrence key) and only then creates the task. A retry, a second worker or a crash
 *    in the middle therefore never produces a second task for the same occurrence;
 *  - occurrences missed by more than `catchUpMs` are recorded as skipped instead of flooding the project after downtime.
 */
export class RecurringTasksJob {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopping = false;
  private current: Promise<void> = Promise.resolve();
  private wake: (() => void) | undefined;
  private consecutiveFailures = 0;

  constructor(private readonly deps: RecurringTasksDeps) {}

  async tick(): Promise<RecurringTasksTickResult> {
    const { db, logger, options } = this.deps;
    const now = (this.deps.clock ?? (() => new Date()))();
    const result: RecurringTasksTickResult = {
      due: 0,
      created: 0,
      skipped: 0,
      duplicates: 0,
      failed: 0,
    };
    const rows = await db.$queryRaw<DueRow[]>`
      SELECT "organization_id", "template_id"
        FROM plan_task_recurrence_due(${now}::timestamptz, ${options.batchSize}::int)`;
    result.due = rows.length;
    for (const row of rows) {
      try {
        for (let i = 0; i < options.maxPerTemplate; i++) {
          const outcome = await this.generateOne(row, now);
          if (outcome === 'created') result.created += 1;
          else if (outcome === 'skipped') result.skipped += 1;
          else if (outcome === 'duplicate') result.duplicates += 1;
          // stale / paused / none: nothing more to do for this template now
          if (outcome !== 'created' && outcome !== 'skipped' && outcome !== 'duplicate') break;
        }
      } catch (error) {
        result.failed += 1;
        logger.error('recurring task generation failed', {
          organizationId: row.organization_id,
          templateId: row.template_id,
          error: describeError(error),
        });
      }
    }
    return result;
  }

  /** One occurrence of one template; returns the function's outcome, or `none` when nothing is due any more. */
  private async generateOne(row: DueRow, now: Date): Promise<string> {
    const { db, options } = this.deps;
    return inTenant(db, row.organization_id, async (tx) => {
      const found = await tx.$queryRaw<TemplateRow[]>`
        SELECT recurrence_rule, recurrence_time_zone, next_occurrence_at
          FROM task_templates
         WHERE id = ${row.template_id}::uuid AND organization_id = ${row.organization_id}::uuid
           AND recurrence_enabled AND archived_at IS NULL AND next_occurrence_at <= ${now}`;
      const t = found[0];
      const rule = recurrenceRule.safeParse(t?.recurrence_rule);
      if (!t?.next_occurrence_at || !t.recurrence_time_zone || !rule.success) return 'none';
      const scheduled = t.next_occurrence_at;
      // The local date of the scheduled instant is the occurrence key; the rule then gives the following one.
      const key = localDateOf(scheduled, t.recurrence_time_zone);
      const next = nextOccurrence(rule.data, t.recurrence_time_zone, scheduled);
      const skip = now.getTime() - scheduled.getTime() > options.catchUpMs;
      const res = await tx.$queryRaw<{ outcome: string }[]>`
        SELECT plan_generate_recurring_task(
                 ${row.organization_id}::uuid, ${row.template_id}::uuid, ${scheduled}::timestamptz,
                 ${key}::text, ${next?.at ?? null}::timestamptz, ${skip}::boolean) AS outcome`;
      return res[0]?.outcome ?? 'none';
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
        const r = await this.tick();
        this.consecutiveFailures = 0;
        if (r.due >= options.batchSize && r.failed === 0) delay = 0; // more is waiting
      } catch (error) {
        this.consecutiveFailures += 1;
        delay = Math.min(600_000, options.intervalMs * 2 ** Math.min(this.consecutiveFailures, 5));
        logger.error('recurring task scan failed', {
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
