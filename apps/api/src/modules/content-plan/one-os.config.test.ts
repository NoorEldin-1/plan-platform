import { describe, expect, it } from 'vitest';
import { loadOneOsRuntime } from './one-os.config.js';

const key = `k1:${Buffer.alloc(32, 7).toString('base64')}`;
const env = (over: Record<string, string | undefined> = {}) => ({
  ONE_OS_API_URL: 'https://api.one.example/base/',
  SOCIAL_TOKEN_ENCRYPTION_KEYS: key,
  NODE_ENV: 'production',
  ...over,
});

describe('One OS settings', () => {
  it('are off without an address', () => {
    expect(loadOneOsRuntime({})).toBeNull();
    expect(loadOneOsRuntime(env({ ONE_OS_API_URL: ' ' }))).toBeNull();
  });
  it('take an https address and read every five minutes', () =>
    expect(loadOneOsRuntime(env())).toMatchObject({
      baseUrl: 'https://api.one.example/base',
      syncEveryMs: 300_000,
    }));
  it('allow plain http only away from production', () => {
    const http = { ONE_OS_API_URL: 'http://localhost:4910' };
    expect(() => loadOneOsRuntime(env(http))).toThrow(/https/);
    expect(loadOneOsRuntime(env({ ...http, NODE_ENV: 'test' }))).not.toBeNull();
  });
  it.each([
    { ONE_OS_API_URL: 'nonsense' },
    { ONE_OS_API_URL: 'ftp://one.example', NODE_ENV: 'test' },
    { ONE_OS_API_URL: 'https://user:pass@one.example' },
    { ONE_OS_API_URL: 'https://one.example/?key=1' },
    { SOCIAL_TOKEN_ENCRYPTION_KEYS: '' },
    { ONE_OS_SYNC_SECONDS: 'often' },
    { ONE_OS_SYNC_SECONDS: '0' },
  ])('refuse %j', (over) => expect(() => loadOneOsRuntime(env(over))).toThrow());
});
