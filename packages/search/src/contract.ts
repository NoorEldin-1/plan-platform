import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { SearchAdapter, SearchDocument, SearchVisibility } from './types.js';

/** What the contract needs from an adapter's environment (the Postgres adapter reads rows, Meilisearch an index). */
export interface ContractHarness {
  adapter: SearchAdapter;
  newOrg(): Promise<string>;
  /** A department / membership that exists in the organization (the Postgres adapter reads real rows with FKs). */
  newDepartment(organizationId: string): Promise<string>;
  newMembership(organizationId: string): Promise<string>;
  /** Makes the documents searchable: upsert rows (Postgres) or index them (Meilisearch). Idempotent. */
  put(docs: SearchDocument[]): Promise<void>;
  /** Makes the document unsearchable: delete the row (Postgres) or call adapter.delete (Meilisearch). */
  remove(organizationId: string, ids: string[]): Promise<void>;
}

const mk = async (
  h: ContractHarness,
  organizationId: string,
  over: Partial<SearchDocument> = {},
): Promise<SearchDocument> => ({
  id: randomUUID(),
  organizationId,
  kind: 'document',
  title: 'Untitled',
  bodyText: '',
  departmentId: null,
  folderId: null,
  status: 'published',
  authorMembershipId: over.authorMembershipId ?? (await h.newMembership(organizationId)),
  reviewerMembershipId: null,
  updatedAt: new Date(),
  ...over,
});

const viewer = (over: Partial<SearchVisibility> = {}): SearchVisibility => ({
  membershipId: randomUUID(),
  read: 'all',
  manage: { departmentIds: [] },
  ...over,
});

/** Adapter contract: the same behaviour must hold for every SearchAdapter implementation. */
export function runSearchAdapterContract(
  name: string,
  setup: () => Promise<ContractHarness>,
): void {
  describe(`SearchAdapter contract: ${name}`, () => {
    const ids = async (
      h: ContractHarness,
      org: string,
      q: string,
      visibility: SearchVisibility,
      extra: { kind?: 'document' | 'article'; limit?: number } = {},
    ) =>
      (
        await h.adapter.query({
          organizationId: org,
          visibility,
          q,
          limit: extra.limit ?? 20,
          ...(extra.kind ? { kind: extra.kind } : {}),
        })
      )
        .map((x) => x.id)
        .sort();

    it('finds a published document with a marked snippet', async () => {
      const h = await setup();
      const org = await h.newOrg();
      const d = await mk(h, org, {
        title: 'Onboarding handbook',
        bodyText: 'Welcome aboard the quokka team',
      });
      await h.put([d]);
      const hits = await h.adapter.query({
        organizationId: org,
        visibility: viewer(),
        q: 'quokka',
        limit: 5,
      });
      expect(hits.map((x) => x.id)).toEqual([d.id]);
      expect(hits[0]?.snippet).toContain('<<');
    });

    it('never returns another organization documents', async () => {
      const h = await setup();
      const a = await h.newOrg();
      const b = await h.newOrg();
      const da = await mk(h, a, { title: 'wombat plan' });
      const db = await mk(h, b, { title: 'wombat secrets' });
      await h.put([da, db]);
      expect(await ids(h, a, 'wombat', viewer())).toEqual([da.id]);
      expect(await ids(h, b, 'wombat', viewer())).toEqual([db.id]);
    });

    it('applies the department read reach (organization-wide records need organization-wide read)', async () => {
      const h = await setup();
      const org = await h.newOrg();
      const d1 = await h.newDepartment(org);
      const d2 = await h.newDepartment(org);
      const orgWide = await mk(h, org, { title: 'axolotl orgwide' });
      const inD1 = await mk(h, org, { title: 'axolotl d1', departmentId: d1 });
      const inD2 = await mk(h, org, { title: 'axolotl d2', departmentId: d2 });
      await h.put([orgWide, inD1, inD2]);
      expect(await ids(h, org, 'axolotl', viewer({ read: 'all' }))).toEqual(
        [orgWide.id, inD1.id, inD2.id].sort(),
      );
      expect(await ids(h, org, 'axolotl', viewer({ read: { departmentIds: [d1] } }))).toEqual([
        inD1.id,
      ]);
      expect(await ids(h, org, 'axolotl', viewer({ read: { departmentIds: [] } }))).toEqual([]);
    });

    it('hides unpublished records from readers except the author, the reviewer and managers', async () => {
      const h = await setup();
      const org = await h.newOrg();
      const dept = await h.newDepartment(org);
      const author = await h.newMembership(org);
      const reviewer = await h.newMembership(org);
      const draft = await mk(h, org, {
        title: 'ocelot draft',
        status: 'draft',
        departmentId: dept,
        authorMembershipId: author,
        reviewerMembershipId: reviewer,
      });
      await h.put([draft]);
      const reader = viewer({ read: 'all' });
      expect(await ids(h, org, 'ocelot', reader)).toEqual([]);
      expect(await ids(h, org, 'ocelot', viewer({ membershipId: author }))).toEqual([draft.id]);
      expect(await ids(h, org, 'ocelot', viewer({ membershipId: reviewer }))).toEqual([draft.id]);
      expect(await ids(h, org, 'ocelot', viewer({ manage: { departmentIds: [dept] } }))).toEqual([
        draft.id,
      ]);
      expect(
        await ids(h, org, 'ocelot', viewer({ manage: { departmentIds: [randomUUID()] } })),
      ).toEqual([]);
      expect(await ids(h, org, 'ocelot', viewer({ manage: 'all' }))).toEqual([draft.id]);
    });

    it('filters by kind and honours the limit', async () => {
      const h = await setup();
      const org = await h.newOrg();
      const article = await mk(h, org, { kind: 'article', title: 'lemur article' });
      const plain = await mk(h, org, { kind: 'document', title: 'lemur document' });
      await h.put([article, plain]);
      expect(await ids(h, org, 'lemur', viewer(), { kind: 'article' })).toEqual([article.id]);
      expect(await ids(h, org, 'lemur', viewer(), { limit: 1 })).toHaveLength(1);
    });

    it('is idempotent and follows content changes and removals', async () => {
      const h = await setup();
      const org = await h.newOrg();
      const d = await mk(h, org, { title: 'tapir alpha' });
      await h.put([d]);
      await h.put([d]);
      expect(await ids(h, org, 'tapir', viewer())).toEqual([d.id]);
      await h.put([{ ...d, title: 'capybara beta', updatedAt: new Date() }]);
      expect(await ids(h, org, 'tapir', viewer())).toEqual([]);
      expect(await ids(h, org, 'capybara', viewer())).toEqual([d.id]);
      await h.remove(org, [d.id]);
      await h.remove(org, [d.id]);
      expect(await ids(h, org, 'capybara', viewer())).toEqual([]);
    });
  });
}
