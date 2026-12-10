import { describe, expect, it } from 'vitest';
import { loadInvitationsConfig } from './invitations.config.js';

const base = {
  APP_URL: 'https://plan.example.com',
  SESSION_SECRET: 'a-long-enough-session-secret-value',
};

describe('loadInvitationsConfig', () => {
  it('defaults to seven days and 30 requests per minute', () => {
    const c = loadInvitationsConfig({ ...base, NODE_ENV: 'production' });
    expect(c.ttlDays).toBe(7);
    expect(c.rateLimitPerMinute).toBe(30);
    expect(c.appUrl).toBe('https://plan.example.com');
  });

  it('reads the lifetime and validates it', () => {
    expect(loadInvitationsConfig({ ...base, INVITATION_TTL_DAYS: '14' }).ttlDays).toBe(14);
    for (const bad of ['0', '31', 'abc', '1.5']) {
      expect(() => loadInvitationsConfig({ ...base, INVITATION_TTL_DAYS: bad })).toThrow(
        /INVITATION_TTL_DAYS/,
      );
    }
    expect(() => loadInvitationsConfig({ ...base, INVITE_RATE_LIMIT_PER_MINUTE: '0' })).toThrow();
  });

  it('fails fast in production without APP_URL or a secret, but has local defaults elsewhere', () => {
    expect(() =>
      loadInvitationsConfig({ NODE_ENV: 'production', SESSION_SECRET: base.SESSION_SECRET }),
    ).toThrow(/APP_URL/);
    expect(() => loadInvitationsConfig({ NODE_ENV: 'production', APP_URL: base.APP_URL })).toThrow(
      /INVITATION_SEAL_KEY/,
    );
    const dev = loadInvitationsConfig({ NODE_ENV: 'test' });
    expect(dev.appUrl).toBe('http://localhost:3000');
    expect(dev.sealKey).toHaveLength(32);
  });

  it('refuses a non-https APP_URL in production', () => {
    expect(() =>
      loadInvitationsConfig({
        ...base,
        APP_URL: 'http://plan.example.com',
        NODE_ENV: 'production',
      }),
    ).toThrow(/https/);
  });
});
