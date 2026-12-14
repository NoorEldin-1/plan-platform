import { describe, expect, it } from 'vitest';
import { DashboardCache, dashboardCacheKey } from './dashboards.cache.js';

const ORG_A = '00000000-0000-4000-8000-00000000000a';
const ORG_B = '00000000-0000-4000-8000-00000000000b';
const view = { today: '2026-12-13', filters: {}, projects: [['p1', true]], approvals: true };

describe('executive dashboard cache', () => {
  it('never serves one tenant the entry of another, even for an identical view', () => {
    const cache = new DashboardCache<string>(30_000);
    cache.set({ organizationId: ORG_A, view }, 'v1', 'dashboard of A');
    expect(cache.get({ organizationId: ORG_B, view }, 'v1')).toBeUndefined();
    expect(cache.get({ organizationId: ORG_A, view }, 'v1')).toBe('dashboard of A');
    expect(dashboardCacheKey({ organizationId: ORG_A, view })).not.toBe(
      dashboardCacheKey({ organizationId: ORG_B, view }),
    );
  });

  it('separates callers who see different projects or flags', () => {
    const cache = new DashboardCache<string>(30_000);
    cache.set({ organizationId: ORG_A, view }, 'v1', 'full view');
    for (const other of [
      { ...view, projects: [['p1', false]] },
      {
        ...view,
        projects: [
          ['p1', true],
          ['p2', true],
        ],
      },
      { ...view, approvals: false },
      { ...view, filters: { projectId: 'p1' } },
      { ...view, today: '2026-12-14' },
    ])
      expect(cache.get({ organizationId: ORG_A, view: other }, 'v1')).toBeUndefined();
  });

  it('drops an entry when the organization data version changes', () => {
    const cache = new DashboardCache<string>(30_000);
    cache.set({ organizationId: ORG_A, view }, 'v1', 'old');
    expect(cache.get({ organizationId: ORG_A, view }, 'v2')).toBeUndefined();
    expect(cache.get({ organizationId: ORG_A, view }, 'v1')).toBeUndefined();
  });

  it('expires entries after the TTL and is off with a zero TTL', () => {
    let now = 1_000;
    const cache = new DashboardCache<string>(30_000, () => now);
    cache.set({ organizationId: ORG_A, view }, 'v1', 'x');
    now += 29_999;
    expect(cache.get({ organizationId: ORG_A, view }, 'v1')).toBe('x');
    now += 1;
    expect(cache.get({ organizationId: ORG_A, view }, 'v1')).toBeUndefined();
    const off = new DashboardCache<string>(0);
    off.set({ organizationId: ORG_A, view }, 'v1', 'x');
    expect(off.get({ organizationId: ORG_A, view }, 'v1')).toBeUndefined();
  });

  it('is bounded', () => {
    const cache = new DashboardCache<number>(30_000);
    for (let i = 0; i < 600; i++) cache.set({ organizationId: ORG_A, view: { i } }, 'v', i);
    expect(cache.size).toBe(500);
    expect(cache.get({ organizationId: ORG_A, view: { i: 0 } }, 'v')).toBeUndefined();
    expect(cache.get({ organizationId: ORG_A, view: { i: 599 } }, 'v')).toBe(599);
  });
});
