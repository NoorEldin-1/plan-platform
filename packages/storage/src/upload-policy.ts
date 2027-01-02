import { createHash } from 'node:crypto';
import {
  MimeCheck,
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
  assertTypeAllowed(policy, intent);
  assertFacts(policy, intent, {
    size: bytes.length,
    sha256: () => sha256OfBuffer(bytes),
    typeMatches: () => bytesMatchMime(bytes, intent.mimeType),
  });
}

/**
 * `verifyContent` for a body that arrives in pieces: the same checks, in the same order, with the same codes. It
 * keeps the first few KiB at most, so the memory it needs does not grow with the file.
 */
export async function verifyContentStream(
  policy: UploadPolicy,
  intent: CheckedIntent,
  body: AsyncIterable<Uint8Array>,
): Promise<void> {
  const hash = createHash('sha256');
  const type = new MimeCheck(intent.mimeType);
  let size = 0;
  for await (const chunk of body) {
    assertTypeAllowed(policy, intent);
    size += chunk.byteLength;
    if (size > policy.maxBytes) break; // refused below; the rest is not worth reading
    hash.update(chunk);
    type.push(chunk);
  }
  assertTypeAllowed(policy, intent);
  assertFacts(policy, intent, {
    size,
    sha256: () => hash.digest('hex'),
    typeMatches: () => type.finish(),
  });
}

function assertTypeAllowed(policy: UploadPolicy, intent: CheckedIntent): void {
  if (!policy.allowedMimeTypes.includes(intent.mimeType))
    throw new UploadRejectedError('TYPE_NOT_ALLOWED', 'This file type is no longer allowed');
}

function assertFacts(
  policy: UploadPolicy,
  intent: CheckedIntent,
  facts: { size: number; sha256: () => string; typeMatches: () => boolean },
): void {
  if (facts.size > policy.maxBytes)
    throw new UploadRejectedError(
      'SIZE_EXCEEDED',
      `The file exceeds the ${policy.maxBytes} byte limit`,
    );
  if (facts.size !== intent.sizeBytes)
    throw new UploadRejectedError(
      'SIZE_MISMATCH',
      'The uploaded size differs from the declared size',
    );
  if (facts.sha256() !== intent.sha256)
    throw new UploadRejectedError(
      'CHECKSUM_MISMATCH',
      'The uploaded content does not match its checksum',
    );
  if (!facts.typeMatches())
    throw new UploadRejectedError(
      'CONTENT_TYPE_MISMATCH',
      'The file content does not match its declared type',
    );
}
