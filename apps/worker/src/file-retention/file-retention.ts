import type { PrismaClient } from '@plan/database';
import { exportKey, finalKey, incomingKey, type ObjectStore } from '@plan/storage';
import { describeError, type Logger } from '../logger.js';
import { inTenant } from '../tenant.js';

export interface FileRetentionOptions {
  /** Pause between scans. */
  intervalMs: number;
  /** Organizations handled per scan (the discovery function caps it at 500). */
  batchSize: number;
  /** Objects of each kind removed in one transaction (1-500). */
  objects: number;
  /** A deleted file leaves the object store this many days after it was deleted. */
  purgeAfterDays: number;
}

export interface FileRetentionDeps {
  db: PrismaClient;
  logger: Logger;
  options: FileRetentionOptions;
  /** Absent: file storage is off in this setup, so there is nothing to purge. */
  store?: Pick<ObjectStore, 'delete'> | undefined;
  clock?: () => Date;
}

export interface FileRetentionTickResult {
  organizations: number;
  files: number;
  uploads: number;
  exports: number;
  failed: number;
}

type Kind = 'file' | 'upload' | 'export' | 'unresolved';

/** One scan never keeps the worker busy with one organization for longer than this many transactions. */
const MAX_ROUNDS = 50;
/** Deletes sent to the object store at the same time. */
const PARALLEL_DELETES = 10;

/**
 * Removes objects nobody can open any more: files deleted more than `purgeAfterDays` ago (unless a legal hold covers
 * them), uploads that were never finished (24 hours after their link expired) and report exports past their expiry.
 * The rows stay and carry `purged_at`. The database function marks them and the objects are deleted before that
 * commits: when the store fails, the marks are rolled back and the next scan tries again. Idempotent, safe with any
 * number of workers.
 */
export class FileRetentionJob {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopping = false;
  private current: Promise<void> = Promise.resolve();
  private wake: (() => void) | undefined;
  private consecutiveFailures = 0;

  constructor(private readonly deps: FileRetentionDeps) {}

  async tick(): Promise<FileRetentionTickResult> {
    const { db, logger, options, store } = this.deps;
    const now = (this.deps.clock ?? (() => new Date()))();
    const result: FileRetentionTickResult = {
      organizations: 0,
      files: 0,
      uploads: 0,
      exports: 0,
      failed: 0,
    };
    if (!store) return result;
    const rows = await db.$queryRaw<{ organization_id: string }[]>`
      SELECT "organization_id" FROM plan_file_retention_due(
        ${now}::timestamptz, ${options.purgeAfterDays}::int, ${options.batchSize}::int)`;
    result.organizations = rows.length;
    for (const { organization_id: organizationId } of rows) {
      if (this.stopping) break;
      const done = { files: 0, uploads: 0, exports: 0 };
      let unresolved = 0;
      try {
        for (let round = 0; round < MAX_ROUNDS && !this.stopping; round++) {
          const r = await this.purge(store, organizationId, now);
          done.files += r.file;
          done.uploads += r.upload;
          done.exports += r.export;
          unresolved = r.unresolved;
          if (Math.max(r.file, r.upload, r.export) < options.objects) break;
        }
      } catch (error) {
        result.failed += 1;
        logger.error('file retention failed', { organizationId, error: describeError(error) });
      }
      result.files += done.files;
      result.uploads += done.uploads;
      result.exports += done.exports;
      if (unresolved)
        logger.warn('deleted files without a known project are kept', {
          organizationId,
          files: unresolved,
        });
      if (done.files + done.uploads + done.exports)
        logger.info('file retention applied', { organizationId, ...done });
    }
    return result;
  }

  private purge(
    store: Pick<ObjectStore, 'delete'>,
    organizationId: string,
    now: Date,
  ): Promise<Record<Kind, number>> {
    const { db, options } = this.deps;
    return inTenant(db, organizationId, async (tx) => {
      const rows = await tx.$queryRaw<{ kind: Kind; id: string }[]>`
        SELECT "kind", "id" FROM plan_file_retention_mark(${organizationId}::uuid, ${now}::timestamptz,
                                                          ${options.purgeAfterDays}::int, ${options.objects}::int)`;
      const count: Record<Kind, number> = { file: 0, upload: 0, export: 0, unresolved: 0 };
      const keys: string[] = [];
      for (const { kind, id } of rows) {
        count[kind] += 1;
        if (kind === 'file') keys.push(finalKey(organizationId, id));
        if (kind === 'file' || kind === 'upload') keys.push(incomingKey(organizationId, id));
        if (kind === 'export') keys.push(exportKey(organizationId, id));
      }
      for (let i = 0; i < keys.length; i += PARALLEL_DELETES)
        await Promise.all(keys.slice(i, i + PARALLEL_DELETES).map((key) => store.delete(key)));
      return count;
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
        logger.error('file retention scan failed', {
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
