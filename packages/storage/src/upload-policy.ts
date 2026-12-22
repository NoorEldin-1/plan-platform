import {
  bytesMatchMime,
  extensionMatchesMime,
  normalizeMime,
  resolveMime,
  sanitizeFileName,
} from './content-types.js';
import type { UploadPolicy } from './config.js';
import { sha256OfBuffer } from './s3.js';

export type UploadRejection =
  | 'TYPE_NOT_ALLOWED'
  | 'EXTENSION_MISMATCH'
  | 'SIZE_EXCEEDED'
  | 'SIZE_INVALID'
  | 'CHECKSUM_INVALID'
  | 'SIZE_MISMATCH'
  | 'CHECKSUM_MISMATCH'
  | 'CONTENT_TYPE_MISMATCH';

/** A policy violation: the upload is refused (the code is part of the API contract). */
export class UploadRejectedError extends Error {
  override readonly name = 'UploadRejectedError';
  constructor(
    readonly code: UploadRejection,
    message: string,
  ) {
    super(message);
  }
}

export interface UploadIntent {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}

export interface CheckedIntent {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}

/** Step 1 (intent): everything that can be decided from the declaration alone. */
export function checkIntent(policy: UploadPolicy, intent: UploadIntent): CheckedIntent {
  const fileName = sanitizeFileName(intent.fileName);
  const declared = normalizeMime(intent.mimeType);
  const mime = declared && resolveMime(fileName, declared);
  if (!mime || !policy.allowedMimeTypes.includes(mime))
    throw new UploadRejectedError('TYPE_NOT_ALLOWED', 'This file type is not allowed');
  if (!Number.isSafeInteger(intent.sizeBytes) || intent.sizeBytes <= 0)
    throw new UploadRejectedError('SIZE_INVALID', 'The file is empty or its size is invalid');
  if (intent.sizeBytes > policy.maxBytes)
    throw new UploadRejectedError(
      'SIZE_EXCEEDED',
      `The file exceeds the ${policy.maxBytes} byte limit`,
    );
  const sha256 = intent.sha256.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha256))
    throw new UploadRejectedError('CHECKSUM_INVALID', 'sha256 must be 64 hex characters');
  if (!extensionMatchesMime(fileName, mime))
    throw new UploadRejectedError(
      'EXTENSION_MISMATCH',
      'The file extension does not match its type',
    );
  return { fileName, mimeType: mime, sizeBytes: intent.sizeBytes, sha256 };
}

/**
 * Step 2 (complete / scan): the bytes that actually arrived must be the bytes that were declared.
 * Size and checksum against the intent, and the content against the declared type (type spoofing).
 * The policy is re-applied (a limit lowered since the intent still holds).
 */
export function verifyContent(policy: UploadPolicy, intent: CheckedIntent, bytes: Buffer): void {
  if (!policy.allowedMimeTypes.includes(intent.mimeType))
    throw new UploadRejectedError('TYPE_NOT_ALLOWED', 'This file type is no longer allowed');
  if (bytes.length > policy.maxBytes)
    throw new UploadRejectedError(
      'SIZE_EXCEEDED',
      `The file exceeds the ${policy.maxBytes} byte limit`,
    );
  if (bytes.length !== intent.sizeBytes)
    throw new UploadRejectedError(
      'SIZE_MISMATCH',
      'The uploaded size differs from the declared size',
    );
  if (sha256OfBuffer(bytes) !== intent.sha256)
    throw new UploadRejectedError(
      'CHECKSUM_MISMATCH',
      'The uploaded content does not match its checksum',
    );
  if (!bytesMatchMime(bytes, intent.mimeType))
    throw new UploadRejectedError(
      'CONTENT_TYPE_MISMATCH',
      'The file content does not match its declared type',
    );
}
