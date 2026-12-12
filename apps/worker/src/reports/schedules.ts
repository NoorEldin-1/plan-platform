import { createHash, randomUUID } from 'node:crypto';
import { assertUuid, Prisma, setTenantContext, type PrismaClient, type Tx } from '@plan/database';
import { channelEnabled } from '@plan/notifications';
import {
  dayInZone,
  nextRunAfter,
  ReportError,
  resolveWindow,
  WINDOWS,
  type Cadence,
  type ReportParams,
  type ReportWindow,
} from '@plan/reports';
import { exportKey, type ObjectStore } from '@plan/storage';
import { backoffDelayMs } from '../backoff.js';
import { PermanentDeliveryError } from '../errors.js';
import { describeError, type Logger } from '../logger.js';
import { inTenant } from '../tenant.js';
import { EXPORT_TTL_MS, generateReportFile } from './generate.js';

export interface ReportSchedulesOptions {
  intervalMs: number;
  batchSize: number;
  /** A pending run not settled for this long is stale and is taken over (default 5 minutes). */
  leaseMs?: number;
}

/** How many times one run is tried in total: the first claim plus lease take-overs. */
export const MAX_RUN_ATTEMPTS = 3;
/** In-process tries for one recipient before the run is left for a lease take-over. */
const INLINE_TRIES = 3;
const DEFAULT_LEASE_MS = 5 * 60_000;
const RETRY_BACKOFF = { baseMs: 200, maxMs: 2_000 };

export interface ReportSchedulesDeps {
  db: PrismaClient;
  /** Absent: schedules still run, but every recipient is recorded as failed (storage unavailable). */
  store: ObjectStore | undefined;
  logger: Logger;
  options: ReportSchedulesOptions;
  clock?: () => Date;
  /** Test seams for the retry wait and jitter. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export interface SchedulesTickResult {
  due: number;
  ran: number;
  delivered: number;
  denied: number;
  failed: number;
  skipped: number;
  /** Stale pending runs taken over from a worker that died. */
  recovered: number;
  /** Recipients left pending after transient errors (a later lease take-over retries them). */
  retry: number;
}

interface DueRow {
  organization_id: string;
  schedule_id: string;
}

type Settled = 'delivered' | 'denied' | 'failed' | 'skipped' | 'retry';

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
      recovered: 0,
      retry: 0,
    };
    await this.recover(now, result);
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
            claimedAt: now,
            attempts: 1,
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

  /**
   * Takes over runs a dead worker left `pending`: the lease (claimed_at) is renewed atomically, so exactly one worker
   * wins each run; a run already tried MAX_RUN_ATTEMPTS times is abandoned (failed), never retried forever. Settling
   * is idempotent (a deterministic export id), so a run whose file was in fact delivered is only marked delivered.
   */
  private async recover(now: Date, result: SchedulesTickResult): Promise<void> {
    const { db, logger, options } = this.deps;
    const before = new Date(now.getTime() - (options.leaseMs ?? DEFAULT_LEASE_MS));
    const stale = await db.$queryRaw<{ organization_id: string; run_id: string }[]>`
      SELECT "organization_id", "run_id"
        FROM plan_report_runs_stale(${before}::timestamptz, ${options.batchSize}::int)`;
    for (const row of stale) {
      const ref = { organizationId: row.organization_id, runId: row.run_id };
      try {
        const taken = await inTenant(db, row.organization_id, async (tx) => {
          const won = await tx.reportScheduleRun.updateMany({
            where: {
              id: row.run_id,
              organizationId: row.organization_id,
              outcome: 'pending',
              claimedAt: { lt: before },
            },
            data: { claimedAt: now, attempts: { increment: 1 } },
          });
          if (won.count === 0) return null; // someone else took it, or it was settled meanwhile
          const run = await tx.reportScheduleRun.findFirstOrThrow({
            where: { id: row.run_id, organizationId: row.organization_id },
          });
          if (run.attempts > MAX_RUN_ATTEMPTS) {
            await tx.reportScheduleRun.updateMany({
              where: { id: run.id, organizationId: row.organization_id, outcome: 'pending' },
              data: { outcome: 'failed', reason: 'abandoned' },
            });
            return { abandoned: true as const };
          }
          const schedule = await tx.reportSchedule.findFirstOrThrow({
            where: { id: run.scheduleId, organizationId: row.organization_id },
          });
          const org = await tx.organization.findFirstOrThrow({
            where: { id: row.organization_id },
            select: { timeZone: true },
          });
          const claimed: Claimed = {
            runAt: run.runAt,
            type: schedule.reportType,
            params: schedule.params as Record<string, unknown>,
            timeZone: org.timeZone,
            today: dayInZone(now, org.timeZone),
            recipients: [{ id: run.recipientMembershipId, runId: run.id }],
          };
          return {
            abandoned: false as const,
            scheduleId: run.scheduleId,
            attempts: run.attempts,
            claimed,
          };
        });
        if (!taken) continue;
        if (taken.abandoned) {
          result.failed += 1;
          logger.warn('scheduled report run abandoned', ref);
          continue;
        }
        result.recovered += 1;
        const outcome = await this.settle(
          row.organization_id,
          taken.scheduleId,
          taken.claimed,
          taken.claimed.recipients[0]!,
          now,
          taken.attempts,
        );
        result[outcome] += 1;
      } catch (error) {
        logger.error('scheduled report recovery failed', { ...ref, error: describeError(error) });
      }
    }
  }

  private async settle(
    organizationId: string,
    scheduleId: string,
    run: Claimed,
    recipient: { id: string; runId: string },
    now: Date,
    attempt = 1,
  ): Promise<Settled> {
    const { db, logger } = this.deps;
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    for (let attemptNo = 1; ; attemptNo++) {
      try {
        return await this.deliver(organizationId, scheduleId, run, recipient, now);
      } catch (error) {
        const transient = isTransient(error);
        logger.error('scheduled report recipient failed', {
          organizationId,
          scheduleId,
          transient,
          attempt: attemptNo,
          error: describeError(error),
        });
        if (transient && attemptNo < INLINE_TRIES) {
          await sleep(backoffDelayMs(attemptNo, RETRY_BACKOFF, this.deps.random));
          continue;
        }
        if (transient && attempt < MAX_RUN_ATTEMPTS) return 'retry'; // stays pending: a lease take-over retries
        await inTenant(db, organizationId, (tx) =>
          tx.reportScheduleRun.updateMany({
            where: { id: recipient.runId, organizationId, outcome: 'pending' },
            data: {
              outcome: 'failed',
              reason: transient ? 'retries_exhausted' : 'generation_failed',
            },
          }),
        ).catch(() => undefined);
        return 'failed';
      }
    }
  }

  /** One delivery try. Idempotent: the export id is derived from the run, so a retry never makes a second file. */
  private async deliver(
    organizationId: string,
    scheduleId: string,
    run: Claimed,
    recipient: { id: string; runId: string },
    now: Date,
  ): Promise<Settled> {
    const { db, store, logger } = this.deps;
    const record = (outcome: string, reason: string | null) =>
      inTenant(db, organizationId, (tx) =>
        tx.reportScheduleRun.updateMany({
          where: { id: recipient.runId, organizationId, outcome: 'pending' },
          data: { outcome, reason },
        }),
      );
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
    const jobId = deterministicId(`report-run:${recipient.runId}`);
    const done = await inTenant(db, organizationId, async (tx) => {
      const existing = await tx.exportJob.findFirst({
        where: { id: jobId, organizationId },
        select: { id: true },
      });
      if (!existing) return null;
      // A previous try stored the file and the record but died before settling the ledger.
      const upd = await tx.reportScheduleRun.updateMany({
        where: { id: recipient.runId, organizationId, outcome: 'pending' },
        data: { outcome: 'delivered', reason: null, exportJobId: jobId },
      });
      return upd.count;
    });
    if (done !== null) return done > 0 ? 'delivered' : 'skipped';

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
    const key = exportKey(organizationId, jobId);
    await store.put(key, generated.csv, 'text/csv; charset=utf-8');
    try {
      const userId = await inTenant(db, organizationId, async (tx) => {
        const m = await tx.membership.findFirstOrThrow({
          where: { id: recipient.id, organizationId },
          select: { userId: true },
        });
        return m.userId;
      });
      return await asRecipient(db, organizationId, userId, async (tx) => {
        await tx.exportJob.createMany({
          data: [
            {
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
          ],
          skipDuplicates: true,
        });
        const upd = await tx.reportScheduleRun.updateMany({
          where: { id: recipient.runId, organizationId, outcome: 'pending' },
          data: { outcome: 'delivered', reason: null, exportJobId: jobId },
        });
        if (upd.count === 0) return 'skipped' as const; // settled by someone else meanwhile
        await notifyReady(tx, organizationId, userId, jobId, generated.fileName, run.type);
        return 'delivered' as const;
      });
    } catch (error) {
      // The record was not written: the file must not stay behind without one. (A retry rewrites the same key.)
      await store
        .delete(key)
        .catch((e: unknown) =>
          logger.warn('orphan export file cleanup failed', { key, error: describeError(e) }),
        );
      throw error;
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

/** A stable UUID derived from a seed (the same run always yields the same export id). */
export function deterministicId(seed: string): string {
  const h = createHash('sha256').update(seed).digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

/** Permanent = retrying cannot help (bad report definition, constraint violation); everything else is transient. */
export function isTransient(error: unknown): boolean {
  if (error instanceof ReportError || error instanceof PermanentDeliveryError) return false;
  if (error instanceof Prisma.PrismaClientValidationError) return false;
  if (error instanceof Prisma.PrismaClientKnownRequestError)
    return !['P2000', 'P2002', 'P2003', 'P2004', 'P2011', 'P2012', 'P2025'].includes(error.code);
  return true;
}

/** The recipient's transaction: tenant AND user context (notifications are visible to their recipient only). */
function asRecipient<T>(
  db: PrismaClient,
  organizationId: string,
  userId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const orgId = assertUuid(organizationId, 'organizationId');
  const uid = assertUuid(userId, 'userId');
  return db.$transaction(
    async (tx) => {
      await setTenantContext(tx, { orgId, userId: uid });
      return fn(tx);
    },
    { timeout: 15_000, maxWait: 5_000 },
  );
}

/**
 * The in-app notification "your scheduled report is ready", written in the delivery transaction (so it exists exactly
 * when the file does) into the notifications table, deduplicated per export, honouring the user's preference for the
 * category. No e-mail: the report itself is in the Exports list.
 */
async function notifyReady(
  tx: Tx,
  organizationId: string,
  userId: string,
  exportJobId: string,
  fileName: string,
  reportType: string,
): Promise<void> {
  const prefs = await tx.notificationPreference.findMany({
    where: { organizationId, userId, category: 'system' },
    select: { category: true, channel: true, enabled: true },
  });
  if (!channelEnabled('system', 'in_app', prefs)) return;
  await tx.$executeRaw`
    INSERT INTO notifications
      (organization_id, recipient_user_id, event_type, category, dedup_key, title, body, link,
       resource_type, resource_id, data)
    VALUES (${organizationId}::uuid, ${userId}::uuid, 'report.ready', 'system', ${`report.ready:${exportJobId}`},
            ${JSON.stringify({ en: 'Your scheduled report is ready', ar: 'تقريرك المجدول جاهز' })}::jsonb,
            ${JSON.stringify({ en: fileName, ar: fileName })}::jsonb,
            '/reports', 'export_job', ${exportJobId}::uuid,
            ${JSON.stringify({ reportType })}::jsonb)
    ON CONFLICT (organization_id, recipient_user_id, dedup_key) DO NOTHING`;
}
