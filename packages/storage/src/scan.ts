import type { ByteBudget } from './byte-budget.js';
import type { UploadPolicy } from './config.js';
import { ObjectTooLargeError, ScannerUnavailableError, StorageError } from './errors.js';
import type { Scanner } from './clamav.js';
import { finalKey, incomingKey } from './keys.js';
import type { ObjectStore } from './s3.js';
import { UploadRejectedError, verifyContent, type CheckedIntent } from './upload-policy.js';

/** What the scan needs to know about a file (the database row, as plain values). */
export interface ScanFileRecord {
  id: string;
  status: string;
  fileName: string;
  declaredMime: string;
  sizeBytes: number;
  sha256: string;
}

/** Persistence port: implemented over the database by the worker (as plan_worker, inside the file's tenant). */
export interface ScanRepository {
  load(organizationId: string, fileId: string): Promise<ScanFileRecord | null>;
  /** Writes the verdict only while the file is still `uploaded`; a second call is a no-op. */
  recordVerdict(
    organizationId: string,
    fileId: string,
    status: 'clean' | 'quarantined',
    signature: string | null,
  ): Promise<void>;
}

/** Try again later (scanner or storage unavailable). The file stays unusable meanwhile. */
export class ScanRetryError extends Error {
  override readonly name = 'ScanRetryError';
}
/** Retrying can never help (file row or object missing). The file stays unusable. */
export class ScanFatalError extends Error {
  override readonly name = 'ScanFatalError';
}

export type ScanOutcome =
  { result: 'skipped' } | { result: 'clean' } | { result: 'quarantined'; signature: string };

export interface ScanDeps {
  repository: ScanRepository;
  store: ObjectStore;
  scanner: Scanner;
  /** The CURRENT policy: applied again on the bytes the scan sees. */
  policy: UploadPolicy;
  /** Shared by the scans of one process: a scan waits until its file fits. Absent: no limit. */
  budget?: ByteBudget;
  onQuarantine?: (info: { fileId: string; signature: string }) => void;
}

/**
 * Takes an `uploaded` file to `clean` or `quarantined`. The bytes are read ONCE from the (never served) incoming
 * key; the very same buffer is re-verified against the intent (the upload URL may still be live and the object
 * overwritten after `complete`), scanned, and only then written to the final key: a clean file is exactly what was
 * scanned. FAIL CLOSED: any doubt leaves the file `uploaded` (unusable). A definite virus or a failed
 * re-verification quarantines it and deletes the object. Idempotent on the file.
 */
export async function processScan(
  deps: ScanDeps,
  organizationId: string,
  fileId: string,
): Promise<ScanOutcome> {
  const { repository } = deps;
  const file = await repository.load(organizationId, fileId);
  if (!file) throw new ScanFatalError('file not found');
  if (file.status !== 'uploaded') return { result: 'skipped' }; // already has a verdict, or was refused

  // The whole file stays in memory until its verdict: what was verified and scanned is exactly what is stored.
  const release = await deps.budget?.acquire(file.sizeBytes);
  try {
    return await scanFile(deps, organizationId, file);
  } finally {
    release?.();
  }
}

async function scanFile(
  deps: ScanDeps,
  organizationId: string,
  file: ScanFileRecord,
): Promise<ScanOutcome> {
  const { repository, store, scanner, policy } = deps;
  const incoming = incomingKey(organizationId, file.id);
  const final = finalKey(organizationId, file.id);
  const quarantine = async (signature: string): Promise<ScanOutcome> => {
    await Promise.all([store.delete(incoming), store.delete(final)]).catch(() => undefined);
    await repository.recordVerdict(organizationId, file.id, 'quarantined', signature);
    deps.onQuarantine?.({ fileId: file.id, signature });
    return { result: 'quarantined', signature };
  };

  let bytes: Buffer | null;
  try {
    bytes = await store.get(incoming, policy.maxBytes);
    // crash after the final copy but before the verdict was recorded: scan what is already there
    bytes ??= await store.get(final, policy.maxBytes);
  } catch (error) {
    if (error instanceof ObjectTooLargeError) return quarantine('PLAN.Verification.SIZE_EXCEEDED');
    if (error instanceof StorageError) throw new ScanRetryError(error.message);
    throw error;
  }
  if (!bytes) throw new ScanFatalError('uploaded object is missing from storage');

  const intent: CheckedIntent = {
    fileName: file.fileName,
    mimeType: file.declaredMime,
    sizeBytes: file.sizeBytes,
    sha256: file.sha256,
  };
  try {
    verifyContent(policy, intent, bytes);
  } catch (error) {
    if (error instanceof UploadRejectedError) return quarantine(`PLAN.Verification.${error.code}`);
    throw error;
  }

  let verdict;
  try {
    verdict = await scanner.scan(bytes);
  } catch (error) {
    if (error instanceof ScannerUnavailableError) throw new ScanRetryError(error.message);
    throw error;
  }
  if (verdict.status === 'infected') return quarantine(verdict.signature);

  try {
    await store.put(final, bytes, file.declaredMime);
    await store.delete(incoming);
  } catch (error) {
    if (error instanceof StorageError) throw new ScanRetryError(error.message);
    throw error;
  }
  await repository.recordVerdict(organizationId, file.id, 'clean', null);
  return { result: 'clean' };
}
