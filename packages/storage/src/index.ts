export const packageName = '@plan/storage' as const;

export {
  loadScannerConfig,
  loadStorageConfig,
  loadUploadPolicy,
  type ScannerConfig,
  type StorageConfig,
  type UploadPolicy,
} from './config.js';
export {
  ObjectTooLargeError,
  ScannerUnavailableError,
  StorageConfigError,
  StorageError,
} from './errors.js';
export { ByteBudget } from './byte-budget.js';
export { exportKey, finalKey, incomingKey } from './keys.js';
export {
  HEAD_BYTES,
  MimeCheck,
  SUPPORTED_MIME_TYPES,
  bytesMatchMime,
  extensionMatchesMime,
  extensionOf,
  normalizeMime,
  sanitizeFileName,
} from './content-types.js';
export {
  attachmentDisposition,
  corsConfiguration,
  createObjectStore,
  sha256OfBuffer,
  type ObjectHead,
  type ObjectStore,
  type PresignedUpload,
} from './s3.js';
export { presign, signRequest, sha256Hex, type SigV4Credentials } from './sigv4.js';
export { createClamavScanner, type ScanVerdict, type Scanner } from './clamav.js';
export {
  UploadRejectedError,
  checkIntent,
  verifyContent,
  verifyContentStream,
  type CheckedIntent,
  type UploadIntent,
  type UploadRejection,
} from './upload-policy.js';
export {
  ScanFatalError,
  ScanRetryError,
  processScan,
  type ScanDeps,
  type ScanFileRecord,
  type ScanOutcome,
  type ScanRepository,
} from './scan.js';
