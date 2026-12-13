import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { createDb, withSystem, withTenant, type PrismaClient } from '@plan/database';
import {
  crossTenantMatrix,
  expectForbidden,
  expectNotFound,
  expectUnauthorized,
  type MatrixResource,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import type { Actor } from '../organizations/actor.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import { ContentHooks, type MaterialEdit } from './content.hooks.js';
import type { AssetDetailDto } from './media.service.js';
import { MediaService } from './media.service.js';
import type { ContentVersionDto, PostDetailDto, PostSummaryDto } from './posts.service.js';
import { PostsService } from './posts.service.js';

// Task 3.2: ideas, posts, per-channel variants, frozen versions, the lifecycle, material edits and the media library
// against the real module stack and PostgreSQL.

let h: OrgAccessHarness;
let workerDb: PrismaClient;
let posts: PostsService;
let media: MediaService;
const edits: MaterialEdit[] = [];
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  workerDb = createDb({
    connectionString: inject('infra').workerUrl,
    max: 2,
    applicationName: 'content-test-worker',
  });
  posts = h.app.get(PostsService, { strict: false });
  media = h.app.get(MediaService, { strict: false });
  h.app.get(ContentHooks, { strict: false }).register({
    onMaterialEdit: async (_tx, _actor, e) => {
      edits.push(e);
    },
  });
});
afterAll(async () => {
  await workerDb?.$disconnect();
  await h?.close();
});
const k = makeKit(() => h);
const { as, expectErr, audit, outbox } = k;
const A = (): string => h.fx.orgA.id;
const mm = () => as('marketing_manager');
let seq = 0;
const uniq = (): string => `${Date.now()}-${++seq}`;

interface IdeaDto {
  id: string;
  status: string;
  version: number;
  postId: string | null;
}

async function mkBrand(): Promise<string> {
  const res = await mm().post<{ id: string }>('brands', {
    name: `Content brand ${uniq()}`,
    timezone: 'Africa/Cairo',
  });
  expect(res.status, res.text).toBe(201);
  return res.body.id;
}

async function mkAccount(
  brandId: string | null,
  over: Record<string, unknown> = {},
  org = h.fx.orgA,
): Promise<string> {
  const row = await withTenant(
    org.id,
    org.users.owner.id,
    (tx) =>
      tx.socialAccount.create({
        data: {
          organizationId: org.id,
          provider: 'mock',
          accountType: 'test',
          providerAccountId: `acct-${randomUUID()}`,
          displayName: 'Mock account',
          testMode: true,
          brandId,
          connectedByMembershipId: org.memberships.owner.id,
          ...over,
        },
      }),
    { db: h.db },
  );
  return row.id;
}

/** An asset with one version whose file is in the given scan state (fixture rows; the upload flow is 2.7's). */
async function mkAsset(
  brandId: string,
  kind: 'image' | 'video' | 'document' = 'image',
  fileStatus = 'clean',
): Promise<{ assetId: string; versionId: string; fileId: string }> {
  const res = await mm().post<AssetDetailDto>('content/media', {
    brandId,
    name: `Asset ${uniq()}`,
    kind,
  });
  expect(res.status, res.text).toBe(201);
  const assetId = res.body.id;
  const fileId = randomUUID();
  const versionId = randomUUID();
  const mime = kind === 'image' ? 'image/png' : kind === 'video' ? 'video/mp4' : 'application/pdf';
  const orgId = A();
  const memId = h.fx.orgA.memberships.marketing_manager.id;
  await withSystem(
    async (tx) => {
      await tx.$executeRaw`INSERT INTO files (id, organization_id, uploaded_by_membership_id, resource_type, resource_id, file_name, declared_mime, detected_mime, size_bytes, sha256, storage_key, status, scanned_at, expires_at, completed_at)
        VALUES (${fileId}::uuid, ${orgId}::uuid, ${memId}::uuid, 'media_asset', ${assetId}::uuid, 'pic.bin', ${mime}, ${mime}, 10, ${'a'.repeat(64)}, ${`k/${fileId}`}, ${fileStatus},
          ${fileStatus === 'clean' ? new Date() : null}, now(), now())`;
      await tx.$executeRaw`INSERT INTO media_asset_versions (id, organization_id, asset_id, version_no, file_id, created_by_membership_id)
        VALUES (${versionId}::uuid, ${orgId}::uuid, ${assetId}::uuid, 1, ${fileId}::uuid, ${memId}::uuid)`;
    },
    { db: h.systemDb, context: { orgId } },
  );
  return { assetId, versionId, fileId };
}

async function mkPost(
  brandId: string,
  over: Record<string, unknown> = {},
  api = mm(),
): Promise<PostDetailDto> {
  const res = await api.post<PostDetailDto>('content/posts', {
    brandId,
    title: `Post ${uniq()}`,
    caption: 'Hello world',
    ...over,
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

const actorOf = (role: string): Actor => {
  const o = h.fx.orgA;
  return {
    userId: o.users[role as keyof typeof o.users].id,
    organizationId: o.id,
    membershipId: o.memberships[role as keyof typeof o.memberships].id,
    principal: undefined as never,
  };
};

/** Approves like the approval engine of 3.3 will. */
async function approve(post: PostDetailDto): Promise<void> {
  const actor = actorOf('owner');
  await withTenant(
    A(),
    actor.userId,
    (tx) =>
      posts.engineTransition(tx, actor, post.id, 'approved', 'approval', {
        versionId: post.currentVersionId as string,
      }),
    { db: h.db },
  );
}

describe('401 / 400 / 403 / 404', () => {
  it.each([
    ['GET', 'content/ideas'],
    ['POST', 'content/ideas'],
    ['GET', `content/ideas/${uuid0}`],
    ['PATCH', `content/ideas/${uuid0}`],
    ['POST', `content/ideas/${uuid0}/convert`],
    ['GET', 'content/posts'],
    ['POST', 'content/posts'],
    ['GET', `content/posts/${uuid0}`],
    ['PATCH', `content/posts/${uuid0}`],
    ['POST', `content/posts/${uuid0}/validate`],
    ['POST', `content/posts/${uuid0}/submit`],
    ['POST', `content/posts/${uuid0}/transitions`],
    ['GET', `content/posts/${uuid0}/versions`],
    ['GET', `content/posts/${uuid0}/versions/${uuid0}`],
    ['GET', 'content/media'],
    ['POST', 'content/media'],
    ['GET', `content/media/${uuid0}`],
    ['PATCH', `content/media/${uuid0}`],
  ])('%s /%s without a token is 401', async (method, path) => {
    expectUnauthorized(
      await h.api.anonymous(A()).request(method, path, { body: method === 'GET' ? undefined : {} }),
    );
  });

  it('malformed ids are 400, unknown ids are 404', async () => {
    const o = as('owner');
    await expectErr(await o.get('content/posts/nope'), 400, 'INVALID_ID');
    await expectErr(await o.get('content/ideas/nope'), 400, 'INVALID_ID');
    await expectErr(await o.get('content/media/nope'), 400, 'INVALID_ID');
    await expectErr(await o.get(`content/posts/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(await o.get(`content/ideas/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(await o.get(`content/media/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(await o.get(`content/posts/${uuid0}/versions/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(
      await o.post('content/posts', { brandId: uuid0, title: 'x' }),
      404,
      'NOT_FOUND',
    );
  });

  it('a role without social.read is refused everywhere', async () => {
    const e = as('employee');
    expectForbidden(await e.get('content/posts'));
    expectForbidden(await e.get('content/ideas'));
    expectForbidden(await e.get('content/media'));
    expectForbidden(await e.post('content/posts', { brandId: uuid0, title: 'x' }));
  });

  it('an executive reads but cannot write; a publisher cannot create content', async () => {
    const brandId = await mkBrand();
    const post = await mkPost(brandId);
    for (const role of ['executive', 'publisher']) {
      const api = as(role);
      expect((await api.get('content/posts')).status).toBe(200);
      expectForbidden(await api.post('content/posts', { brandId, title: 'x' }));
      expectForbidden(await api.post('content/ideas', { brandId, title: 'x' }));
      expectForbidden(await api.post('content/media', { brandId, name: 'x', kind: 'image' }));
      expectForbidden(
        await api.patch(`content/posts/${post.id}`, { expectedVersion: 1, title: 'x' }),
      );
      expectForbidden(await api.post(`content/posts/${post.id}/submit`, {}));
    }
  });

  it('a body with unknown fields or a bad shape is 422', async () => {
    const brandId = await mkBrand();
    await expectErr(
      await mm().post('content/posts', { brandId, title: 'x', status: 'approved' }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await mm().post('content/posts', { brandId, title: ' ' }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await mm().post('content/posts', { brandId: 'x', title: 'x' }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await mm().post('content/media', { brandId, name: 'x', kind: 'audio' }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await mm().post(`content/posts/${uuid0}/transitions`, { to: 'approved' }),
      422,
      'VALIDATION_FAILED',
    );
  });
});

describe('brand visibility', () => {
  it('a content creator who is not a brand member sees 404, and a member can work', async () => {
    const brandId = await mkBrand();
    const post = await mkPost(brandId);
    const cd = as('creator_designer');
    await expectErr(await cd.get(`content/posts/${post.id}`), 404, 'NOT_FOUND');
    await expectErr(await cd.post('content/posts', { brandId, title: 'x' }), 404, 'NOT_FOUND');
    expect(
      (await cd.get<{ items: PostSummaryDto[] }>('content/posts')).body.items.some(
        (p) => p.id === post.id,
      ),
    ).toBe(false);
    const added = await mm().post(`brands/${brandId}/members`, {
      membershipId: h.fx.orgA.memberships.creator_designer.id,
    });
    expect(added.status, added.text).toBe(201);
    expect((await cd.get(`content/posts/${post.id}`)).status).toBe(200);
    const own = await cd.post<PostDetailDto>('content/posts', { brandId, title: 'Designer post' });
    expect(own.status, own.text).toBe(201);
  });

  it('an archived brand takes no new content', async () => {
    const brandId = await mkBrand();
    const b = await mm().get<{ version: number }>(`brands/${brandId}`);
    await mm().patch(`brands/${brandId}`, { expectedVersion: b.body.version, status: 'archived' });
    await expectErr(
      await mm().post('content/posts', { brandId, title: 'x' }),
      409,
      'BRAND_ARCHIVED',
    );
  });
});

describe('ideas', () => {
  it('creates, lists, updates (409 when stale) and converts into a draft post once', async () => {
    const brandId = await mkBrand();
    const created = await mm().post<IdeaDto>('content/ideas', {
      brandId,
      title: 'Ramadan teaser',
      description: 'Short video',
      targetDate: '2027-02-20',
    });
    expect(created.status, created.text).toBe(201);
    expect(created.body).toMatchObject({ status: 'open', version: 1 });
    expect((await audit(A(), 'content.idea.create')).length).toBeGreaterThan(0);
    const list = await mm().get<{ items: IdeaDto[] }>(`content/ideas?brandId=${brandId}`);
    expect(list.body.items.map((i) => i.id)).toContain(created.body.id);

    const upd = await mm().patch<IdeaDto>(`content/ideas/${created.body.id}`, {
      expectedVersion: 1,
      title: 'Ramadan teaser v2',
    });
    expect(upd.status, upd.text).toBe(200);
    await expectErr(
      await mm().patch(`content/ideas/${created.body.id}`, { expectedVersion: 1, title: 'z' }),
      409,
      'STALE_VERSION',
    );

    const conv = await mm().post<PostDetailDto>(`content/ideas/${created.body.id}/convert`, {});
    expect(conv.status, conv.text).toBe(201);
    expect(conv.body).toMatchObject({
      title: 'Ramadan teaser v2',
      status: 'draft',
      ideaId: created.body.id,
    });
    const after = await mm().get<IdeaDto>(`content/ideas/${created.body.id}`);
    expect(after.body).toMatchObject({ status: 'converted', postId: conv.body.id });
    await expectErr(
      await mm().post(`content/ideas/${created.body.id}/convert`, {}),
      409,
      'CONTENT_IDEA_NOT_OPEN',
    );
    await expectErr(
      await mm().patch(`content/ideas/${created.body.id}`, { expectedVersion: 2, title: 'x' }),
      409,
      'CONTENT_IDEA_NOT_OPEN',
    );
  });

  it('refuses a campaign of another brand (422)', async () => {
    const brandId = await mkBrand();
    const other = await mkBrand();
    const camp = await mm().post<{ id: string }>('campaigns', {
      brandId: other,
      name: `Camp ${uniq()}`,
      startDate: '2027-01-01',
      endDate: '2027-02-01',
    });
    expect(camp.status, camp.text).toBe(201);
    await expectErr(
      await mm().post('content/ideas', { brandId, title: 'x', campaignId: camp.body.id }),
      422,
      'REFERENCE_INVALID',
    );
  });
});

describe('list pagination and the monthly plan fields', () => {
  interface PageBody<T> {
    items: T[];
    total: number;
    page: number;
    pageSize: number;
  }

  it('pages ideas, assets and posts with a stable order and a total; bad paging is 422', async () => {
    const brandId = await mkBrand();
    for (let i = 0; i < 5; i++) {
      expect((await mm().post('content/ideas', { brandId, title: `Idea ${i}` })).status).toBe(201);
      expect(
        (await mm().post('content/media', { brandId, name: `Asset ${i}`, kind: 'image' })).status,
      ).toBe(201);
      await mkPost(brandId, { title: `Paged ${i}` });
    }
    for (const path of ['content/ideas', 'content/media', 'content/posts']) {
      const first = await mm().get<PageBody<{ id: string }>>(
        `${path}?brandId=${brandId}&status=all&pageSize=2&page=1`,
      );
      expect(first.status, first.text).toBe(200);
      expect(first.body).toMatchObject({ total: 5, page: 1, pageSize: 2 });
      expect(first.body.items).toHaveLength(2);
      const last = await mm().get<PageBody<{ id: string }>>(
        `${path}?brandId=${brandId}&status=all&pageSize=2&page=3`,
      );
      expect(last.body.items).toHaveLength(1);
      const seen = new Set<string>();
      for (const page of [1, 2, 3]) {
        const r = await mm().get<PageBody<{ id: string }>>(
          `${path}?brandId=${brandId}&status=all&pageSize=2&page=${page}`,
        );
        for (const i of r.body.items) seen.add(i.id);
      }
      expect(seen.size).toBe(5);
      const beyond = await mm().get<PageBody<{ id: string }>>(
        `${path}?brandId=${brandId}&status=all&pageSize=2&page=9`,
      );
      expect(beyond.body.items).toEqual([]);
      expect(beyond.body.total).toBe(5);
      for (const bad of ['page=0', 'pageSize=0', 'pageSize=101', 'page=x']) {
        await expectErr(await mm().get(`${path}?${bad}`), 422, 'VALIDATION_FAILED');
      }
    }
  });

  it('keeps the channels and pillar of an idea and refuses unknown channels (422)', async () => {
    const brandId = await mkBrand();
    const created = await mm().post<IdeaDto & { channels: string[]; pillar: string | null }>(
      'content/ideas',
      { brandId, title: 'Plan', channels: ['instagram', 'x'], pillar: 'Story' },
    );
    expect(created.status, created.text).toBe(201);
    expect(created.body).toMatchObject({ channels: ['instagram', 'x'], pillar: 'Story' });
    const upd = await mm().patch<{ channels: string[]; pillar: string | null }>(
      `content/ideas/${created.body.id}`,
      { expectedVersion: 1, channels: [], pillar: null, targetDate: '2027-03-09' },
    );
    expect(upd.body).toMatchObject({ channels: [], pillar: null });
    await expectErr(
      await mm().post('content/ideas', { brandId, title: 'x', channels: ['myspace'] }),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('org B never sees org A content in a page', async () => {
    const post = await mkPost(await mkBrand(), { title: `Only A ${uniq()}` });
    const orgB = h.fx.orgB;
    const res = await h.api
      .as(orgB.users.owner, orgB.id)
      .get<PageBody<{ id: string }>>('content/posts?pageSize=100');
    expect(res.status).toBe(200);
    expect(res.body.items.map((p) => p.id)).not.toContain(post.id);
  });
});

describe('media library', () => {
  it('creates an asset, lists and filters it, renames and archives it with optimistic locking', async () => {
    const brandId = await mkBrand();
    const res = await mm().post<AssetDetailDto>('content/media', {
      brandId,
      name: 'Hero shot',
      kind: 'image',
    });
    expect(res.status, res.text).toBe(201);
    expect(res.body).toMatchObject({ status: 'active', versionCount: 0, latestVersion: null });
    const list = await mm().get<{ items: AssetDetailDto[] }>(
      `content/media?brandId=${brandId}&kind=image&q=hero`,
    );
    expect(list.body.items.map((a) => a.id)).toEqual([res.body.id]);
    const renamed = await mm().patch<AssetDetailDto>(`content/media/${res.body.id}`, {
      expectedVersion: 1,
      name: 'Hero shot 2',
    });
    expect(renamed.body.name).toBe('Hero shot 2');
    await expectErr(
      await mm().patch(`content/media/${res.body.id}`, { expectedVersion: 1, name: 'x' }),
      409,
      'STALE_VERSION',
    );
    const arch = await mm().patch<AssetDetailDto>(`content/media/${res.body.id}`, {
      expectedVersion: 2,
      status: 'archived',
    });
    expect(arch.body.status).toBe('archived');
    const def = await mm().get<{ items: AssetDetailDto[] }>(`content/media?brandId=${brandId}`);
    expect(def.body.items).toEqual([]);
  });

  it('shows the versions with their file state', async () => {
    const brandId = await mkBrand();
    const a = await mkAsset(brandId, 'image', 'uploaded');
    const d = await mm().get<AssetDetailDto>(`content/media/${a.assetId}`);
    expect(d.body.versionCount).toBe(1);
    expect(d.body.versions[0]).toMatchObject({
      versionNo: 1,
      file: { id: a.fileId, status: 'uploaded', usable: false },
    });
  });

  it('a completed upload becomes the next version; a file of the wrong kind is refused (422)', async () => {
    const brandId = await mkBrand();
    const a = await mkAsset(brandId, 'image');
    const actor = actorOf('marketing_manager');
    const addFile = async (mime: string): Promise<string> => {
      const id = randomUUID();
      await withSystem(
        async (tx) => {
          await tx.$executeRaw`INSERT INTO files (id, organization_id, uploaded_by_membership_id, resource_type, resource_id, file_name, declared_mime, detected_mime, size_bytes, sha256, storage_key, status, expires_at, completed_at)
          VALUES (${id}::uuid, ${A()}::uuid, ${actor.membershipId}::uuid, 'media_asset', ${a.assetId}::uuid, 'n.bin', ${mime}, ${mime}, 5, ${'b'.repeat(64)}, ${`k/${id}`}, 'uploaded', now(), now())`;
        },
        { db: h.systemDb, context: { orgId: A() } },
      );
      return id;
    };
    const attach = (fileId: string) =>
      withTenant(
        A(),
        actor.userId,
        (tx) =>
          media.onFileAttached(tx, actor, {
            id: fileId,
            resourceType: 'media_asset',
            resourceId: a.assetId,
            fileName: 'n.bin',
          }),
        { db: h.db },
      );
    await expect(attach(await addFile('video/mp4'))).rejects.toMatchObject({
      response: { code: 'MEDIA_KIND_MISMATCH' },
    });
    await attach(await addFile('image/jpeg'));
    const d = await mm().get<AssetDetailDto>(`content/media/${a.assetId}`);
    expect(d.body.versions.map((v) => v.versionNo)).toEqual([2, 1]);
    expect((await outbox(A(), 'content.media.version_added')).length).toBeGreaterThan(0);
  });

  it('only the brand members see an asset', async () => {
    const brandId = await mkBrand();
    const a = await mkAsset(brandId);
    await expectErr(
      await as('creator_designer').get(`content/media/${a.assetId}`),
      404,
      'NOT_FOUND',
    );
  });
});

describe('posts and variants', () => {
  it('creates a draft with common media and a per-channel variant', async () => {
    const brandId = await mkBrand();
    const acct1 = await mkAccount(brandId);
    const acct2 = await mkAccount(brandId);
    const img = await mkAsset(brandId, 'image');
    const vid = await mkAsset(brandId, 'video');
    const post = await mkPost(brandId, {
      media: [{ assetVersionId: img.versionId }],
      variants: [
        { socialAccountId: acct1 },
        { socialAccountId: acct2, copy: 'Short copy', media: [{ assetVersionId: vid.versionId }] },
      ],
    });
    expect(post).toMatchObject({ status: 'draft', revision: 1, version: 1 });
    const v1 = post.variants.find((v) => v.socialAccountId === acct1);
    const v2 = post.variants.find((v) => v.socialAccountId === acct2);
    expect(v1).toMatchObject({ effectiveCopy: 'Hello world', mediaMode: 'inherit' });
    expect(v1?.effectiveMedia.map((m) => m.assetVersionId)).toEqual([img.versionId]);
    expect(v2).toMatchObject({
      copy: 'Short copy',
      effectiveCopy: 'Short copy',
      mediaMode: 'custom',
    });
    expect(v2?.effectiveMedia.map((m) => m.assetVersionId)).toEqual([vid.versionId]);
    expect(post.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect((await outbox(A(), 'content.post.created')).some((e) => e.resourceId === post.id)).toBe(
      true,
    );
    const list = await mm().get<{ items: PostSummaryDto[] }>(`content/posts?brandId=${brandId}`);
    expect(list.body.items[0]?.targets).toHaveLength(2);
  });

  it('rejects an account of another brand, an unassigned account, foreign media and duplicates (422)', async () => {
    const brandId = await mkBrand();
    const other = await mkBrand();
    const foreignAcct = await mkAccount(other);
    const unassigned = await mkAccount(null);
    const foreignMedia = await mkAsset(other);
    await expectErr(
      await mm().post('content/posts', {
        brandId,
        title: 'x',
        variants: [{ socialAccountId: foreignAcct }],
      }),
      422,
      'REFERENCE_INVALID',
    );
    await expectErr(
      await mm().post('content/posts', {
        brandId,
        title: 'x',
        variants: [{ socialAccountId: unassigned }],
      }),
      422,
      'REFERENCE_INVALID',
    );
    await expectErr(
      await mm().post('content/posts', {
        brandId,
        title: 'x',
        media: [{ assetVersionId: foreignMedia.versionId }],
      }),
      422,
      'MEDIA_ASSET_NOT_IN_BRAND',
    );
    await expectErr(
      await mm().post('content/posts', { brandId, title: 'x', media: [{ assetVersionId: uuid0 }] }),
      422,
      'REFERENCE_INVALID',
    );
    const mine = await mkAsset(brandId);
    await expectErr(
      await mm().post('content/posts', {
        brandId,
        title: 'x',
        media: [{ assetVersionId: mine.versionId }, { assetVersionId: mine.versionId }],
      }),
      422,
      'VALIDATION_FAILED',
    );
    const acct = await mkAccount(brandId);
    await expectErr(
      await mm().post('content/posts', {
        brandId,
        title: 'x',
        variants: [{ socialAccountId: acct }, { socialAccountId: acct }],
      }),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('refuses archived media (409)', async () => {
    const brandId = await mkBrand();
    const a = await mkAsset(brandId);
    await mm().patch(`content/media/${a.assetId}`, { expectedVersion: 1, status: 'archived' });
    await expectErr(
      await mm().post('content/posts', {
        brandId,
        title: 'x',
        media: [{ assetVersionId: a.versionId }],
      }),
      409,
      'MEDIA_ASSET_ARCHIVED',
    );
  });

  it('validate reports channel problems without changing anything', async () => {
    const brandId = await mkBrand();
    const yt = await mkAccount(brandId, {
      provider: 'youtube',
      accountType: 'channel',
      testMode: false,
    });
    const post = await mkPost(brandId, { variants: [{ socialAccountId: yt }] });
    const res = await mm().post<{ valid: boolean; issues: { code: string }[] }>(
      `content/posts/${post.id}/validate`,
      {},
    );
    expect(res.status).toBe(200);
    expect(res.body.valid).toBe(false);
    expect(res.body.issues.map((i) => i.code)).toContain('MEDIA_REQUIRED');
    const again = await mm().get<PostDetailDto>(`content/posts/${post.id}`);
    expect(again.body.version).toBe(post.version);
  });
});

describe('posts by id', () => {
  it('looks posts up by id beyond the list limit, hides foreign and hidden ones, and rejects bad ids', async () => {
    const brandId = await mkBrand();
    const one = await mkPost(brandId);
    const two = await mkPost(brandId);
    const got = await mm().get<{ items: PostSummaryDto[] }>(
      `content/posts?ids=${one.id},${two.id.toUpperCase()}`,
    );
    expect(got.status, got.text).toBe(200);
    expect(got.body.items.map((p) => p.id).sort()).toEqual([one.id, two.id].sort());
    // an id that does not exist (or belongs to nobody visible) is simply absent
    const missing = await mm().get<{ items: PostSummaryDto[] }>(
      `content/posts?ids=${one.id},${randomUUID()}`,
    );
    expect(missing.body.items.map((p) => p.id)).toEqual([one.id]);
    // a creator who is not a member of the brand does not get the title
    const hidden = await as('creator_designer').get<{ items: PostSummaryDto[] }>(
      `content/posts?ids=${one.id}`,
    );
    expect(hidden.body.items).toEqual([]);
    // another organization's post is never returned
    const other = await h.api
      .as(h.fx.orgB.users.owner, h.fx.orgB.id)
      .get<{ items: PostSummaryDto[] }>(`content/posts?ids=${one.id}`);
    expect(other.body.items).toEqual([]);
    await expectErr(await mm().get('content/posts?ids=not-an-id'), 422, 'VALIDATION_FAILED');
    await expectErr(await mm().get('content/posts?ids='), 422, 'VALIDATION_FAILED');
    const tooMany = Array.from({ length: 101 }, () => randomUUID()).join(',');
    await expectErr(await mm().get(`content/posts?ids=${tooMany}`), 422, 'VALIDATION_FAILED');
  });
});

describe('submit and frozen versions', () => {
  it('is blocked (422) with no targets, a disconnected account or media that is not clean', async () => {
    const brandId = await mkBrand();
    const empty = await mkPost(brandId);
    const res = await mm().post(`content/posts/${empty.id}/submit`, {});
    const e = await expectErr(res, 422, 'CONTENT_VALIDATION_BLOCKED');
    expect(JSON.stringify(e.details)).toContain('NO_TARGETS');

    const acct = await mkAccount(brandId);
    const pending = await mkAsset(brandId, 'image', 'uploaded');
    const withMedia = await mkPost(brandId, {
      variants: [{ socialAccountId: acct }],
      media: [{ assetVersionId: pending.versionId }],
    });
    const e2 = await expectErr(
      await mm().post(`content/posts/${withMedia.id}/submit`, {}),
      422,
      'CONTENT_VALIDATION_BLOCKED',
    );
    expect(JSON.stringify(e2.details)).toContain('MEDIA_NOT_READY');

    const revoked = await mkAccount(brandId, { status: 'disconnected' });
    const p3 = await mkPost(brandId, { variants: [{ socialAccountId: revoked }] });
    const e3 = await expectErr(
      await mm().post(`content/posts/${p3.id}/submit`, {}),
      422,
      'CONTENT_VALIDATION_BLOCKED',
    );
    expect(JSON.stringify(e3.details)).toContain('ACCOUNT_NOT_CONNECTED');
  });

  it('freezes the exact copy and media, moves the post to review, and emits the freeze event', async () => {
    const brandId = await mkBrand();
    const acct = await mkAccount(brandId);
    const img = await mkAsset(brandId, 'image');
    const post = await mkPost(brandId, {
      variants: [{ socialAccountId: acct, copy: 'Channel copy' }],
      media: [{ assetVersionId: img.versionId }],
    });
    const res = await mm().post<PostDetailDto>(`content/posts/${post.id}/submit`, {});
    expect(res.status, res.text).toBe(200);
    expect(res.body.status).toBe('in_review');
    expect(res.body.currentVersionId).toBeTruthy();
    expect(res.body.revision).toBe(1);

    const v = await mm().get<ContentVersionDto>(
      `content/posts/${post.id}/versions/${res.body.currentVersionId}`,
    );
    expect(v.body).toMatchObject({ versionNo: 1, revision: 1, current: true });
    expect(v.body.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(v.body.snapshot?.variants[0]).toMatchObject({
      socialAccountId: acct,
      copy: 'Channel copy',
      media: [{ assetVersionId: img.versionId, fileId: img.fileId, sha256: 'a'.repeat(64) }],
    });
    const list = await mm().get<{ items: ContentVersionDto[] }>(
      `content/posts/${post.id}/versions`,
    );
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]?.snapshot).toBeUndefined();
    const ev = (await outbox(A(), 'content.version.frozen')).find((e) => e.resourceId === post.id);
    expect(ev?.payload).toMatchObject({ versionId: res.body.currentVersionId, revision: 1 });

    await expectErr(
      await mm().post(`content/posts/${post.id}/submit`, {}),
      409,
      'CONTENT_INVALID_TRANSITION',
    );
    await expectErr(
      await mm().post(`content/posts/${post.id}/submit`, { expectedVersion: 99 }),
      409,
      'STALE_VERSION',
    );
  });

  it('a frozen version cannot be changed or deleted, even by the database role of the app', async () => {
    const brandId = await mkBrand();
    const acct = await mkAccount(brandId);
    const post = await mkPost(brandId, { variants: [{ socialAccountId: acct }] });
    const sub = await mm().post<PostDetailDto>(`content/posts/${post.id}/submit`, {});
    const id = sub.body.currentVersionId as string;
    await expect(
      withTenant(
        A(),
        h.fx.orgA.users.owner.id,
        (tx) =>
          tx.$executeRaw`UPDATE content_versions SET content_hash = ${'0'.repeat(64)} WHERE id = ${id}::uuid`,
        { db: h.db },
      ),
    ).rejects.toThrow();
    await expect(
      withTenant(
        A(),
        h.fx.orgA.users.owner.id,
        (tx) => tx.$executeRaw`DELETE FROM content_versions WHERE id = ${id}::uuid`,
        { db: h.db },
      ),
    ).rejects.toThrow();
  });
});

describe('material edits invalidate what was reviewed or scheduled', () => {
  async function approvedPost() {
    const brandId = await mkBrand();
    const acct = await mkAccount(brandId);
    const post = await mkPost(brandId, { variants: [{ socialAccountId: acct }] });
    const sub = await mm().post<PostDetailDto>(`content/posts/${post.id}/submit`, {});
    await approve(sub.body);
    const cur = await mm().get<PostDetailDto>(`content/posts/${post.id}`);
    expect(cur.body).toMatchObject({
      status: 'approved',
      approvedVersionId: sub.body.currentVersionId,
    });
    return { brandId, acct, post: cur.body };
  }

  it('a caption edit bumps the revision, drops the approval, reopens production, and notifies hooks and outbox', async () => {
    const { post } = await approvedPost();
    edits.length = 0;
    const res = await mm().patch<PostDetailDto>(`content/posts/${post.id}`, {
      expectedVersion: post.version,
      caption: 'A different caption',
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({
      status: 'in_production',
      revision: post.revision + 1,
      currentVersionId: null,
      approvedVersionId: null,
    });
    expect(edits).toEqual([
      expect.objectContaining({
        postId: post.id,
        fromRevision: 1,
        toRevision: 2,
        fromStatus: 'approved',
        toStatus: 'in_production',
        invalidatedVersionId: post.currentVersionId,
        reason: 'edit',
      }),
    ]);
    const ev = (await outbox(A(), 'content.post.material_edit')).find(
      (e) => e.resourceId === post.id,
    );
    expect(ev?.payload).toMatchObject({
      fromRevision: 1,
      toRevision: 2,
      invalidatedVersionId: post.currentVersionId,
    });
    // the old version is still readable, but no longer current
    const old = await mm().get<ContentVersionDto>(
      `content/posts/${post.id}/versions/${post.currentVersionId}`,
    );
    expect(old.body.current).toBe(false);
    // and fresh review needs a fresh submission
    const again = await mm().post<PostDetailDto>(`content/posts/${post.id}/submit`, {});
    expect(again.body).toMatchObject({ status: 'in_review', revision: 2 });
    const versions = await mm().get<{ items: ContentVersionDto[] }>(
      `content/posts/${post.id}/versions`,
    );
    expect(versions.body.items.map((v) => v.versionNo)).toEqual([2, 1]);
  });

  it('editing the targets or the media is material; editing the title or due date is not', async () => {
    const { brandId, post } = await approvedPost();
    edits.length = 0;
    const t = await mm().patch<PostDetailDto>(`content/posts/${post.id}`, {
      expectedVersion: post.version,
      title: 'Renamed',
      brief: 'New brief',
      dueAt: '2027-01-05T10:00:00Z',
    });
    expect(t.status, t.text).toBe(200);
    expect(t.body).toMatchObject({ status: 'approved', revision: 1, title: 'Renamed' });
    expect(edits).toEqual([]);
    // the same caption again is not an edit either
    const same = await mm().patch<PostDetailDto>(`content/posts/${post.id}`, {
      expectedVersion: t.body.version,
      caption: post.caption,
    });
    expect(same.body).toMatchObject({ status: 'approved', revision: 1 });

    const img = await mkAsset(brandId);
    const m = await mm().patch<PostDetailDto>(`content/posts/${post.id}`, {
      expectedVersion: same.body.version,
      media: [{ assetVersionId: img.versionId }],
    });
    expect(m.body).toMatchObject({ status: 'in_production', revision: 2 });
    expect(edits).toHaveLength(1);
    const none = await mm().patch<PostDetailDto>(`content/posts/${post.id}`, {
      expectedVersion: m.body.version,
      variants: [],
    });
    expect(none.body.revision).toBe(3);
    expect(none.body.variants).toEqual([]);
  });

  it('a draft stays a draft but its revision still moves', async () => {
    const brandId = await mkBrand();
    const post = await mkPost(brandId);
    const res = await mm().patch<PostDetailDto>(`content/posts/${post.id}`, {
      expectedVersion: 1,
      caption: 'New',
    });
    expect(res.body).toMatchObject({ status: 'draft', revision: 2 });
    await expectErr(
      await mm().patch(`content/posts/${post.id}`, { expectedVersion: 1, caption: 'again' }),
      409,
      'STALE_VERSION',
    );
  });

  it('reopening an approved post to production invalidates it like an edit', async () => {
    const { post } = await approvedPost();
    edits.length = 0;
    const res = await mm().post<PostDetailDto>(`content/posts/${post.id}/transitions`, {
      to: 'in_production',
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({
      status: 'in_production',
      revision: 2,
      approvedVersionId: null,
    });
    expect(edits[0]).toMatchObject({ reason: 'reopen', fromStatus: 'approved' });
  });
});

describe('lifecycle rules', () => {
  it('people may only reopen or cancel; every other move is refused by the state machine', async () => {
    const brandId = await mkBrand();
    const acct = await mkAccount(brandId);
    const post = await mkPost(brandId, { variants: [{ socialAccountId: acct }] });
    await expectErr(
      await mm().post(`content/posts/${post.id}/transitions`, {
        to: 'in_production',
        expectedVersion: 9,
      }),
      409,
      'STALE_VERSION',
    );
    const prod = await mm().post<PostDetailDto>(`content/posts/${post.id}/transitions`, {
      to: 'in_production',
    });
    expect(prod.body.status).toBe('in_production');
    await expectErr(
      await mm().post(`content/posts/${post.id}/transitions`, { to: 'in_production' }),
      409,
      'CONTENT_INVALID_TRANSITION',
    );
    const cancelled = await mm().post<PostDetailDto>(`content/posts/${post.id}/transitions`, {
      to: 'cancelled',
    });
    expect(cancelled.body.status).toBe('cancelled');
    expect(
      (await outbox(A(), 'content.post.status_changed')).some((e) => e.resourceId === post.id),
    ).toBe(true);
    await expectErr(
      await mm().patch(`content/posts/${post.id}`, {
        expectedVersion: cancelled.body.version,
        title: 'x',
      }),
      409,
      'CONTENT_POST_LOCKED',
    );
    await expectErr(
      await mm().post(`content/posts/${post.id}/submit`, {}),
      409,
      'CONTENT_INVALID_TRANSITION',
    );
    await expectErr(
      await mm().post(`content/posts/${post.id}/transitions`, { to: 'cancelled' }),
      409,
      'CONTENT_INVALID_TRANSITION',
    );
  });

  it('the engine binds approvals to the current frozen version and schedules to the revision', async () => {
    const brandId = await mkBrand();
    const acct = await mkAccount(brandId);
    const post = await mkPost(brandId, { variants: [{ socialAccountId: acct }] });
    const sub = await mm().post<PostDetailDto>(`content/posts/${post.id}/submit`, {});
    const actor = actorOf('owner');
    const run = (fn: Parameters<typeof withTenant>[2]) =>
      withTenant(A(), actor.userId, fn as never, { db: h.db });
    // wrong version
    await expect(
      run((tx) =>
        posts.engineTransition(tx as never, actor, post.id, 'approved', 'approval', {
          versionId: uuid0,
        }),
      ),
    ).rejects.toMatchObject({ response: { code: 'CONTENT_VERSION_STALE' } });
    // a person cannot decide a review
    await expect(
      run((tx) =>
        posts.engineTransition(tx as never, actor, post.id, 'approved', 'author' as never, {
          versionId: sub.body.currentVersionId as string,
        }),
      ),
    ).rejects.toMatchObject({ response: { code: 'CONTENT_INVALID_TRANSITION' } });
    await approve(sub.body);
    // stale revision cannot be scheduled
    await expect(
      run((tx) =>
        posts.engineTransition(tx as never, actor, post.id, 'scheduled', 'publisher', {
          revision: 7,
        }),
      ),
    ).rejects.toMatchObject({ response: { code: 'CONTENT_VERSION_STALE' } });
    const scheduled = await run((tx) =>
      posts.engineTransition(tx as never, actor, post.id, 'scheduled', 'publisher', {
        revision: 1,
      }),
    );
    expect((scheduled as { status: string }).status).toBe('scheduled');
    // editing a scheduled post invalidates the schedule
    edits.length = 0;
    const cur = await mm().get<PostDetailDto>(`content/posts/${post.id}`);
    const edit = await mm().patch<PostDetailDto>(`content/posts/${post.id}`, {
      expectedVersion: cur.body.version,
      caption: 'Changed after scheduling',
    });
    expect(edit.body).toMatchObject({ status: 'in_production', revision: 2 });
    expect(edits[0]).toMatchObject({ fromStatus: 'scheduled' });
  });

  it('published content keeps its version: the database refuses changes to it', async () => {
    const brandId = await mkBrand();
    const acct = await mkAccount(brandId);
    const post = await mkPost(brandId, { variants: [{ socialAccountId: acct }] });
    const sub = await mm().post<PostDetailDto>(`content/posts/${post.id}/submit`, {});
    await approve(sub.body);
    const actor = actorOf('owner');
    for (const [to, opts] of [
      ['scheduled', { revision: 1 }],
      ['publishing', { revision: 1 }],
      ['published', {}],
    ] as const) {
      await withTenant(
        A(),
        actor.userId,
        (tx) => posts.engineTransition(tx, actor, post.id, to, 'publisher', opts),
        { db: h.db },
      );
    }
    const done = await mm().get<PostDetailDto>(`content/posts/${post.id}`);
    expect(done.body.status).toBe('published');
    await expectErr(
      await mm().patch(`content/posts/${post.id}`, {
        expectedVersion: done.body.version,
        caption: 'x',
      }),
      409,
      'CONTENT_POST_LOCKED',
    );
    await expect(
      withTenant(
        A(),
        actor.userId,
        (tx) =>
          tx.$executeRaw`UPDATE content_posts SET caption = 'tampered' WHERE id = ${post.id}::uuid`,
        { db: h.db },
      ),
    ).rejects.toThrow();
  });
});

describe('publisher binding, limits and the worker path', () => {
  it('claiming a post for publishing needs the revision the schedule was made for', async () => {
    const brandId = await mkBrand();
    const acct = await mkAccount(brandId);
    const post = await mkPost(brandId, { variants: [{ socialAccountId: acct }] });
    const sub = await mm().post<PostDetailDto>(`content/posts/${post.id}/submit`, {});
    await approve(sub.body);
    const actor = actorOf('owner');
    const step = (to: 'scheduled' | 'publishing', revision?: number) =>
      withTenant(
        A(),
        actor.userId,
        (tx) =>
          posts.engineTransition(tx, actor, post.id, to, 'publisher', {
            ...(revision !== undefined ? { revision } : {}),
          }),
        { db: h.db },
      );
    await step('scheduled', 1);
    await expect(step('publishing', 2)).rejects.toMatchObject({
      response: { code: 'CONTENT_VERSION_STALE' },
    });
    await expect(step('publishing')).rejects.toMatchObject({
      response: { code: 'CONTENT_VERSION_STALE' },
    });
    await step('publishing', 1);
  });

  it('a failed post is rescheduled only for its current revision', async () => {
    const brandId = await mkBrand();
    const acct = await mkAccount(brandId);
    const post = await mkPost(brandId, { variants: [{ socialAccountId: acct }] });
    const sub = await mm().post<PostDetailDto>(`content/posts/${post.id}/submit`, {});
    await approve(sub.body);
    const actor = actorOf('owner');
    const go = (to: 'scheduled' | 'publishing' | 'failed', revision?: number) =>
      withTenant(
        A(),
        actor.userId,
        (tx) =>
          posts.engineTransition(tx, actor, post.id, to, 'publisher', {
            ...(revision !== undefined ? { revision } : {}),
          }),
        { db: h.db },
      );
    await go('scheduled', 1);
    await go('publishing', 1);
    await go('failed');
    await expect(go('scheduled', 5)).rejects.toMatchObject({
      response: { code: 'CONTENT_VERSION_STALE' },
    });
    await go('scheduled', 1);
  });

  it('refuses text over the channel limit before it can be frozen', async () => {
    const brandId = await mkBrand();
    const acct = await mkAccount(brandId);
    const post = await mkPost(brandId, {
      caption: 'a'.repeat(5001),
      variants: [{ socialAccountId: acct }],
    });
    const e = await expectErr(
      await mm().post(`content/posts/${post.id}/submit`, {}),
      422,
      'CONTENT_VALIDATION_BLOCKED',
    );
    expect(JSON.stringify(e.details)).toContain('TEXT_TOO_LONG');
    const short = await mm().patch<PostDetailDto>(`content/posts/${post.id}`, {
      expectedVersion: post.version,
      variants: [{ socialAccountId: acct, copy: 'short' }],
    });
    expect((await mm().post(`content/posts/${short.body.id}/submit`, {})).status).toBe(200);
  });

  it('two versions of the same asset in one scope are a 422, not a server error', async () => {
    const brandId = await mkBrand();
    const a = await mkAsset(brandId);
    const v2 = randomUUID();
    const f2 = randomUUID();
    await withSystem(
      async (tx) => {
        await tx.$executeRaw`INSERT INTO files (id, organization_id, uploaded_by_membership_id, resource_type, resource_id, file_name, declared_mime, detected_mime, size_bytes, sha256, storage_key, status, scanned_at, expires_at, completed_at)
          VALUES (${f2}::uuid, ${A()}::uuid, ${h.fx.orgA.memberships.marketing_manager.id}::uuid, 'media_asset', ${a.assetId}::uuid, 'p2.bin', 'image/png', 'image/png', 10, ${'c'.repeat(64)}, ${`k/${f2}`}, 'clean', now(), now(), now())`;
        await tx.$executeRaw`INSERT INTO media_asset_versions (id, organization_id, asset_id, version_no, file_id, created_by_membership_id)
          VALUES (${v2}::uuid, ${A()}::uuid, ${a.assetId}::uuid, 2, ${f2}::uuid, ${h.fx.orgA.memberships.marketing_manager.id}::uuid)`;
      },
      { db: h.systemDb, context: { orgId: A() } },
    );
    await expectErr(
      await mm().post('content/posts', {
        brandId,
        title: 'dup',
        media: [{ assetVersionId: a.versionId }, { assetVersionId: v2 }],
      }),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('the worker moves status as a system actor, audited as system, and cannot touch content', async () => {
    const brandId = await mkBrand();
    const acct = await mkAccount(brandId);
    const post = await mkPost(brandId, { variants: [{ socialAccountId: acct }] });
    const sub = await mm().post<PostDetailDto>(`content/posts/${post.id}/submit`, {});
    await approve(sub.body);
    const owner = actorOf('owner');
    await withTenant(
      A(),
      owner.userId,
      (tx) => posts.engineTransition(tx, owner, post.id, 'scheduled', 'publisher', { revision: 1 }),
      { db: h.db },
    );
    const system = { system: true as const, organizationId: A(), correlationId: 'job-1' };
    await withTenant(
      A(),
      owner.userId,
      (tx) =>
        posts.engineTransition(tx, system, post.id, 'publishing', 'publisher', { revision: 1 }),
      { db: workerDb },
    );
    const cur = await mm().get<PostDetailDto>(`content/posts/${post.id}`);
    expect(cur.body.status).toBe('publishing');
    const logged = (await audit(A(), 'content.post.status')).filter(
      (r) => r.resourceId === post.id && r.actorUserId === null,
    );
    expect(logged).toHaveLength(1);
    expect(logged[0]?.summary).toMatchObject({
      from: 'scheduled',
      to: 'publishing',
      actor: 'system',
    });
    await expect(
      withTenant(
        A(),
        owner.userId,
        (tx) => tx.$executeRaw`UPDATE content_posts SET caption = 'x' WHERE id = ${post.id}::uuid`,
        { db: workerDb },
      ),
    ).rejects.toThrow();
  });
});

describe('cross-tenant isolation', () => {
  let resources: MatrixResource[] = [];
  let bPostId = '';
  let bIdeaId = '';
  let bAssetId = '';
  beforeAll(async () => {
    const orgB = h.fx.orgB;
    const b = h.api.as(orgB.users.owner, orgB.id);
    const brand = await b.post<{ id: string }>('brands', {
      name: `B brand ${uniq()}`,
      timezone: 'UTC',
    });
    const post = await b.post<PostDetailDto>('content/posts', {
      brandId: brand.body.id,
      title: 'B post',
    });
    expect(post.status, post.text).toBe(201);
    bPostId = post.body.id;
    const idea = await b.post<IdeaDto>('content/ideas', {
      brandId: brand.body.id,
      title: 'B idea',
    });
    bIdeaId = idea.body.id;
    const asset = await b.post<AssetDetailDto>('content/media', {
      brandId: brand.body.id,
      name: 'B',
      kind: 'image',
    });
    bAssetId = asset.body.id;
    resources = [
      { name: 'post', orgId: orgB.id, path: `content/posts/${bPostId}` },
      { name: 'post versions', orgId: orgB.id, path: `content/posts/${bPostId}/versions` },
      {
        name: 'post update',
        orgId: orgB.id,
        path: `content/posts/${bPostId}`,
        method: 'PATCH',
        body: { expectedVersion: 1, title: 'x' },
      },
      {
        name: 'post submit',
        orgId: orgB.id,
        path: `content/posts/${bPostId}/submit`,
        method: 'POST',
        body: {},
      },
      {
        name: 'post transition',
        orgId: orgB.id,
        path: `content/posts/${bPostId}/transitions`,
        method: 'POST',
        body: { to: 'cancelled' },
      },
      { name: 'idea', orgId: orgB.id, path: `content/ideas/${bIdeaId}` },
      {
        name: 'idea convert',
        orgId: orgB.id,
        path: `content/ideas/${bIdeaId}/convert`,
        method: 'POST',
        body: {},
      },
      { name: 'asset', orgId: orgB.id, path: `content/media/${bAssetId}` },
    ];
  });

  it('org A actors can neither see nor change org B content', async () => {
    const actors = [
      { name: 'ownerA', user: h.fx.orgA.users.owner, orgId: A() },
      { name: 'mmA', user: h.fx.orgA.users.marketing_manager, orgId: A() },
    ];
    let n = 0;
    for (const c of crossTenantMatrix(resources, actors)) {
      await c.check(h.api);
      n++;
    }
    expect(n).toBe(resources.length * actors.length * 2);
  });

  it('rows are hidden by RLS and absent from org A lists; org A cannot reference org B media or accounts', async () => {
    const seen = await withTenant(
      A(),
      h.fx.orgA.users.owner.id,
      async (tx) => [
        await tx.contentPost.count({ where: { id: bPostId } }),
        await tx.mediaAsset.count({ where: { id: bAssetId } }),
      ],
      { db: h.db },
    );
    expect(seen).toEqual([0, 0]);
    expectNotFound(await as('owner').get(`content/posts/${bPostId}`));
    const list = await as('owner').get<{ items: PostSummaryDto[] }>('content/posts');
    expect(list.body.items.some((p) => p.id === bPostId)).toBe(false);

    const brandId = await mkBrand();
    const orgB = h.fx.orgB;
    const bAccount = await mkAccount(null, {}, orgB);
    await expectErr(
      await mm().post('content/posts', {
        brandId,
        title: 'x',
        variants: [{ socialAccountId: bAccount }],
      }),
      422,
      'REFERENCE_INVALID',
    );
    await expectErr(
      await mm().post('content/posts', {
        brandId,
        title: 'x',
        media: [{ assetVersionId: randomUUID() }],
      }),
      422,
      'REFERENCE_INVALID',
    );
    expectUnauthorized(await h.api.anonymous(A()).get(`content/posts/${bPostId}`));
  });
});
