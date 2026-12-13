import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  featureFlagsCacheTtlMs,
  fetchEnabledFeatureFlags,
  invalidateFeatureFlagsCache,
  isFeatureOn,
} from './feature-flags';

const ORG = '11111111-1111-4111-8111-111111111111';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('fetchEnabledFeatureFlags', () => {
  beforeEach(() => invalidateFeatureFlagsCache());

  it('asks the API for the organization flags with the bearer token and org header', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json({ enabled: ['ai', 'search.meilisearch'] }));
    const flags = await fetchEnabledFeatureFlags('http://api/api/v1', 'tok', ORG, fetchImpl, {
      'x-fwd': '1',
    });
    expect(flags).toEqual(['ai', 'search.meilisearch']);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('http://api/api/v1/settings/feature-flags');
    expect(init.headers).toMatchObject({
      authorization: 'Bearer tok',
      'x-org-id': ORG,
      'x-fwd': '1',
    });
    expect(init.cache).toBe('no-store');
  });

  it('drops keys it does not know', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json({ enabled: ['ai', 'retired', 3] }));
    expect(await fetchEnabledFeatureFlags('http://api', 't', ORG, fetchImpl)).toEqual(['ai']);
  });

  it('an empty list means every feature is off (not "unknown")', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json({ enabled: [] }));
    expect(await fetchEnabledFeatureFlags('http://api', 't', ORG, fetchImpl)).toEqual([]);
  });

  const failClosed = (label: string, fetchImpl: typeof fetch) =>
    it(`fails closed (no flags on) on ${label}`, async () => {
      expect(await fetchEnabledFeatureFlags('http://api', 't', ORG, fetchImpl)).toEqual([]);
    });
  failClosed('a non-OK status', vi.fn().mockResolvedValue(json({}, 500)) as never);
  failClosed(
    'a body without an enabled list',
    vi.fn().mockResolvedValue(json({ nope: true })) as never,
  );
  failClosed(
    'a non-array enabled value',
    vi.fn().mockResolvedValue(json({ enabled: 'ai' })) as never,
  );
  failClosed('unparseable JSON', vi.fn().mockResolvedValue(new Response('not json')) as never);
  failClosed('a network failure', vi.fn().mockRejectedValue(new Error('down')) as never);
  failClosed(
    'a timeout',
    vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError')) as never,
  );

  it('does not cache a read that started before an invalidation', async () => {
    let release!: (r: Response) => void;
    const slow = vi.fn().mockReturnValueOnce(new Promise<Response>((r) => (release = r)));
    const p = fetchEnabledFeatureFlags('http://api', 't', ORG, slow);
    invalidateFeatureFlagsCache(ORG);
    release(json({ enabled: ['ai'] }));
    await p;
    const next = vi.fn().mockResolvedValue(json({ enabled: [] }));
    expect(await fetchEnabledFeatureFlags('http://api', 't', ORG, next)).toEqual([]);
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe('feature flag cache', () => {
  beforeEach(() => invalidateFeatureFlagsCache());
  const other = '22222222-2222-4222-8222-222222222222';

  it('answers from memory within the TTL and asks again after it', async () => {
    let t = 1000;
    const fetchImpl = vi.fn().mockImplementation(async () => json({ enabled: ['ai'] }));
    const get = (org = ORG) =>
      fetchEnabledFeatureFlags('http://api', 't', org, fetchImpl, {}, () => t);
    await get();
    await get();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await get(other); // another organization is its own entry
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    t += 3001;
    await get();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('invalidate forces a fresh read, and a failed read is not cached', async () => {
    const t = 1000;
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json({}, 500))
      .mockResolvedValue(json({ enabled: [] }));
    const get = () => fetchEnabledFeatureFlags('http://api', 't', ORG, fetchImpl, {}, () => t);
    expect(await get()).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await get()).toEqual([]);
    expect(await get()).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    invalidateFeatureFlagsCache(ORG);
    await get();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('parses the TTL setting, 0 turns the cache off', () => {
    expect(featureFlagsCacheTtlMs({})).toBe(3000);
    expect(featureFlagsCacheTtlMs({ FEATURE_FLAGS_CACHE_TTL_MS: '0' })).toBe(0);
    expect(featureFlagsCacheTtlMs({ FEATURE_FLAGS_CACHE_TTL_MS: '500' })).toBe(500);
    expect(featureFlagsCacheTtlMs({ FEATURE_FLAGS_CACHE_TTL_MS: 'x' })).toBe(3000);
  });

  it('isFeatureOn reads the enabled list', () => {
    expect(isFeatureOn(['ai'], 'ai')).toBe(true);
    expect(isFeatureOn([], 'ai')).toBe(false);
  });
});
