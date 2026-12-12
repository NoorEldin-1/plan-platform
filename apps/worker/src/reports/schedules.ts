import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@plan/database';
import {
  dayInZone,
  nextRunAfter,
  resolveWindow,
  WINDOWS,
  type Cadence,
  type ReportParams,
  type ReportWindow,
} from '@plan/reports';
import { exportKey, type ObjectStore } from '@plan/storage';
import { describeError, type Logger } from '../logger.js';
import { inTenant } from '../tenant.js';
import { EXPORT_TTL_MS, generateReportFile } from './generate.js';

export interface ReportSchedulesOptions {
  intervalMs: number;
  batchSize: number;
}

export interface ReportSchedulesDeps {
  db: PrismaClient;
  /** Absent: schedules still run, but every recipient is recorded as failed (storage unavailable). */
  store: ObjectStore | undefined;
  logger: Logger;
  options: ReportSchedulesOptions;
  clock?: () => Date;
}

export interface SchedulesTickResult {
  due: number;
  ran: number;
  delivered: number;
  denied: number;
  failed: number;
  skipped: number;
}

interface DueRow {
  organization_id: string;
  schedule_id: string;
}

interface Claimed {
  runAt: Date;
  type: string;
  params: Record<string, unknown>;
  timeZone: string;
  today: string;
  recipients: { id: string; runId: string }[];
}

/**
 * Runs scheduled reports. For each due schedule the run is CLAIMED atomically (the schedule row is locked, its next
 * run advanced and every recipient written to the run ledger as `pending`), so any number of workers produce each
 * run once. Each recipient is then settled in their own transaction, and THEIR access is re-evaluated at that
 * moment: a recipient who lost access (membership gone, `report.export` revoked, filtered project no longer visible)
 * is recorded as `denied` and receives no file and no data. A run that dies half way leaves its recipients `pending`
 * in the ledger (at-most-once; never a duplicate delivery).
 */
export class ReportSchedulesJob {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopping = false;
  private current: Promise<void> = Promise.resolve();
  private wake: (() => void) | undefined;
  private consecutiveFailures = 0;

  constructor(private readonly deps: ReportSchedulesDeps) {}

  async tick(): Promise<SchedulesTickResult> {
    const { db, logger, options } = this.deps;
    const now = (this.deps.clock ?? (() => new Date()))();
    const result: SchedulesTickResult = {
      due: 0,
      ran: 0,
      delivered: 0,
      denied: 0,
      failed: 0,
      skipped: 0,
    };
    const due = await db.$queryRaw<DueRow[]>`
      SELECT "organization_id", "schedule_id"
        FROM plan_report_schedules_due(${now}::timestamptz, ${options.batchSize}::int)`;
    result.due = due.length;
    for (const row of due) {
      const ref = { organizationId: row.organization_id, scheduleId: row.schedule_id };
      try {
        const claimed = await this.claim(row.organization_id, row.schedule_id, now);
        if (!claimed) {
          result.skipped += 1;
          continue;
        }
        result.ran += 1;
        for (const recipient of claimed.recipients) {
          const outcome = await this.settle(
            row.organization_id,
            row.schedule_id,
            claimed,
            recipient,
            now,
          );
          result[outcome] += 1;
        }
        logger.info('scheduled report ran', { ...ref, recipients: claimed.recipients.length });
      } catch (error) {
        result.failed += 1;
        logger.error('scheduled report failed', { ...ref, error: describeError(error) });
      }
    }
    return result;
  }

  private claim(organizationId: string, scheduleId: string, now: Date): Promise<Claimed | null> {
    return inTenant(this.deps.db, organizationId, async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT id::text AS id FROM report_schedules
         WHERE organization_id = ${organizationId}::uuid AND id = ${scheduleId}::uuid
           AND active AND next_run_at <= ${now}::timestamptz
           FOR UPDATE SKIP LOCKED`);
      if (locked.length === 0) return null; // another worker has it, or it was just run / paused
      const s = await tx.reportSchedule.findFirstOrThrow({
        where: { id: scheduleId, organizationId },
      });
      const org = await tx.organization.findFirstOrThrow({
        where: { id: organizationId },
        select: { timeZone: true },
      });
      const recipients = await tx.reportScheduleRecipient.findMany({
        where: { organizationId, scheduleId },
        select: { membershipId: true },
        orderBy: { membershipId: 'asc' },
      });
      const timing = {
        cadence: s.cadence as Cadence,
        hour: s.hour,
        weekday: s.weekday,
        dayOfMonth: s.dayOfMonth,
      };
      // Skipped runs are not replayed after an outage: one run, then the next regular instant.
      await tx.reportSchedule.update({
        where: { id: s.id },
        data: { lastRunAt: now, nextRunAt: nextRunAfter(now, timing, org.timeZone) },
      });
      const ids = recipients.map(() => randomUUID());
      if (recipients.length > 0) {
        await tx.reportScheduleRun.createMany({
          data: recipients.map((r, i) => ({
            id: ids[i]!,
            organizationId,
            scheduleId,
            recipientMembershipId: r.membershipId,
            runAt: s.nextRunAt,
            outcome: 'pending',
          })),
          skipDuplicates: true,
        });
      }
      return {
        runAt: s.nextRunAt,
        type: s.reportType,
        params: s.params as Record<string, unknown>,
        timeZone: org.timeZone,
        today: dayInZone(now, org.timeZone),
        recipients: recipients.map((r, i) => ({ id: r.membershipId, runId: ids[i]! })),
      };
    });
  }

  private async settle(
    organizationId: string,
    scheduleId: string,
    run: Claimed,
    recipient: { id: string; runId: string },
    now: Date,
  ): Promise<'delivered' | 'denied' | 'failed'> {
    const { db, store, logger } = this.deps;
    const record = (outcome: string, reason: string | null, exportJobId?: string) =>
      inTenant(db, organizationId, (tx) =>
        tx.reportScheduleRun.updateMany({
          where: {
            organizationId,
            scheduleId,
            recipientMembershipId: recipient.id,
            runAt: run.runAt,
            outcome: 'pending',
          },
          data: { outcome, reason, ...(exportJobId ? { exportJobId } : {}) },
        }),
      );
    try {
      const window = WINDOWS.find((w) => w === run.params.window) as ReportWindow | undefined;
      if (!window) {
        await record('failed', 'invalid_window');
        return 'failed';
      }
      const { window: _w, ...filters } = run.params;
      const params: ReportParams = {
        ...(filters as ReportParams),
        ...resolveWindow(window, run.today),
      };
      const generated = await inTenant(db, organizationId, (tx) =>
        generateReportFile(tx, organizationId, recipient.id, run.type, params, now),
      );
      if (generated.kind === 'denied') {
        await record('denied', generated.reason);
        logger.warn('scheduled report withheld', {
          organizationId,
          scheduleId,
          reason: generated.reason,
        });
        return 'denied';
      }
      if (!store) {
        await record('failed', 'storage_unavailable');
        return 'failed';
      }
      const jobId = randomUUID();
      const key = exportKey(organizationId, jobId);
      await store.put(key, generated.csv, 'text/csv; charset=utf-8');
      await inTenant(db, organizationId, async (tx) => {
        await tx.exportJob.create({
          data: {
            id: jobId,
            organizationId,
            requestedByMembershipId: recipient.id,
            reportType: run.type,
            format: 'csv',
            params: { ...params } as Prisma.InputJsonObject,
            status: 'completed',
            scopeProjectIds: generated.result.scopeProjectIds,
            rowCount: generated.result.rowCount,
            sizeBytes: BigInt(generated.csv.byteLength),
            sha256: createHash('sha256').update(generated.csv).digest('hex'),
            storageKey: key,
            fileName: generated.fileName,
            scheduleId,
            attempts: 1,
            startedAt: now,
            completedAt: now,
            expiresAt: new Date(now.getTime() + EXPORT_TTL_MS),
          },
        });
        await tx.reportScheduleRun.updateMany({
          where: {
            organizationId,
            scheduleId,
            recipientMembershipId: recipient.id,
            runAt: run.runAt,
            outcome: 'pending',
          },
          data: { outcome: 'delivered', reason: null, exportJobId: jobId },
        });
      });
      return 'delivered';
    } catch (error) {
      logger.error('scheduled report recipient failed', {
        organizationId,
        scheduleId,
        error: describeError(error),
      });
      await record('failed', 'generation_failed').catch(() => undefined);
      return 'failed';
    }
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
        if (r.due >= options.batchSize && r.ran > 0) delay = 0;
      } catch (error) {
        this.consecutiveFailures += 1;
        delay = Math.min(60_000, options.intervalMs * 2 ** Math.min(this.consecutiveFailures, 5));
        logger.error('report schedule scan failed', {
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
