import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { withSystem, withTenant } from '@plan/database';
import {
  MeilisearchAdapter,
  PostgresSearchAdapter,
  indexUid,
  type SearchDocument,
} from '@plan/search';
import { runSearchAdapterContract } from '@plan/search/testing';
import type { ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import type { DocumentDetailDto, FolderDto, SearchHitDto } from './knowledge.service.js';

// Task 4.5: the search adapter seam. Postgres runs the shared adapter contract against the real schema (RLS, FKs);
// the knowledge endpoint is then driven with the tenant flag off / on against a real Meilisearch (CI service
// container: MEILISEARCH_URL / MEILISEARCH_API_KEY are mandatory for this suite).

const meiliUrl = process.env.MEILISEARCH_URL;
let h: OrgAccessHarness;
let meili: MeilisearchAdapter;
let n = 0;

beforeAll(async () => {
  if (!meiliUrl) throw new Error('MEILISEARCH_URL must be set for the search integration lane');
  meili = new MeilisearchAdapter({ url: meiliUrl, apiKey: process.env.MEILISEARCH_API_KEY });
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

const rich = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const toDoc = (r: {
  id: string;
  organizationId: string;
  kind: string;
  title: string;
  bodyText: string;
  departmentId: string | null;
  folderId: string | null;
  status: string;
  authorMembershipId: string;
  reviewerMembershipId: string | null;
  updatedAt: Date;
}): SearchDocument => ({
  ...r,
  kind: r.kind === 'article' ? 'article' : 'document',
  status: r.status as SearchDocument['status'],
});

const dbDocs = (orgId: string) =>
  withSystem((tx) => tx.knowledgeDocument.findMany({ where: { organizationId: orgId } }), {
    db: h.systemDb,
    context: { orgId },
  });

runSearchAdapterContract('postgres (real schema, RLS)', async () => ({
  adapter: new PostgresSearchAdapter((sql, params) =>
    withTenant(
      params[0] as string,
      randomUUID(),
      (tx) => tx.$queryRawUnsafe(sql, ...params) as Promise<unknown[]>,
      { db: h.db },
    ),
  ),
  newOrg: async () =>
    (await h.factories.org({ name: `Contract ${Date.now()}-${++n}`, defaultRoles: false })).id,
  newDepartment: async (org) => (await h.factories.department(org, { name: `D${++n}` })).id,
  newMembership: async (org) => {
    const user = await h.factories.user({ issuer: h.issuer.issuer });
    return (await h.factories.membership(org, user.id)).id;
  },
  put: async (docs) => {
    for (const d of docs)
      await withSystem(
        (tx) =>
          tx.knowledgeDocument.upsert({
            where: { id: d.id },
            create: {
              id: d.id,
              organizationId: d.organizationId,
              kind: d.kind,
              title: d.title,
              bodyText: d.bodyText,
              departmentId: d.departmentId,
              status: d.status,
              authorMembershipId: d.authorMembershipId,
              reviewerMembershipId: d.reviewerMembershipId,
            },
            update: { title: d.title, bodyText: d.bodyText, status: d.status },
          }),
        { db: h.systemDb, context: { orgId: d.organizationId } },
      );
  },
  remove: async (org, ids) => {
    await withSystem((tx) => tx.knowledgeDocument.deleteMany({ where: { id: { in: ids } } }), {
      db: h.systemDb,
      context: { orgId: org },
    });
  },
}));

describe('knowledge search through the adapter seam', () => {
  async function fixture() {
    const t = await h.freshOrg('SearchScale');
    const orgId = t.org.id;
    const d1 = (await h.factories.department(orgId, { name: 'S1' })).id;
    const d2 = (await h.factories.department(orgId, { name: 'S2' })).id;
    const owner = h.api.as(t.owner.user, orgId);
    const f1 = (await owner.post<FolderDto>('knowledge/folders', { name: 'F1', departmentId: d1 }))
      .body.id;
    const f2 = (await owner.post<FolderDto>('knowledge/folders', { name: 'F2', departmentId: d2 }))
      .body.id;
    const mk = async (title: string, folderId: string | null) => {
      const res = await owner.post<DocumentDetailDto>('knowledge/documents', {
        title,
        kind: 'document',
        folderId,
        body: rich('Handbook for the whole team'),
      });
      expect(res.status, res.text).toBe(201);
      return res.body;
    };
    const flag = async (on: boolean) => {
      const res = await owner.patch('settings/feature-flags', {
        flags: { 'search.meilisearch': on },
      });
      expect(res.status, res.text).toBe(200);
    };
    const hits = async (api: ActingClient, q: string) =>
      (
        await api.get<{ items: SearchHitDto[] }>(`knowledge/search?q=${encodeURIComponent(q)}`)
      ).body.items.map((i) => i.id);
    return { t, orgId, d1, d2, owner, f1, f2, mk, flag, hits };
  }
  const rebuild = async (orgId: string) => {
    await meili.reconcile(orgId, (await dbDocs(orgId)).map(toDoc));
    await meili.markReady(orgId);
  };
  const meiliIndexExists = async (orgId: string) =>
    (
      await fetch(`${meiliUrl}/indexes/${indexUid(orgId)}`, {
        headers: { authorization: `Bearer ${process.env.MEILISEARCH_API_KEY ?? ''}` },
      })
    ).status === 200;

  it('flag off (default): PostgreSQL answers and Meilisearch is never touched', async () => {
    const s = await fixture();
    const d = await s.mk('Flagoff narwhal guide', null);
    expect(await s.hits(s.owner, 'narwhal')).toEqual([d.id]);
    expect(await meiliIndexExists(s.orgId)).toBe(false);
  });

  it('turning the flag on enqueues a backfill event for the tenant (and a no-op change enqueues none)', async () => {
    const s = await fixture();
    const count = () =>
      withSystem(
        (tx) =>
          tx.outboxEvent.count({
            where: { organizationId: s.orgId, eventType: 'tenant.feature_flags.updated' },
          }),
        { db: h.systemDb, context: { orgId: s.orgId } },
      );
    await s.flag(true);
    expect(await count()).toBe(1);
    await s.flag(true);
    expect(await count()).toBe(1);
  });

  it('flag on but index not built yet: falls back to PostgreSQL instead of returning nothing', async () => {
    const s = await fixture();
    const d = await s.mk('Fallback pangolin guide', null);
    await s.flag(true);
    expect(await s.hits(s.owner, 'pangolin')).toEqual([d.id]);
  });

  it('flag on, index exists but the build is not complete (no ready marker): PostgreSQL answers, never the partial index', async () => {
    const s = await fixture();
    const one = await s.mk('Partial thylacine one', null);
    const two = await s.mk('Partial thylacine two', null);
    await s.flag(true);
    const rows = await dbDocs(s.orgId);
    await meili.index(s.orgId, [toDoc(rows.find((r) => r.id === one.id)!)]);
    expect((await s.hits(s.owner, 'thylacine')).sort()).toEqual([one.id, two.id].sort());
    await rebuild(s.orgId);
    expect((await s.hits(s.owner, 'thylacine')).sort()).toEqual([one.id, two.id].sort());
  });

  it('flag on and index built: Meilisearch supplies the candidates, the database row supplies the answer', async () => {
    const s = await fixture();
    const d = await s.mk('Indexed quoll guide', null);
    await s.flag(true);
    await rebuild(s.orgId);
    expect(await s.hits(s.owner, 'quoll')).toEqual([d.id]);
    // A term that exists only in the index (stale content): proves Meilisearch answered; the row still decides.
    const row = (await dbDocs(s.orgId)).find((r) => r.id === d.id)!;
    await meili.index(s.orgId, [{ ...toDoc(row), title: 'Stale marmoset heading' }]);
    expect(await s.hits(s.owner, 'marmoset')).toEqual([d.id]);
    const body = (await s.owner.get<{ items: SearchHitDto[] }>('knowledge/search?q=marmoset')).body
      .items[0];
    expect(body?.title).toBe('Indexed quoll guide');
  });

  it('never returns another tenant: a forged index entry for a foreign row is dropped by the permission recheck', async () => {
    const a = await fixture();
    const b = await fixture();
    const secret = await b.mk('Cross tenant wallaby secret', null);
    await a.flag(true);
    await rebuild(a.orgId);
    const foreign = (await dbDocs(b.orgId)).find((r) => r.id === secret.id)!;
    // Worst case: the index of A holds an entry that points at B's row (corrupt or malicious index write).
    await meili.index(a.orgId, [{ ...toDoc(foreign), organizationId: a.orgId }]);
    expect(await a.hits(a.owner, 'wallaby')).toEqual([]);
    expect(await b.hits(b.owner, 'wallaby')).toEqual([secret.id]);
  });

  it('a revoked grant stops matching at query time, before any reindex', async () => {
    const s = await fixture();
    const in1 = await s.mk('Grantless dingo one', s.f1);
    const in2 = await s.mk('Grantless dingo two', s.f2);
    const m = await s.t.addMember('department_manager', {
      scope: { type: 'department', id: s.d1 },
    });
    const second = await h.factories.grantRole(s.orgId, m.membership.id, 'department_manager', {
      type: 'department',
      id: s.d2,
    });
    const member = h.api.as(m.user, s.orgId);
    await s.flag(true);
    await rebuild(s.orgId);
    expect((await s.hits(member, 'dingo')).sort()).toEqual([in1.id, in2.id].sort());

    await withSystem(
      (tx) =>
        tx.membershipRoleGrant.update({
          where: { id: second.id },
          data: { revokedAt: new Date() },
        }),
      { db: h.systemDb, context: { orgId: s.orgId } },
    );
    // The index still holds both documents (no reindex ran): the live principal filters the second one out.
    expect(await s.hits(member, 'dingo')).toEqual([in1.id]);
    expect(
      (
        await meili.query({
          organizationId: s.orgId,
          visibility: { membershipId: randomUUID(), read: 'all', manage: 'all' },
          q: 'dingo',
          limit: 10,
        })
      )
        .map((x) => x.id)
        .sort(),
    ).toEqual([in1.id, in2.id].sort());
  });
});
