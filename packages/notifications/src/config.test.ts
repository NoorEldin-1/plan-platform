import { describe, expect, it } from 'vitest';
import {
  loadInvitationDeliveryConfig,
  loadSmtpConfig,
  NotificationsConfigError,
} from './config.js';

const smtp = {
  SMTP_HOST: 'localhost',
  SMTP_PORT: '1025',
  SMTP_SECURE: 'false',
  EMAIL_FROM: 'Plane <no-reply@plan.local>',
};

describe('loadSmtpConfig', () => {
  it('reads the Mailpit-style local settings', () => {
    expect(loadSmtpConfig(smtp)).toEqual({
      host: 'localhost',
      port: 1025,
      secure: false,
      from: 'Plane <no-reply@plan.local>',
    });
  });

  it('requires host, a valid port and a single-line from address', () => {
    expect(() => loadSmtpConfig({ ...smtp, SMTP_HOST: '' })).toThrow(NotificationsConfigError);
    expect(() => loadSmtpConfig({ ...smtp, SMTP_PORT: 'x' })).toThrow(/SMTP_PORT/);
    expect(() => loadSmtpConfig({ ...smtp, SMTP_PORT: '70000' })).toThrow(/SMTP_PORT/);
    expect(() => loadSmtpConfig({ ...smtp, EMAIL_FROM: '' })).toThrow(/EMAIL_FROM/);
    expect(() => loadSmtpConfig({ ...smtp, EMAIL_FROM: 'a@b.c\nBcc: x@y.z' })).toThrow(
      /single line/,
    );
    expect(() => loadSmtpConfig({ ...smtp, SMTP_SECURE: 'maybe' })).toThrow(/SMTP_SECURE/);
  });

  it('needs user and password together', () => {
    expect(() => loadSmtpConfig({ ...smtp, SMTP_USER: 'u' })).toThrow(/together/);
    expect(loadSmtpConfig({ ...smtp, SMTP_USER: 'u', SMTP_PASSWORD: 'p' })).toMatchObject({
      user: 'u',
      password: 'p',
    });
  });

  it('refuses unauthenticated plaintext SMTP in production', () => {
    expect(() => loadSmtpConfig({ ...smtp, NODE_ENV: 'production' })).toThrow(/production/);
    expect(loadSmtpConfig({ ...smtp, NODE_ENV: 'production', SMTP_SECURE: 'true' }).secure).toBe(
      true,
    );
  });
});

describe('loadInvitationDeliveryConfig', () => {
  const base = {
    APP_URL: 'http://localhost:3000/',
    SESSION_SECRET: 'dev-only-session-secret-0123456789',
  };

  it('normalizes the app url and derives a key', () => {
    const c = loadInvitationDeliveryConfig(base);
    expect(c.appUrl).toBe('http://localhost:3000');
    expect(c.sealKey).toHaveLength(32);
  });

  it('prefers INVITATION_SEAL_KEY over SESSION_SECRET', () => {
    const a = loadInvitationDeliveryConfig(base).sealKey;
    const b = loadInvitationDeliveryConfig({
      ...base,
      INVITATION_SEAL_KEY: 'a-dedicated-seal-key-value',
    }).sealKey;
    expect(a.equals(b)).toBe(false);
  });

  it('validates APP_URL and the secret, and requires https in production', () => {
    expect(() => loadInvitationDeliveryConfig({ ...base, APP_URL: '' })).toThrow(/APP_URL/);
    expect(() => loadInvitationDeliveryConfig({ ...base, APP_URL: 'not a url' })).toThrow(
      /absolute/,
    );
    expect(() => loadInvitationDeliveryConfig({ ...base, APP_URL: 'ftp://x.test' })).toThrow(
      /http/,
    );
    expect(() => loadInvitationDeliveryConfig({ APP_URL: base.APP_URL })).toThrow(
      /INVITATION_SEAL_KEY/,
    );
    expect(() => loadInvitationDeliveryConfig({ ...base, NODE_ENV: 'production' })).toThrow(
      /https/,
    );
    expect(
      loadInvitationDeliveryConfig({
        ...base,
        APP_URL: 'https://plan.example.com',
        NODE_ENV: 'production',
        SESSION_SECRET: 'x7Gq2Zp9Lm4Vt8Rk1Ws6Yd3Hb5Nc0Jf-prod-secret',
      }).appUrl,
    ).toBe('https://plan.example.com');
  });

  it('rejects a short or development seal key in production', () => {
    const prod = { APP_URL: 'https://plan.example.com', NODE_ENV: 'production' };
    for (const weak of [
      'short',
      'plan-dev-only-invitation-seal-secret-do-not-use-in-production',
      '<openssl rand -hex 32> and some more characters',
    ]) {
      expect(() => loadInvitationDeliveryConfig({ ...prod, INVITATION_SEAL_KEY: weak })).toThrow(
        NotificationsConfigError,
      );
      // The fallback follows the same rule.
      expect(() => loadInvitationDeliveryConfig({ ...prod, SESSION_SECRET: weak })).toThrow(
        /at least 32 characters/,
      );
    }
  });
});
