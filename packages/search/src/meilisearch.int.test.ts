import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { MeilisearchAdapter } from './meilisearch.js';
import { runSearchAdapterContract } from './contract.js';
import type { SearchDocument } from './types.js';

// Real Meilisearch (CI service container). MEILISEARCH_URL / MEILISEARCH_API_KEY are mandatory here.
const url = process.env.MEILISEARCH_URL;
const apiKey = process.env.MEILISEARCH_API_KEY;

const adapter = (): MeilisearchAdapter => {
  if (!url) throw new Error('MEILISEARCH_URL must be set for the Meilisearch integration lane');
  return new MeilisearchAdapter({ url, apiKey });
};

beforeAll(async () => {
  const res = await fetch(`${url}/health`);
  expect(res.ok).toBe(true);
});

runSearchAdapterContract('meilisearch', async () => {
  const a = adapter();
  return {
    adapter: a,
    newOrg: async () => randomUUID(),
    newDepartment: async () => randomUUID(),
    newMembership: async () => randomUUID(),
    put: async (docs) => {
      for (const org of new Set(docs.map((d) => d.organizationId)))
        await a.index(
          org,
          docs.filter((d) => d.organizationId === org),
        );
    },
    remove: async (org, ids) => a.delete(org, ids),
  };
});

const doc = (organizationId: string, title: string): SearchDocument => ({
  id: randomUUID(),
  organizationId,
  kind: 'document',
  title,
  bodyText: '',
  departmentId: null,
  folderId: null,
  status: 'published',
  authorMembershipId: randomUUID(),
  reviewerMembershipId: null,
  updatedAt: new Date(),
});

describe('Meilisearch reconcile', () => {
  it('makes the tenant index hold exactly the given documents and reports a first build', async () => {
    const a = adapter();
    const org = randomUUID();
    expect((await a.ensureIndex(org)).created).toBe(true);
    expect((await adapter().ensureIndex(org)).created).toBe(false);
    const keep = doc(org, 'dugong keep');
    const stale = doc(org, 'dugong stale');
    await a.index(org, [keep, stale]);
    await a.reconcile(org, [keep]);
    const vis = { membershipId: randomUUID(), read: 'all' as const, manage: 'all' as const };
    const hits = await a.query({ organizationId: org, visibility: vis, q: 'dugong', limit: 10 });
    expect(hits.map((h) => h.id)).toEqual([keep.id]);
  });

  it('keeps a per-tenant ready marker: absent until marked, idempotent, removable', async () => {
    const a = adapter();
    const org = randomUUID();
    expect(await a.isReady(org)).toBe(false);
    await a.ensureIndex(org);
    expect(await a.isReady(org)).toBe(false);
    await a.markReady(org);
    await a.markReady(org);
    expect(await a.isReady(org)).toBe(true);
    expect(await a.isReady(randomUUID())).toBe(false);
    await a.markNotReady(org);
    await a.markNotReady(org);
    expect(await a.isReady(org)).toBe(false);
  });

  it('creates the index and the ready marker idempotently under concurrent builders', async () => {
    const org = randomUUID();
    const builders = Array.from({ length: 6 }, () => adapter());
    await Promise.all(builders.map((b) => b.ensureIndex(org)));
    await Promise.all(builders.map((b) => b.markReady(org)));
    expect(await adapter().isReady(org)).toBe(true);
  });
});
