import type { PrismaClient } from '@plan/database';
import { realtimeRooms, type RealtimePublisher } from '@plan/notifications';
import {
  ByteBudget,
  ScanFatalError,
  ScanRetryError,
  processScan,
  type ObjectStore,
  type ScanRepository,
  type Scanner,
  type UploadPolicy,
} from '@plan/storage';
import { DependencyDownError, PermanentDeliveryError } from '../errors.js';
import type { Logger } from '../logger.js';
import { inTenant } from '../tenant.js';
import type { EventHandler } from './registry.js';

export interface FileScanHandlerDeps {
  db: PrismaClient;
  store: ObjectStore;
  scanner: Scanner;
  /** The CURRENT policy: it is applied again here, on the bytes the scan sees. */
  policy: UploadPolicy;
  /** Tells the readers of a conversation that an attached file can be opened now (or was refused). */
  realtime?: RealtimePublisher;
  logger?: Logger;
}

export const FILE_SCAN_EVENT = 'file.scan_requested';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The scan port over the database: plan_worker inside the file's tenant transaction (RLS), column grants only. */
export function createScanRepository(db: PrismaClient): ScanRepository {
  return {
    async load(organizationId, fileId) {
      const row = await inTenant(db, organizationId, (tx) =>
        tx.storedFile.findFirst({ where: { id: fileId, organizationId } }),
      );
      return row
        ? {
            id: row.id,
            status: row.status,
            fileName: row.fileName,
            declaredMime: row.declaredMime,
            sizeBytes: Number(row.sizeBytes),
            sha256: row.sha256,
          }
        : null;
    },
    async recordVerdict(organizationId, fileId, status, signature) {
      await inTenant(db, organizationId, async (tx) => {
        await tx.storedFile.updateMany({
          where: { id: fileId, organizationId, status: 'uploaded' },
          data: { status, scanSignature: signature, scannedAt: new Date() },
        });
      });
    },
  };
}

/**
 * `file.scan_requested` -> the file becomes usable (`clean`) or is quarantined (see `processScan`). A scanner or
 * storage outage is retried with backoff and leaves the file unusable; it is never treated as clean.
 */
export function createFileScanHandler(deps: FileScanHandlerDeps): EventHandler {
  const { db, store, scanner, policy, realtime, logger } = deps;
  const repository = createScanRepository(db);
  // Scans run side by side; their files together never take more memory than two of the largest allowed.
  const budget = new ByteBudget(2 * policy.maxBytes);
  /** Best effort: whoever misses it sees the state of the file with the next load of the message. */
  const announce = async (organizationId: string, fileId: string, clean: boolean) => {
    if (!realtime) return;
    try {
      const file = await inTenant(db, organizationId, (tx) =>
        tx.storedFile.findFirst({
          where: { id: fileId, organizationId, resourceType: 'chat_channel' },
          select: { resourceId: true },
        }),
      );
      if (!file) return;
      await realtime.publish(
        realtimeRooms.resource(organizationId, 'chat_channel', file.resourceId),
        'chat.file',
        { channelId: file.resourceId, fileId, status: clean ? 'ready' : 'blocked' },
      );
    } catch (error) {
      logger?.warn('file announcement failed', { fileId, error: String(error) });
    }
  };
  return {
    name: 'file-scan',
    eventTypes: [FILE_SCAN_EVENT],
    async handle(event) {
      const payload = event.payload as { fileId?: unknown } | null;
      const fileId = typeof payload?.fileId === 'string' ? payload.fileId : '';
      if (!UUID.test(fileId))
        throw new PermanentDeliveryError('file.scan_requested without a valid fileId');
      try {
        const outcome = await processScan(
          {
            repository,
            store,
            scanner,
            policy,
            budget,
            onQuarantine: (info) => logger?.warn('file quarantined', info),
          },
          event.organizationId,
          fileId,
        );
        logger?.info('file scanned', { fileId, result: outcome.result });
        if (outcome.result !== 'skipped')
          await announce(event.organizationId, fileId, outcome.result === 'clean');
      } catch (error) {
        // Scanner or storage down: the file stays unscanned (never served as clean) and the scan is retried.
        if (error instanceof ScanRetryError) throw new DependencyDownError(error.message);
        if (error instanceof ScanFatalError) throw new PermanentDeliveryError(error.message);
        throw error;
      }
    },
  };
}
