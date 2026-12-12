import { Logger } from '@nestjs/common';
import {
  createObjectStore,
  loadStorageConfig,
  loadUploadPolicy,
  type ObjectStore,
  type UploadPolicy,
} from '@plan/storage';

export const FILES_RUNTIME = Symbol.for('plan:files-runtime');

export interface FilesRuntime {
  store: ObjectStore;
  policy: UploadPolicy;
  /** Lifetime of upload and download URLs; the upload intent lives as long as its URL. */
  signedUrlTtlSeconds: number;
}

/**
 * Production fails fast on missing/invalid S3 or upload settings. Elsewhere a missing `S3_ENDPOINT` leaves file
 * storage OFF (the files endpoints answer 503 FILES_UNAVAILABLE) so a plain `pnpm dev` without the object store
 * still boots; a half-configured or invalid setup is always an error.
 */
export function loadFilesRuntime(
  env: Record<string, string | undefined> = process.env,
): FilesRuntime | null {
  const production = env.NODE_ENV === 'production';
  if (!production && !env.S3_ENDPOINT?.trim()) {
    if (env.NODE_ENV !== 'test') {
      new Logger('Files').warn('S3_ENDPOINT is not set: file uploads are disabled');
    }
    return null;
  }
  const storage = loadStorageConfig(env);
  return {
    store: createObjectStore(storage),
    policy: loadUploadPolicy(env),
    signedUrlTtlSeconds: storage.signedUrlTtlSeconds,
  };
}
