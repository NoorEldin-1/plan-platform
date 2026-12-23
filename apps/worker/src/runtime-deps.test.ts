import { describe, expect, it } from 'vitest';
import { loadProductionDeps } from './runtime.js';

const mail = {
  SMTP_HOST: 'smtp.example.com',
  SMTP_PORT: '587',
  SMTP_USER: 'u',
  SMTP_PASSWORD: 'p',
  SMTP_SECURE: 'true',
  EMAIL_FROM: 'Plane <no-reply@example.com>',
  APP_URL: 'https://plan.example.com',
  SESSION_SECRET: 'worker-unit-test-secret-0123456789abcdef',
};
const files = {
  S3_ENDPOINT: 'https://s3.example.com',
  S3_BUCKET: 'plan',
  S3_ACCESS_KEY: 'k',
  S3_SECRET_KEY: 's',
  CLAMAV_HOST: 'clamav',
};
// 32 zero bytes, base64: a syntactically valid token key for the publishing dependency
const social = { SOCIAL_TOKEN_ENCRYPTION_KEYS: `k1:${Buffer.alloc(32).toString('base64')}` };

describe('loadProductionDeps: the file-scan dependency', () => {
  it('production without storage settings fails at startup (scanning is never silently off)', () => {
    expect(() => loadProductionDeps({ ...mail, ...social, NODE_ENV: 'production' })).toThrow(
      /S3_ENDPOINT is required/,
    );
  });
  it('production with storage settings wires the scanner', () => {
    const deps = loadProductionDeps({ ...mail, ...files, ...social, NODE_ENV: 'production' });
    expect(deps.files).toBeDefined();
  });
  it('development without storage runs without file handling; with S3_ENDPOINT it is wired', () => {
    expect(loadProductionDeps({ ...mail, NODE_ENV: 'development' }).files).toBeUndefined();
    expect(loadProductionDeps({ ...mail, ...files, NODE_ENV: 'development' }).files).toBeDefined();
  });
});

describe('loadProductionDeps: notifications of the browser', () => {
  const base = { ...mail, NODE_ENV: 'development' };
  it('are off without keys, and half a setup fails at startup', () => {
    expect(loadProductionDeps(base).push).toBeUndefined();
    expect(() => loadProductionDeps({ ...base, VAPID_PRIVATE_KEY: 'x' })).toThrow(/VAPID/);
  });
});

describe('loadProductionDeps: the publishing dependency', () => {
  it('production without token keys fails at startup', () => {
    expect(() => loadProductionDeps({ ...mail, ...files, NODE_ENV: 'production' })).toThrow(
      /SOCIAL_TOKEN_ENCRYPTION_KEYS is required in production/,
    );
  });
  it('production refuses the mock provider', () => {
    expect(() =>
      loadProductionDeps({
        ...mail,
        ...files,
        ...social,
        NODE_ENV: 'production',
        SOCIAL_MOCK_PROVIDER_URL: 'http://mock:4900',
      }),
    ).toThrow(/SOCIAL_MOCK_PROVIDER_URL must not be set in production/);
  });
  it('production with keys wires publishing (no mock adapter)', () => {
    const deps = loadProductionDeps({ ...mail, ...files, ...social, NODE_ENV: 'production' });
    expect(deps.publishing).toBeDefined();
    expect(deps.publishing?.adapters.has('mock')).toBe(false);
  });
  it('development without keys leaves publishing off', () => {
    expect(loadProductionDeps({ ...mail, NODE_ENV: 'development' }).publishing).toBeUndefined();
  });
});
