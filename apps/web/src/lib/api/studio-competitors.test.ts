import { describe, expect, it, vi } from 'vitest';
import type { OrgTransport } from './org';
import {
  checkReason,
  createHttpStudioCompetitorsApi,
  followerChange,
  type Competitor,
} from './studio-competitors';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

const snap = (followers: number | null) => ({
  collectedAt: '2026-12-01T00:00:00Z',
  followers,
  mediaCount: 1,
  avgLikes: 1,
  avgComments: 1,
  sampledPosts: 1,
});

describe('createHttpStudioCompetitorsApi', () => {
  it('lists with only the set filters and unwraps items', async () => {
    const { t, request } = transport(200, { items: [{ id: 'c1' }] });
    const api = createHttpStudioCompetitorsApi(t);
    expect(await api.list({ brandId: 'b1', status: 'active' })).toEqual([{ id: 'c1' }]);
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/studio/competitors?brandId=b1&status=active',
      undefined,
    );
    await api.list();
    expect(request).toHaveBeenLastCalledWith('GET', '/studio/competitors', undefined);
  });

  it('follows, archives with the expected version and reads the provider matrix', async () => {
    const { t, request } = transport(200, { items: [], id: 'c/1' });
    const api = createHttpStudioCompetitorsApi(t);
    await api.create({ brandId: 'b1', provider: 'x', handle: 'rival' });
    expect(request).toHaveBeenLastCalledWith('POST', '/studio/competitors', {
      brandId: 'b1',
      provider: 'x',
      handle: 'rival',
    });
    await api.archive('c/1', 4);
    expect(request).toHaveBeenLastCalledWith('POST', '/studio/competitors/c%2F1/archive', {
      expectedVersion: 4,
    });
    expect(await api.providers()).toEqual([]);
    expect(request).toHaveBeenLastCalledWith('GET', '/studio/competitors/providers', undefined);
  });
});

describe('followerChange', () => {
  it('is the difference of the last two readings, or null when it cannot be told', () => {
    expect(followerChange({ latest: snap(105), previous: snap(100) })).toBe(5);
    expect(followerChange({ latest: snap(90), previous: snap(100) })).toBe(-10);
    expect(followerChange({ latest: snap(90), previous: null })).toBeNull();
    expect(followerChange({ latest: snap(null), previous: snap(1) })).toBeNull();
  });
});

describe('checkReason', () => {
  it('maps every stored status to a translation key', () => {
    const k = (s: string) => checkReason({ lastStatus: s } as Pick<Competitor, 'lastStatus'>);
    expect(k('ok')).toBe('ok');
    expect(k('skipped_capability')).toBe('notVerified');
    expect(k('skipped_no_adapter')).toBe('notConfigured');
    expect(k('something_else')).toBe('failed');
  });
});
