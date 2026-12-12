import { describe, expect, it } from 'vitest';
import { loadProductionDeps } from './runtime.js';

const mail = {
  SMTP_HOST: 'smtp.example.com',
  SMTP_PORT: '587',
  SMTP_USER: 'u',
  SMTP_PASSWORD: 'p',
  SMTP_SECURE: 'true',
  EMAIL_FROM: 'PLAN <no-reply@example.com>',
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

describe('loadProductionDeps: the file-scan dependency', () => {
  it('production without storage settings fails at startup (scanning is never silently off)', () => {
    expect(() => loadProductionDeps({ ...mail, NODE_ENV: 'production' })).toThrow(
      /S3_ENDPOINT is required/,
    );
  });
  it('production with storage settings wires the scanner', () => {
    const deps = loadProductionDeps({ ...mail, ...files, NODE_ENV: 'production' });
    expect(deps.files).toBeDefined();
  });
  it('development without storage runs without file handling; with S3_ENDPOINT it is wired', () => {
    expect(loadProductionDeps({ ...mail, NODE_ENV: 'development' }).files).toBeUndefined();
    expect(loadProductionDeps({ ...mail, ...files, NODE_ENV: 'development' }).files).toBeDefined();
  });
});
