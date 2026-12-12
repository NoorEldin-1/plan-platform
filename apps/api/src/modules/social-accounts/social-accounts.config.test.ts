import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadSocialRuntime } from './social-accounts.config.js';

const keys = `k1:${randomBytes(32).toString('base64')}`;

describe('loadSocialRuntime', () => {
  it('is off without keys outside production', () => {
    expect(loadSocialRuntime({ NODE_ENV: 'test' })).toBeNull();
  });

  it('fails fast in production without keys', () => {
    expect(() => loadSocialRuntime({ NODE_ENV: 'production' })).toThrow(
      /SOCIAL_TOKEN_ENCRYPTION_KEYS/,
    );
  });

  it('refuses the mock provider in production', () => {
    expect(() =>
      loadSocialRuntime({
        NODE_ENV: 'production',
        SOCIAL_TOKEN_ENCRYPTION_KEYS: keys,
        SOCIAL_MOCK_PROVIDER_URL: 'http://mock:4900',
      }),
    ).toThrow(/must not be set in production/);
  });

  it('rejects malformed keys', () => {
    expect(() => loadSocialRuntime({ SOCIAL_TOKEN_ENCRYPTION_KEYS: 'k1:short' })).toThrow(
      /32 bytes/,
    );
  });

  it.each(['abc', '0', '-5', '1.5', '999999'])('rejects an invalid provider timeout (%s)', (v) => {
    expect(() =>
      loadSocialRuntime({
        SOCIAL_TOKEN_ENCRYPTION_KEYS: keys,
        SOCIAL_MOCK_PROVIDER_URL: 'http://localhost:4900',
        SOCIAL_MOCK_PROVIDER_TIMEOUT_MS: v,
      }),
    ).toThrow(/SOCIAL_MOCK_PROVIDER_TIMEOUT_MS/);
  });

  it('registers no adapter without the mock URL (real providers are not configured)', () => {
    const rt = loadSocialRuntime({ SOCIAL_TOKEN_ENCRYPTION_KEYS: keys });
    expect(rt?.adapters.size).toBe(0);
    expect(rt?.redirectUri).toBe('http://localhost:3000/studio/accounts/callback');
  });

  it('registers the mock adapter when configured outside production', () => {
    const rt = loadSocialRuntime({
      SOCIAL_TOKEN_ENCRYPTION_KEYS: keys,
      SOCIAL_MOCK_PROVIDER_URL: 'http://localhost:4900',
      APP_URL: 'https://app.example.com/',
    });
    expect([...(rt?.adapters.keys() ?? [])]).toEqual(['mock']);
    expect(rt?.redirectUri).toBe('https://app.example.com/studio/accounts/callback');
  });
});
