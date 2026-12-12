import { describe, expect, it } from 'vitest';
import { loadScannerConfig, loadStorageConfig, loadUploadPolicy } from './config.js';
import { StorageConfigError } from './errors.js';

const base = {
  S3_ENDPOINT: 'http://localhost:8333',
  S3_BUCKET: 'plan-dev',
  S3_ACCESS_KEY: 'k',
  S3_SECRET_KEY: 's',
};

describe('storage config', () => {
  it('loads with defaults', () => {
    const c = loadStorageConfig(base);
    expect(c).toMatchObject({
      endpoint: 'http://localhost:8333',
      publicEndpoint: 'http://localhost:8333',
      region: 'us-east-1',
      signedUrlTtlSeconds: 300,
    });
  });
  it('fails fast on a bad configuration', () => {
    expect(() => loadStorageConfig({ ...base, S3_ACCESS_KEY: '' })).toThrow(StorageConfigError);
    expect(() => loadStorageConfig({ ...base, S3_ENDPOINT: 'ftp://x' })).toThrow(/http/);
    expect(() => loadStorageConfig({ ...base, S3_BUCKET: 'A' })).toThrow(/bucket/);
    expect(() => loadStorageConfig({ ...base, S3_SIGNED_URL_TTL_SECONDS: '0' })).toThrow(/between/);
    expect(() => loadStorageConfig({ ...base, S3_SIGNED_URL_TTL_SECONDS: '999999' })).toThrow(
      /between/,
    );
    expect(() => loadStorageConfig({ ...base, S3_FORCE_PATH_STYLE: 'false' })).toThrow(
      /path-style/,
    );
    expect(() =>
      loadStorageConfig({
        ...base,
        NODE_ENV: 'production',
        S3_PUBLIC_ENDPOINT: 'http://files.example.com',
      }),
    ).toThrow(/https/);
  });
  it('the allowlist can only contain types whose content can be verified', () => {
    expect(loadUploadPolicy({}).allowedMimeTypes).toContain('application/pdf');
    expect(
      loadUploadPolicy({ UPLOAD_ALLOWED_MIME_TYPES: 'image/png, IMAGE/jpeg' }).allowedMimeTypes,
    ).toEqual(['image/png', 'image/jpeg']);
    expect(() => loadUploadPolicy({ UPLOAD_ALLOWED_MIME_TYPES: 'text/html' })).toThrow(
      /cannot be content-verified/,
    );
    expect(() => loadUploadPolicy({ UPLOAD_ALLOWED_MIME_TYPES: 'image/svg+xml' })).toThrow(
      StorageConfigError,
    );
    expect(() => loadUploadPolicy({ UPLOAD_ALLOWED_MIME_TYPES: ',' })).toThrow(/empty/);
    expect(() => loadUploadPolicy({ UPLOAD_ALLOWED_MIME_TYPES: 'nope' })).toThrow(/media type/);
  });
  it('bounds the size limit', () => {
    expect(loadUploadPolicy({ UPLOAD_MAX_BYTES: '1024' }).maxBytes).toBe(1024);
    expect(() => loadUploadPolicy({ UPLOAD_MAX_BYTES: '0' })).toThrow(/between/);
    expect(() => loadUploadPolicy({ UPLOAD_MAX_BYTES: String(10 ** 10) })).toThrow(/between/);
  });
  it('scanner defaults', () => {
    expect(loadScannerConfig({})).toEqual({ host: 'localhost', port: 3310, timeoutMs: 60000 });
    expect(() => loadScannerConfig({ CLAMAV_PORT: 'x' })).toThrow(/between/);
  });
});
