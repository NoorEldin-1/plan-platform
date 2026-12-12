import { createHash } from 'node:crypto';
import type { PrismaClient } from '@plan/database';
import { ReportError, type ReportParams } from '@plan/reports';
import { exportKey, type ObjectStore } from '@plan/storage';
import { PermanentDeliveryError, TransientDeliveryError } from '../errors.js';
import type { EventHandler } from '../handlers/registry.js';
import { describeError, type Logger } from '../logger.js';
import { inTenant } from '../tenant.js';
import { EXPORT_TTL_MS, generateReportFile } from './generate.js';

export const EXPORT_REQUESTED_EVENT = 'report.export_requested';
/** After this many failed generations the job is marked failed instead of retried. */
const MAX_GENERATION_ATTEMPTS = 3;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface ExportJobHandlerDeps {
  db: PrismaClient;
  store: ObjectStore;
  logger?: Logger;
  clock?: () => Date;
}

export type ExportOutcome = 'completed' | 'denied' | 'failed' | 'skipped' | 'retry';

/**
 * Produces one requested export. Idempotent on the job id: a finished job is never produced again, and the object
 * key is the job id, so a redelivered event overwrites the same object. The requester's access is evaluated again
 * here (the request may be minutes old); a requester who lost access gets a `denied` job and no file. Download
 * re-checks access once more, because a file can sit for days.
 */
export async function processExportJob(
  deps: ExportJobHandlerDeps,
  organizationId: string,
  jobId: string,
): Promise<ExportOutcome> {
  const { db, store, logger } = deps;
  const now = (deps.clock ?? (() => new Date()))();

  const claimed = await inTenant(db, organizationId, async (tx) => {
    const job = await tx.exportJob.findFirst({ where: { id: jobId, organizationId } });
    if (!job || (job.status !== 'queued' && job.status !== 'running')) return null;
    await tx.exportJob.update({
      where: { id: job.id },
      data: { status: 'running', startedAt: now, attempts: { increment: 1 } },
    });
    return { ...job, attempts: job.attempts + 1 };
  });
  if (!claimed) return 'skipped';

  const settle = (data: Record<string, unknown>) =>
    inTenant(db, organizationId, (tx) =>
      tx.exportJob.updateMany({
        where: { id: jobId, organizationId, status: { in: ['queued', 'running'] } },
        data,
      }),
    );

  try {
    const generated = await inTenant(db, organizationId, (tx) =>
      generateReportFile(
        tx,
        organizationId,
        claimed.requestedByMembershipId,
        claimed.reportType,
        claimed.params as ReportParams,
        now,
      ),
    );
    if (generated.kind === 'denied') {
      await settle({ status: 'denied', errorCode: generated.reason, completedAt: now });
      logger?.warn('export denied', { organizationId, jobId, reason: generated.reason });
      return 'denied';
    }
    const key = exportKey(organizationId, jobId);
    await store.put(key, generated.csv, 'text/csv; charset=utf-8');
    // The record is written after the file: if it cannot be, the file must not stay behind without one.
    const removeOrphan = (): Promise<void> => store.delete(key).catch(() => undefined);
    await settle({
      status: 'completed',
      storageKey: key,
      fileName: generated.fileName,
      sizeBytes: BigInt(generated.csv.byteLength),
      sha256: createHash('sha256').update(generated.csv).digest('hex'),
      rowCount: generated.result.rowCount,
      scopeProjectIds: generated.result.scopeProjectIds,
      completedAt: now,
      expiresAt: new Date(now.getTime() + EXPORT_TTL_MS),
    }).catch(async (e: unknown) => {
      await removeOrphan();
      throw e;
    });
    logger?.info('export completed', { organizationId, jobId, rows: generated.result.rowCount });
    return 'completed';
  } catch (error) {
    // A request that can never succeed (unknown type, impossible period) fails at once.
    const permanent = error instanceof ReportError;
    if (permanent || claimed.attempts >= MAX_GENERATION_ATTEMPTS) {
      await settle({
        status: 'failed',
        errorCode: permanent ? error.code : 'generation_failed',
        completedAt: now,
      });
      logger?.error('export failed', { organizationId, jobId, error: describeError(error) });
      return 'failed';
    }
    logger?.warn('export attempt failed, will retry', {
      organizationId,
      jobId,
      error: describeError(error),
    });
    throw new TransientDeliveryError(
      `export ${jobId} attempt ${claimed.attempts} failed: ${describeError(error)}`,
    );
  }
}

/** `report.export_requested` -> the file (see `processExportJob`). */
export function createExportJobHandler(deps: ExportJobHandlerDeps): EventHandler {
  return {
    name: 'report-export',
    eventTypes: [EXPORT_REQUESTED_EVENT],
    async handle(event) {
      const payload = event.payload as { exportJobId?: unknown } | null;
      const jobId = typeof payload?.exportJobId === 'string' ? payload.exportJobId : '';
      if (!UUID.test(jobId))
        throw new PermanentDeliveryError('report.export_requested without a valid exportJobId');
      await processExportJob(deps, event.organizationId, jobId);
    },
  };
}
