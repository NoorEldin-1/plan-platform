import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadMeilisearchConfig } from './config.js';
import { MeilisearchAdapter, buildFilter, indexUid } from './meilisearch.js';
import { PostgresSearchAdapter } from './postgres.js';
import {
  SearchIndexMissingError,
  SearchTenantMismatchError,
  type SearchDocument,
} from './types.js';

const org = randomUUID();
const me = randomUUID();
const d1 = randomUUID();

describe('buildFilter', () => {
  it('always pins the organization and ANDs the visibility rule', () => {
    const f = buildFilter({
      organizationId: org,
      visibility: {
        membershipId: me,
        read: { departmentIds: [d1] },
        manage: { departmentIds: [d1] },
      },
      q: 'x',
      limit: 5,
    });
    expect(f).toBe(
      `organization_id = "${org}" AND (department_id IN ["${d1}"]) AND (status = "published" OR author_membership_id = "${me}" OR reviewer_membership_id = "${me}" OR (department_id IN ["${d1}"]))`,
    );
  });

  it('is null (nothing visible) when the caller may read no department', () => {
    expect(
      buildFilter({
        organizationId: org,
        visibility: { membershipId: me, read: { departmentIds: [] }, manage: 'all' },
        q: 'x',
        limit: 5,
      }),
    ).toBeNull();
  });

  it('drops the status clause for organization-wide managers and adds the kind', () => {
    expect(
      buildFilter({
        organizationId: org,
        visibility: { membershipId: me, read: 'all', manage: 'all' },
        q: 'x',
        kind: 'article',
        limit: 5,
      }),
    ).toBe(`organization_id = "${org}" AND kind = "article"`);
  });

  it('refuses anything that is not a UUID (no filter injection)', () => {
    expect(() =>
      buildFilter({
        organizationId: org,
        visibility: {
          membershipId: me,
          read: { departmentIds: ['a" OR 1=1 OR x = "'] },
          manage: 'all',
        },
        q: 'x',
        limit: 5,
      }),
    ).toThrow(TypeError);
    expect(() => indexUid('nope')).toThrow(TypeError);
  });
});

function fakeMeili() {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const indexes = new Set<string>();
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname + new URL(url).search;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method: init.method ?? 'GET', path, body });
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status });
    const m = path.match(/^\/indexes\/([^/?]+)/);
    if (init.method === 'GET' && m && !path.includes('/tasks')) {
      return indexes.has(m[1] as string)
        ? json(200, { uid: m[1] })
        : json(404, { code: 'index_not_found', message: 'nope' });
    }
    if (path === '/indexes' && init.method === 'POST') {
      indexes.add((body as { uid: string }).uid);
      return json(202, { taskUid: 1 });
    }
    if (path.startsWith('/tasks/')) return json(200, { status: 'succeeded' });
    if (path.endsWith('/search')) {
      return indexes.has(m?.[1] as string)
        ? json(200, {
            hits: [{ id: 'h1', _rankingScore: 0.5, _formatted: { body_text: 'a <<b>> c' } }],
          })
        : json(404, { code: 'index_not_found', message: 'nope' });
    }
    return json(202, { taskUid: 2 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl, indexes };
}

const sample = (organizationId: string): SearchDocument => ({
  id: randomUUID(),
  organizationId,
  kind: 'document',
  title: 't',
  bodyText: 'b',
  departmentId: null,
  folderId: null,
  status: 'published',
  authorMembershipId: me,
  reviewerMembershipId: null,
  updatedAt: new Date(),
});

describe('MeilisearchAdapter (local double)', () => {
  it('creates a tenant-named index with filterable attributes, then upserts', async () => {
    const f = fakeMeili();
    const a = new MeilisearchAdapter({
      url: 'http://m:7700',
      apiKey: 'k',
      fetch: f.fetchImpl,
      pollMs: 1,
    });
    await a.index(org, [sample(org)]);
    expect(f.indexes.has(indexUid(org))).toBe(true);
    const settings = f.calls.find((c) => c.method === 'PATCH');
    expect((settings?.body as { filterableAttributes: string[] }).filterableAttributes).toContain(
      'organization_id',
    );
    expect(f.calls.some((c) => c.path.startsWith(`/indexes/${indexUid(org)}/documents`))).toBe(
      true,
    );
    expect((await a.ensureIndex(org)).created).toBe(false);
  });

  it('treats a create that lost a race (index_already_exists task) as success', async () => {
    // Deterministic race: every existence check says "missing" (the other builder has not finished yet),
    // but the create task fails because the other builder's create landed first.
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      calls.push(`${init.method} ${path}`);
      const json = (status: number, data: unknown) =>
        new Response(JSON.stringify(data), { status });
      if (path === '/indexes' && init.method === 'POST') return json(202, { taskUid: 42 });
      if (path === '/tasks/42')
        return json(200, {
          status: 'failed',
          error: { code: 'index_already_exists', message: 'Index already exists' },
        });
      if (path.startsWith('/tasks/')) return json(200, { status: 'succeeded' });
      if (init.method === 'GET' || path.endsWith('/search'))
        return json(404, { code: 'index_not_found', message: 'nope' });
      return json(202, { taskUid: 7 });
    }) as unknown as typeof fetch;
    const a = new MeilisearchAdapter({ url: 'http://m:7700', fetch: fetchImpl, pollMs: 1 });
    await expect(a.markReady(org)).resolves.toBeUndefined();
    await expect(a.ensureIndex(org)).resolves.toEqual({ created: false });
    expect(calls.filter((c) => c === 'POST /indexes')).toHaveLength(2);
  });

  it('still surfaces any other failed create task', async () => {
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      const json = (status: number, data: unknown) =>
        new Response(JSON.stringify(data), { status });
      if (path === '/indexes' && init.method === 'POST') return json(202, { taskUid: 9 });
      if (path === '/tasks/9')
        return json(200, { status: 'failed', error: { code: 'internal', message: 'boom' } });
      return json(404, { code: 'index_not_found', message: 'nope' });
    }) as unknown as typeof fetch;
    const a = new MeilisearchAdapter({ url: 'http://m:7700', fetch: fetchImpl, pollMs: 1 });
    await expect(a.markReady(org)).rejects.toThrow(/boom/);
  });

  it('refuses documents of another tenant', async () => {
    const f = fakeMeili();
    const a = new MeilisearchAdapter({ url: 'http://m:7700', fetch: f.fetchImpl });
    await expect(a.index(org, [sample(randomUUID())])).rejects.toBeInstanceOf(
      SearchTenantMismatchError,
    );
    expect(f.calls).toHaveLength(0);
  });

  it('sends the mandatory filter and maps hits; a missing index is a typed error', async () => {
    const f = fakeMeili();
    const a = new MeilisearchAdapter({ url: 'http://m:7700', fetch: f.fetchImpl, pollMs: 1 });
    const args = {
      organizationId: org,
      visibility: { membershipId: me, read: 'all' as const, manage: 'all' as const },
      q: 'b',
      limit: 3,
    };
    await expect(a.query(args)).rejects.toBeInstanceOf(SearchIndexMissingError);
    await a.ensureIndex(org);
    const hits = await a.query(args);
    expect(hits).toEqual([{ id: 'h1', rank: 0.5, snippet: 'a <<b>> c' }]);
    const search = f.calls.filter((c) => c.path.endsWith('/search')).at(-1);
    expect((search?.body as { filter: string }).filter).toContain(`organization_id = "${org}"`);
  });

  it('returns nothing without calling Meilisearch when the caller can read nothing', async () => {
    const f = fakeMeili();
    const a = new MeilisearchAdapter({ url: 'http://m:7700', fetch: f.fetchImpl });
    const hits = await a.query({
      organizationId: org,
      visibility: { membershipId: me, read: { departmentIds: [] }, manage: 'all' },
      q: 'x',
      limit: 3,
    });
    expect(hits).toEqual([]);
    expect(f.calls).toHaveLength(0);
  });
});

describe('PostgresSearchAdapter', () => {
  it('short-circuits without a statement when nothing is readable and parameterises everything else', async () => {
    const seen: { sql: string; params: unknown[] }[] = [];
    const a = new PostgresSearchAdapter(async (sql, params) => {
      seen.push({ sql, params });
      return [];
    });
    await a.query({
      organizationId: org,
      visibility: { membershipId: me, read: { departmentIds: [] }, manage: 'all' },
      q: 'x',
      limit: 3,
    });
    expect(seen).toHaveLength(0);
    await a.query({
      organizationId: org,
      visibility: {
        membershipId: me,
        read: { departmentIds: [d1] },
        manage: { departmentIds: [] },
      },
      q: "x'; DROP TABLE y;--",
      limit: 3,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.sql).not.toContain('DROP');
    expect(seen[0]?.sql).toContain('"organization_id" = $1::uuid');
  });
});

describe('loadMeilisearchConfig', () => {
  it('is null without a URL, validates it, and demands a key in production', () => {
    expect(loadMeilisearchConfig({})).toBeNull();
    expect(loadMeilisearchConfig({ MEILISEARCH_URL: 'http://localhost:7700/' })).toEqual({
      url: 'http://localhost:7700',
      apiKey: undefined,
      searchKey: undefined,
    });
    expect(
      loadMeilisearchConfig({
        MEILISEARCH_URL: 'http://m',
        MEILISEARCH_SEARCH_KEY: 's',
        MEILISEARCH_API_KEY: 'a',
      }),
    ).toMatchObject({ apiKey: 'a', searchKey: 's' });
    expect(() => loadMeilisearchConfig({ MEILISEARCH_URL: 'ftp://x' })).toThrow();
    expect(() => loadMeilisearchConfig({ MEILISEARCH_URL: 'not a url' })).toThrow();
    expect(() =>
      loadMeilisearchConfig({ MEILISEARCH_URL: 'https://m', NODE_ENV: 'production' }),
    ).toThrow(/API_KEY/);
    expect(
      loadMeilisearchConfig({
        MEILISEARCH_URL: 'https://m',
        NODE_ENV: 'production',
        MEILISEARCH_API_KEY: 'k',
      })?.apiKey,
    ).toBe('k');
  });
});
