import { randomUUID } from 'node:crypto';
import { withSystem, withTenant } from '@plan/database';
import { MeilisearchAdapter, type SearchVisibility } from '@plan/search';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createWorkerFeatureFlags } from '../feature-flags.js';
import { HandlerRegistry } from '../handlers/registry.js';
import type { OutboxRecord } from '../outbox/types.js';
import { createHarness, type Harness } from '../testing/harness.js';
import '../testing/provided.js';
import { createSearchIndexHandler, SEARCH_CONTENT_EVENTS } from './search-index.js';

// Task 4.5: the reindex consumer against a real database (RLS) and a real Meilisearch (CI service container).

const meiliUrl = process.env.MEILISEARCH_URL;
let h: Harness;
let adapter: MeilisearchAdapter;

beforeAll(async () => {
  if (!meiliUrl) throw new Error('MEILISEARCH_URL must be set for the search integration lane');
  adapter = new MeilisearchAdapter({ url: meiliUrl, apiKey: process.env.MEILISEARCH_API_KEY });
  h = await createHarness(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

const flagsOn = (orgId: string) =>
  withTenant(
    orgId,
    randomUUID(),
    (tx) =>
      tx.tenantFeatureFlag.create({
        data: { organizationId: orgId, key: 'search.meilisearch', enabled: true },
      }),
    { db: h.appDb },
  );

async function orgWithAuthor() {
  const orgId = await h.newOrg();
  const user = await h.factories.user();
  const m = await h.factories.membership(orgId, user.id);
  return { orgId, membershipId: m.id };
}

const putDoc = (orgId: string, authorMembershipId: string, title: string) =>
  withSystem(
    (tx) =>
      tx.knowledgeDocument.create({
        data: {
          organizationId: orgId,
          title,
          bodyText: 'body',
          status: 'published',
          authorMembershipId,
        },
      }),
    { db: h.systemDb, context: { orgId } },
  );

const event = (orgId: string, eventType: string, resourceId: string | null): OutboxRecord => ({
  id: randomUUID(),
  organizationId: orgId,
  eventType,
  resourceId,
  revision: 1,
  schemaVersion: 1,
  payload: {},
  correlationId: null,
  attempts: 1,
  createdAt: new Date(),
});

const handler = () =>
  createSearchIndexHandler({
    db: h.workerDb,
    adapter,
    flags: createWorkerFeatureFlags(h.workerDb, {}),
  });

const vis: SearchVisibility = { membershipId: randomUUID(), read: 'all', manage: 'all' };
const found = async (orgId: string, q: string) =>
  (await adapter.query({ organizationId: orgId, visibility: vis, q, limit: 20 }))
    .map((x) => x.id)
    .sort();

describe('search index handler', () => {
  it('registers without clashing with another consumer', () => {
    const r = new HandlerRegistry().register(handler());
    for (const t of SEARCH_CONTENT_EVENTS) expect(r.has(t)).toBe(true);
    expect(r.has('member.removed')).toBe(true);
  });

  it('does nothing while the tenant flag is off', async () => {
    const { orgId, membershipId } = await orgWithAuthor();
    const d = await putDoc(orgId, membershipId, 'Flagoff gecko');
    await handler().handle(event(orgId, 'knowledge.document.created', d.id));
    const res = await fetch(`${meiliUrl}/indexes/kb_${orgId.replaceAll('-', '')}`, {
      headers: { authorization: `Bearer ${process.env.MEILISEARCH_API_KEY ?? ''}` },
    });
    expect(res.status).toBe(404);
  });

  it('indexes the current row, is idempotent under replay and follows deletions', async () => {
    const { orgId, membershipId } = await orgWithAuthor();
    await flagsOn(orgId);
    const first = await putDoc(orgId, membershipId, 'Replay ibis alpha');
    const ev = event(orgId, 'knowledge.document.created', first.id);
    const second = await putDoc(orgId, membershipId, 'Replay ibis beta');
    // The first event builds the index (backfill: both rows land), replays change nothing.
    await handler().handle(ev);
    await handler().handle(ev);
    await handler().handle(event(orgId, 'knowledge.document.updated', first.id));
    expect(await found(orgId, 'ibis')).toEqual([first.id, second.id].sort());

    await withSystem((tx) => tx.knowledgeDocument.delete({ where: { id: second.id } }), {
      db: h.systemDb,
      context: { orgId },
    });
    await handler().handle(event(orgId, 'knowledge.document.archive', second.id));
    await handler().handle(event(orgId, 'knowledge.document.archive', second.id));
    expect(await found(orgId, 'ibis')).toEqual([first.id]);
  });

  it('refreshes the whole tenant index on an access change and drops stale entries', async () => {
    const { orgId, membershipId } = await orgWithAuthor();
    await flagsOn(orgId);
    const keep = await putDoc(orgId, membershipId, 'Access heron keep');
    await handler().handle(event(orgId, 'knowledge.document.created', keep.id));
    const ghost = { ...keep, id: randomUUID(), title: 'Access heron ghost' };
    await adapter.index(orgId, [
      {
        id: ghost.id,
        organizationId: orgId,
        kind: 'document',
        title: ghost.title,
        bodyText: '',
        departmentId: null,
        folderId: null,
        status: 'published',
        authorMembershipId: membershipId,
        reviewerMembershipId: null,
        updatedAt: new Date(),
      },
    ]);
    expect(await found(orgId, 'heron')).toHaveLength(2);
    await handler().handle(event(orgId, 'member.grant_revoked', null));
    expect(await found(orgId, 'heron')).toEqual([keep.id]);
  });

  it('keeps tenants apart: one tenant event never touches or reads another tenant index', async () => {
    const a = await orgWithAuthor();
    const b = await orgWithAuthor();
    await flagsOn(a.orgId);
    await flagsOn(b.orgId);
    const da = await putDoc(a.orgId, a.membershipId, 'Tenant kiwi A');
    const db = await putDoc(b.orgId, b.membershipId, 'Tenant kiwi B');
    await handler().handle(event(a.orgId, 'knowledge.document.created', da.id));
    await handler().handle(event(b.orgId, 'knowledge.document.created', db.id));
    // An event of A that names B's row id finds no row under A's RLS: nothing of B is indexed into A.
    await handler().handle(event(a.orgId, 'knowledge.document.updated', db.id));
    expect(await found(a.orgId, 'kiwi')).toEqual([da.id]);
    expect(await found(b.orgId, 'kiwi')).toEqual([db.id]);
  });

  it('backfills a tenant that turns the flag on, from the existing rows', async () => {
    const { orgId, membershipId } = await orgWithAuthor();
    const one = await putDoc(orgId, membershipId, 'Backfill okapi one');
    const two = await putDoc(orgId, membershipId, 'Backfill okapi two');
    // Flag still off: the flag event is ignored.
    await handler().handle(event(orgId, 'tenant.feature_flags.updated', null));
    await flagsOn(orgId);
    await handler().handle(event(orgId, 'tenant.feature_flags.updated', null));
    expect(await found(orgId, 'okapi')).toEqual([one.id, two.id].sort());
  });
});
