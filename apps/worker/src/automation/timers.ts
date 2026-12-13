import type { PrismaClient } from '@plan/database';
import { nextCronTime, workflowDefinition } from '@plan/validation';
import { describeError, type Logger } from '../logger.js';
import type { WorkerFeatureFlags } from '../feature-flags.js';
import { inTenant } from '../tenant.js';

export interface AutomationTimersOptions {
  intervalMs: number;
  /** Workflows examined per scan (the discovery function caps it at 500). */
  batchSize: number;
}

export interface AutomationTimersDeps {
  db: PrismaClient;
  logger: Logger;
  options: AutomationTimersOptions;
  /** Injected by tests; the system clock otherwise. */
  clock?: () => Date;
  /**
   * Tenant feature flags (4.6a). An organization with `automation` off records no timer runs: its schedules still
   * advance (a missed slot is not fired later when the feature comes back on).
   */
  flags?: WorkerFeatureFlags;
}

export interface AutomationTimersTickResult {
  due: number;
  /** Runs recorded in this scan. */
  fired: number;
  /** Another scheduler fired the same instant first (or the workflow changed under the lock). */
  skipped: number;
  failed: number;
}

interface DueRow {
  organization_id: string;
  workflow_id: string;
}

/**
 * Timed triggers of workflow automation (cron schedules and one-shot times). The database is the source of truth:
 * `workflows.next_fire_at` says when a workflow is due. Each due workflow is handled in its own tenant transaction
 * that locks the row, records ONE run for that exact instant (idempotent on `timer:<instant>`), then advances
 * `next_fire_at` (cron) or clears it (one-shot). Missed instants while the worker was down fire once, not once per
 * missed slot. The run itself is executed by the API's automation runner.
 */
export class AutomationTimersJob {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopping = false;
  private current: Promise<void> = Promise.resolve();
  private wake: (() => void) | undefined;

  constructor(private readonly deps: AutomationTimersDeps) {}

  async tick(): Promise<AutomationTimersTickResult> {
    const { db, logger, options } = this.deps;
    const now = (this.deps.clock ?? (() => new Date()))();
    const result: AutomationTimersTickResult = { due: 0, fired: 0, skipped: 0, failed: 0 };
    const rows = await db.$queryRaw<DueRow[]>`
      SELECT "organization_id", "workflow_id"
        FROM plan_automation_timers_due(${now}::timestamptz, ${options.batchSize}::int)`;
    result.due = rows.length;
    for (const row of rows) {
      try {
        const off =
          this.deps.flags !== undefined &&
          !(await this.deps.flags.isEnabled(row.organization_id, 'automation'));
        const fired = await inTenant(db, row.organization_id, async (tx) => {
          const locked = await tx.$queryRaw<
            {
              next_fire_at: Date | null;
              current_version_id: string | null;
              run_as_membership_id: string | null;
              trigger_type: string | null;
            }[]
          >`
            SELECT next_fire_at, current_version_id, run_as_membership_id, trigger_type
              FROM workflows
             WHERE id = ${row.workflow_id}::uuid AND organization_id = ${row.organization_id}::uuid
               AND enabled AND archived_at IS NULL AND next_fire_at <= ${now}
             FOR UPDATE`;
          const w = locked[0];
          if (!w?.next_fire_at || !w.current_version_id || !w.run_as_membership_id) return false;
          const version = await tx.$queryRaw<{ definition: unknown }[]>`
            SELECT definition FROM workflow_versions
             WHERE id = ${w.current_version_id}::uuid AND organization_id = ${row.organization_id}::uuid`;
          const def = workflowDefinition.safeParse(version[0]?.definition);
          const instant = w.next_fire_at;
          const snapshot = JSON.stringify({
            eventType: 'timer.fired',
            occurredAt: instant.toISOString(),
            payload: { scheduledFor: instant.toISOString() },
          });
          const inserted = off
            ? 0
            : await tx.$executeRaw`
            INSERT INTO workflow_runs (organization_id, workflow_id, workflow_version_id, run_as_membership_id,
                                       trigger_type, trigger_key, trigger_snapshot)
            VALUES (${row.organization_id}::uuid, ${row.workflow_id}::uuid, ${w.current_version_id}::uuid,
                    ${w.run_as_membership_id}::uuid, ${w.trigger_type === 'at' ? 'at' : 'schedule'},
                    ${`timer:${instant.toISOString()}`}, ${snapshot}::jsonb)
            ON CONFLICT (workflow_id, trigger_key) DO NOTHING`;
          // Cron: the next instant after NOW (missed slots collapse into this one run). One-shot: done.
          const next =
            def.success && def.data.trigger.type === 'schedule'
              ? nextCronTime(def.data.trigger.cron, now)
              : null;
          await tx.$executeRaw`
            UPDATE workflows SET next_fire_at = ${next}::timestamptz
             WHERE id = ${row.workflow_id}::uuid AND organization_id = ${row.organization_id}::uuid`;
          return inserted > 0;
        });
        if (fired) result.fired += 1;
        else result.skipped += 1;
      } catch (error) {
        result.failed += 1;
        logger.error('automation timer failed', {
          organizationId: row.organization_id,
          workflowId: row.workflow_id,
          error: describeError(error),
        });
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
        if (r.due >= options.batchSize && r.fired > 0) delay = 0;
      } catch (error) {
        delay = Math.min(60_000, options.intervalMs * 2);
        logger.error('automation timer scan failed', { error: describeError(error) });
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
