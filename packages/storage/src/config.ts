import { SUPPORTED_MIME_TYPES, normalizeMime } from './content-types.js';
import { StorageConfigError } from './errors.js';

type Env = Record<string, string | undefined>;

export interface StorageConfig {
  endpoint: string;
  /** Origin put into signed URLs handed to browsers (defaults to `endpoint`). */
  publicEndpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  /** Lifetime of presigned upload and download URLs. */
  signedUrlTtlSeconds: number;
  /** Per-request timeout of server-side object store calls (head/get/put/delete); default 60s. */
  requestTimeoutMs?: number;
}

export interface UploadPolicy {
  maxBytes: number;
  allowedMimeTypes: readonly string[];
  /** Pending uploads one member may have open at a time. */
  maxPendingPerMember: number;
}

export interface ScannerConfig {
  host: string;
  port: number;
  timeoutMs: number;
}

const HARD_MAX_BYTES = 100 * 1024 * 1024; // the scan worker buffers the whole file, and clamd streams at most 100M by default

function required(env: Env, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new StorageConfigError(`${name} is required`);
  return v;
}

function int(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new StorageConfigError(`${name} must be an integer between ${min} and ${max}`);
  return n;
}

function httpUrl(raw: string, name: string, production: boolean): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new StorageConfigError(`${name} must be a URL`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:')
    throw new StorageConfigError(`${name} must be http(s)`);
  if (production && u.protocol !== 'https:')
    throw new StorageConfigError(`${name} must be https in production`);
  return `${u.origin}`;
}

export function loadStorageConfig(env: Env = process.env): StorageConfig {
  const production = env.NODE_ENV === 'production';
  const endpoint = httpUrl(required(env, 'S3_ENDPOINT'), 'S3_ENDPOINT', false);
  const publicRaw = env.S3_PUBLIC_ENDPOINT?.trim();
  const bucket = required(env, 'S3_BUCKET');
  if (!/^[a-z0-9][a-z0-9.-]{2,62}$/.test(bucket))
    throw new StorageConfigError('S3_BUCKET is not a valid bucket name');
  if (env.S3_FORCE_PATH_STYLE?.trim().toLowerCase() === 'false')
    throw new StorageConfigError(
      'Only path-style S3 addressing is supported (S3_FORCE_PATH_STYLE=true)',
    );
  return {
    endpoint,
    publicEndpoint: publicRaw ? httpUrl(publicRaw, 'S3_PUBLIC_ENDPOINT', production) : endpoint,
    region: env.S3_REGION?.trim() || 'us-east-1',
    bucket,
    accessKey: required(env, 'S3_ACCESS_KEY'),
    secretKey: required(env, 'S3_SECRET_KEY'),
    signedUrlTtlSeconds: int(env, 'S3_SIGNED_URL_TTL_SECONDS', 300, 1, 3600),
    requestTimeoutMs: int(env, 'S3_REQUEST_TIMEOUT_MS', 60_000, 100, 600_000),
  };
}

export function loadUploadPolicy(env: Env = process.env): UploadPolicy {
  const raw =
    env.UPLOAD_ALLOWED_MIME_TYPES?.trim() ||
    'image/png,image/jpeg,image/webp,application/pdf,text/plain,text/csv,video/mp4';
  const allowed = new Set<string>();
  for (const item of raw.split(',')) {
    if (item.trim() === '') continue;
    const mime = normalizeMime(item);
    if (!mime)
      throw new StorageConfigError(
        `UPLOAD_ALLOWED_MIME_TYPES: "${item.trim()}" is not a media type`,
      );
    if (!SUPPORTED_MIME_TYPES.includes(mime))
      throw new StorageConfigError(
        `UPLOAD_ALLOWED_MIME_TYPES: ${mime} cannot be content-verified (supported: ${SUPPORTED_MIME_TYPES.join(', ')})`,
      );
    allowed.add(mime);
  }
  if (allowed.size === 0)
    throw new StorageConfigError('UPLOAD_ALLOWED_MIME_TYPES must not be empty');
  return {
    maxBytes: int(env, 'UPLOAD_MAX_BYTES', 25 * 1024 * 1024, 1, HARD_MAX_BYTES),
    allowedMimeTypes: [...allowed],
    maxPendingPerMember: int(env, 'UPLOAD_MAX_PENDING_PER_MEMBER', 50, 1, 1000),
  };
}

export function loadScannerConfig(env: Env = process.env): ScannerConfig {
  return {
    host: env.CLAMAV_HOST?.trim() || 'localhost',
    port: int(env, 'CLAMAV_PORT', 3310, 1, 65535),
    timeoutMs: int(env, 'CLAMAV_TIMEOUT_MS', 60_000, 100, 600_000),
  };
}
