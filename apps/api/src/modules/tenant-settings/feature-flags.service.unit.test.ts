import { BUILTIN_FEATURE_FLAG_DEFAULTS } from '@plan/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FeatureFlagsService,
  loadFeatureFlagCacheTtlMs,
  loadFeatureFlagDefaults,
} from './feature-flags.service.js';

describe('loadFeatureFlagDefaults', () => {
  it('uses the built-ins when the environment is silent', () => {
    expect(loadFeatureFlagDefaults({})).toEqual(BUILTIN_FEATURE_FLAG_DEFAULTS);
  });

  it('applies FEATURE_FLAG_DEFAULTS and refuses typos', () => {
    expect(
      loadFeatureFlagDefaults({ FEATURE_FLAG_DEFAULTS: 'search.meilisearch=true,ai=false' }),
    ).toMatchObject({ 'search.meilisearch': true, ai: false, automation: true });
    expect(() =>
      loadFeatureFlagDefaults({ FEATURE_FLAG_DEFAULTS: 'serach.meilisearch=true' }),
    ).toThrow();
  });
});

describe('FeatureFlagsService.resolveIn', () => {
  it('merges the tenant rows over the platform defaults and ignores stale keys', async () => {
    const findMany = vi.fn().mockResolvedValue([
      { key: 'ai', enabled: false },
      { key: 'ai.external_providers', enabled: true },
      { key: 'retired.flag', enabled: true },
    ]);
    const service = new FeatureFlagsService({} as never, { ...BUILTIN_FEATURE_FLAG_DEFAULTS }, 0);
    const flags = await service.resolveIn({ tenantFeatureFlag: { findMany } } as never, 'org-1');
    expect(findMany).toHaveBeenCalledWith({
      where: { organizationId: 'org-1' },
      select: { key: true, enabled: true },
    });
    expect(flags).toMatchObject({ ai: false, 'ai.external_providers': true, automation: true });
    expect(flags).not.toHaveProperty('retired.flag');
  });

  it('exposes a copy of the platform defaults', () => {
    const service = new FeatureFlagsService({} as never, { ...BUILTIN_FEATURE_FLAG_DEFAULTS }, 0);
    const copy = service.platformDefaults();
    copy.ai = false;
    expect(service.platformDefaults().ai).toBe(true);
  });
});

describe('flag read cache', () => {
  afterEach(() => vi.useRealTimers());
  const ORG = '11111111-1111-4111-8111-111111111111';

  function setup(ttl: number, rows: { key: string; enabled: boolean }[]) {
    const findMany = vi.fn().mockImplementation(async () => rows);
    const tx = {
      tenantFeatureFlag: { findMany },
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([]),
    };
    const db = { $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
    const service = new FeatureFlagsService(db as never, { ...BUILTIN_FEATURE_FLAG_DEFAULTS }, ttl);
    return { service, db, rows };
  }

  it('reads the database once within the TTL and again after it', async () => {
    vi.useFakeTimers();
    const { service, db } = setup(5000, []);
    await service.resolve(ORG);
    await service.resolve(ORG);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5001);
    await service.resolve(ORG);
    expect(db.$transaction).toHaveBeenCalledTimes(2);
  });

  it('shows another instance change only after the TTL (the documented staleness bound)', async () => {
    vi.useFakeTimers();
    const { service, rows } = setup(5000, []);
    expect(await service.isEnabled(ORG, 'ai')).toBe(true);
    rows.push({ key: 'ai', enabled: false });
    expect(await service.isEnabled(ORG, 'ai')).toBe(true);
    vi.advanceTimersByTime(5001);
    expect(await service.isEnabled(ORG, 'ai')).toBe(false);
  });

  it('invalidate makes a local write visible at once, per organization', async () => {
    const { service, db, rows } = setup(5000, []);
    const other = '22222222-2222-4222-8222-222222222222';
    await service.resolve(ORG);
    await service.resolve(other);
    rows.push({ key: 'ai', enabled: false });
    service.invalidate(ORG);
    expect(await service.isEnabled(ORG, 'ai')).toBe(false);
    expect(await service.isEnabled(other, 'ai')).toBe(true); // still cached
    service.invalidate();
    expect(await service.isEnabled(other, 'ai')).toBe(false);
    expect(db.$transaction).toHaveBeenCalledTimes(4);
  });

  it('does not cache a read that started before an invalidation', async () => {
    const { service, db, rows } = setup(5000, []);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const inner = db.$transaction.getMockImplementation()!;
    db.$transaction.mockImplementationOnce(async (fn: (t: unknown) => unknown) => {
      const out = await inner(fn); // stale read (no rows yet)
      await gate;
      return out;
    });
    const pending = service.resolve(ORG);
    await Promise.resolve();
    rows.push({ key: 'ai', enabled: false });
    service.invalidate(ORG);
    release();
    await pending;
    expect(await service.isEnabled(ORG, 'ai')).toBe(false); // fresh read, not the stale cached one
  });

  it('a TTL of 0 disables the cache, and the returned map is a copy', async () => {
    const { service, db } = setup(0, []);
    const a = await service.resolve(ORG);
    a.ai = false;
    expect((await service.resolve(ORG)).ai).toBe(true);
    expect(db.$transaction).toHaveBeenCalledTimes(2);
  });

  it('parses FEATURE_FLAG_CACHE_TTL_MS strictly', () => {
    expect(loadFeatureFlagCacheTtlMs({})).toBe(5000);
    expect(loadFeatureFlagCacheTtlMs({ FEATURE_FLAG_CACHE_TTL_MS: '0' })).toBe(0);
    expect(loadFeatureFlagCacheTtlMs({ FEATURE_FLAG_CACHE_TTL_MS: '2500' })).toBe(2500);
    for (const bad of ['-1', 'abc', '1.5', '999999'])
      expect(() => loadFeatureFlagCacheTtlMs({ FEATURE_FLAG_CACHE_TTL_MS: bad })).toThrow();
  });
});
