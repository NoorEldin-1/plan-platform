import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { withSystem, withTenant } from '@plan/database';
import type { ActingClient, UserHandle } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import type { PostDetailDto } from '../content/posts.service.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import { ContentApprovalsService, type PostApprovalDto } from '../content/approvals/index.js';
import type { PortalContentDetailDto, PortalContentItemDto } from './portal-content.service.js';

// Task 3.3b: a real client approves content through the portal. The suite's job is the negative space again: only
// the clients NAMED by the brand see the frozen version, only while it is up for approval, and every decision goes
// through the approval engine (stale / withdrawn / foreign requests are refused).

let h: OrgAccessHarness;
beforeAll(async () => {
  Object.assign(process.env, {
    S3_ENDPOINT: 'http://127.0.0.1:9',
    S3_REGION: 'us-east-1',
    S3_BUCKET: 'portal-content-test',
    S3_ACCESS_KEY: 'test-access',
    S3_SECRET_KEY: 'test-secret',
    S3_SIGNED_URL_TTL_SECONDS: '60',
  });
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
const kit = makeKit(() => h);
const { expectErr } = kit;
let seq = 0;
const uniq = (): string => `${Date.now()}-${++seq}`;

interface Person {
  user: UserHandle;
  id: string;
  userId: string;
  api: ActingClient;
}
interface World {
  orgId: string;
  owner: Person;
  author: Person;
  qa: Person;
  mkt: Person;
  clientA: Person; // named by the brand
  clientB: Person; // a client of the same organization nobody named
  brandId: string;
  accountId: string;
  employeeRoleId: string;
}

async function buildWorld(): Promise<World> {
  const t = await h.freshOrg(`PC ${uniq()}`);
  const person = (m: Awaited<ReturnType<typeof t.addMember>>): Person => ({
    user: m.user,
    id: m.membership.id,
    userId: m.user.id,
    api: h.api.as(m.user, t.org.id),
  });
  const add = async (role: string, label: string): Promise<Person> =>
    person(await t.addMember(role, { label }));
  const owner = person(t.owner);
  const author = await add('marketing_manager', 'Author');
  const qa = await add('team_lead', 'QA');
  const mkt = await add('marketing_manager', 'Marketing');
  const clientA = await add('client', 'Client A');
  const clientB = await add('client', 'Client B');
  const brand = await author.api.post<{ id: string }>('brands', {
    name: `Brand ${uniq()}`,
    timezone: 'Africa/Cairo',
  });
  expect(brand.status, brand.text).toBe(201);
  const account = await withTenant(
    t.org.id,
    t.owner.user.id,
    (tx) =>
      tx.socialAccount.create({
        data: {
          organizationId: t.org.id,
          provider: 'mock',
          accountType: 'test',
          providerAccountId: `acct-${randomUUID()}`,
          displayName: 'Mock account',
          testMode: true,
          brandId: brand.body.id,
          connectedByMembershipId: t.owner.membership.id,
        },
      }),
    { db: h.db },
  );
  const put = await author.api.put(`content/brands/${brand.body.id}/approval-settings`, {
    templateKey: null,
    brandApprovalRequired: false,
    brandApproverMembershipIds: [],
    clientApprovalRequired: true,
    clientRecipientIds: [clientA.id],
  });
  expect(put.status, put.text).toBe(200);
  return {
    orgId: t.org.id,
    owner,
    author,
    qa,
    mkt,
    clientA,
    clientB,
    brandId: brand.body.id,
    accountId: account.id,
    employeeRoleId: t.roles.employee.id,
  };
}

async function mkPost(w: World, over: Record<string, unknown> = {}): Promise<PostDetailDto> {
  const res = await w.author.api.post<PostDetailDto>('content/posts', {
    brandId: w.brandId,
    title: `Post ${uniq()}`,
    caption: 'Launch day',
    variants: [{ socialAccountId: w.accountId }],
    ...over,
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

const decideStaff = (api: ActingClient, requestId: string, revision: number) =>
  api.post(`approvals/requests/${requestId}/decisions`, {
    decision: 'approve',
    resourceRevision: revision,
  });

/** Submits the post and moves it through QA and marketing: the client step is active afterwards. */
async function atClientStep(w: World, over: Record<string, unknown> = {}) {
  const post = await mkPost(w, over);
  const sub = await w.author.api.post<PostDetailDto>(`content/posts/${post.id}/submit`, {});
  expect(sub.status, sub.text).toBe(200);
  const list = await w.owner.api.get<{ items: PostApprovalDto[] }>(
    `content/posts/${post.id}/approvals`,
  );
  const request = list.body.items[0]!;
  expect((await decideStaff(w.qa.api, request.requestId, sub.body.revision)).status).toBe(200);
  expect((await decideStaff(w.mkt.api, request.requestId, sub.body.revision)).status).toBe(200);
  return { post: sub.body, requestId: request.requestId, revision: sub.body.revision };
}

const portalList = async (p: Person): Promise<PortalContentItemDto[]> => {
  const res = await p.api.get<{ items: PortalContentItemDto[] }>('portal/content-approvals');
  expect(res.status, res.text).toBe(200);
  return res.body.items;
};
const clientDecide = (
  p: Person,
  requestId: string,
  revision: number,
  decision: 'approve' | 'request_changes' = 'approve',
  reason?: string,
) =>
  p.api.post<{ requestId: string; status: string }>(
    `portal/content-approvals/${requestId}/decisions`,
    { decision, resourceRevision: revision, ...(reason ? { reason } : {}) },
  );

const sharesOf = (orgId: string) =>
  withSystem((tx) => tx.clientShare.findMany({ where: { resourceType: 'content_version' } }), {
    db: h.systemDb,
    context: { orgId },
  });

describe('the share and the list', () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  });

  it('the frozen version is shared with the named client only, once the request exists', async () => {
    const { post, requestId } = await atClientStep(w);
    const shares = await sharesOf(w.orgId);
    const mine = shares.filter((s) => s.resourceId === post.currentVersionId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      audience: 'named',
      projectId: null,
      revision: 1,
      unsharedAt: null,
    });
    const recipients = await withSystem(
      (tx) => tx.clientShareRecipient.findMany({ where: { shareId: mine[0]!.id } }),
      { db: h.systemDb, context: { orgId: w.orgId } },
    );
    expect(recipients.map((r) => r.membershipId)).toEqual([w.clientA.id]);
    const items = await portalList(w.clientA);
    const item = items.find((i) => i.requestId === requestId)!;
    expect(item).toMatchObject({
      status: 'pending',
      canDecide: true,
      versionNo: 1,
      title: post.title,
      myDecision: null,
    });
    expect(item.revision).toBe(post.revision);
  });

  it('the client is notified with a link to the portal when the client step opens', async () => {
    const { requestId } = await atClientStep(w);
    const events = await withSystem(
      (tx) =>
        tx.outboxEvent.findMany({
          where: { eventType: 'notification.requested' },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
      { db: h.systemDb, context: { orgId: w.orgId } },
    );
    const mineEvents = events.filter((e) => JSON.stringify(e.payload).includes(requestId));
    expect(mineEvents.length).toBeGreaterThan(0);
    const forClient = mineEvents.filter((e) =>
      JSON.stringify(e.payload).includes('/portal/approvals'),
    );
    expect(forClient.length).toBeGreaterThan(0);
  });

  it('a client nobody named sees nothing, and cannot read or decide the request (404)', async () => {
    const { requestId, revision } = await atClientStep(w);
    expect(await portalList(w.clientB)).toEqual([]);
    await expectErr(
      await w.clientB.api.get(`portal/content-approvals/${requestId}`),
      404,
      'NOT_FOUND',
    );
    await expectErr(await clientDecide(w.clientB, requestId, revision), 404, 'NOT_FOUND');
    await expectErr(
      await w.clientB.api.get(`portal/content-approvals/${requestId}/files/${uuid0}/download`),
      404,
      'NOT_FOUND',
    );
  });

  it('the request is invisible while an earlier step (QA) is still open', async () => {
    const post = await mkPost(w);
    await w.author.api.post(`content/posts/${post.id}/submit`, {});
    expect(
      await portalList(w.clientA).then((l) => l.filter((i) => i.title === post.title)),
    ).toEqual([]);
  });

  it('a request that is not a content request, or does not exist, is a plain 404', async () => {
    await expectErr(await w.clientA.api.get(`portal/content-approvals/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(await clientDecide(w.clientA, uuid0, 1), 404, 'NOT_FOUND');
  });

  it('every malformed call is refused: bad ids 400, bad bodies 422', async () => {
    const { requestId, revision } = await atClientStep(w);
    expect((await w.clientA.api.get('portal/content-approvals/not-a-uuid')).status).toBe(400);
    const post = (body: unknown) =>
      w.clientA.api.post(`portal/content-approvals/${requestId}/decisions`, body);
    expect((await post({ decision: 'approve' })).status).toBe(422);
    expect((await post({ decision: 'reject', resourceRevision: revision })).status).toBe(422);
    expect(
      (await post({ decision: 'request_changes', resourceRevision: revision })).status,
      'a change request needs a comment',
    ).toBe(422);
    expect((await post({ decision: 'approve', resourceRevision: revision, extra: 1 })).status).toBe(
      422,
    );
    // nothing above decided anything
    expect((await portalList(w.clientA)).find((i) => i.requestId === requestId)!.canDecide).toBe(
      true,
    );
  });
});

describe('the preview shows exactly the frozen version, media included', () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  });

  async function addVersion(assetId: string, versionNo: number, name = 'pic.png') {
    const fileId = randomUUID();
    const versionId = randomUUID();
    await withSystem(
      async (tx) => {
        await tx.$executeRaw`INSERT INTO files (id, organization_id, uploaded_by_membership_id, resource_type, resource_id, file_name, declared_mime, detected_mime, size_bytes, sha256, storage_key, status, scanned_at, expires_at, completed_at)
          VALUES (${fileId}::uuid, ${w.orgId}::uuid, ${w.author.id}::uuid, 'media_asset', ${assetId}::uuid, ${name}, 'image/png', 'image/png', 10, ${'b'.repeat(64)}, ${`k/${fileId}`}, 'clean', now(), now(), now())`;
        await tx.$executeRaw`INSERT INTO media_asset_versions (id, organization_id, asset_id, version_no, file_id, created_by_membership_id)
          VALUES (${versionId}::uuid, ${w.orgId}::uuid, ${assetId}::uuid, ${versionNo}, ${fileId}::uuid, ${w.author.id}::uuid)`;
      },
      { db: h.systemDb, context: { orgId: w.orgId } },
    );
    return { fileId, versionId };
  }
  const mkAsset = async (): Promise<string> => {
    const asset = await w.author.api.post<{ id: string }>('content/media', {
      brandId: w.brandId,
      name: `Asset ${uniq()}`,
      kind: 'image',
    });
    expect(asset.status, asset.text).toBe(201);
    return asset.body.id;
  };

  it('copy and media of the frozen version, nothing internal, and the exact file downloads', async () => {
    const assetId = await mkAsset();
    const v1 = await addVersion(assetId, 1);
    const later = await addVersion(assetId, 2, 'newer.png');
    const { post, requestId } = await atClientStep(w, {
      media: [{ assetVersionId: v1.versionId }],
    });
    const res = await w.clientA.api.get<PortalContentDetailDto>(
      `portal/content-approvals/${requestId}`,
    );
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({
      requestId,
      title: post.title,
      caption: 'Launch day',
      canDecide: true,
    });
    expect(res.body.variants).toHaveLength(1);
    expect(res.body.variants[0]!.media).toEqual([
      expect.objectContaining({ fileId: v1.fileId, fileName: 'pic.png', kind: 'image' }),
    ]);
    // no internal facts leak: hashes, member ids of staff, other brand data
    expect(res.text).not.toContain('b'.repeat(64));
    expect(res.text).not.toContain(w.author.id);
    expect(res.text).not.toContain(w.owner.id);

    const dl = await w.clientA.api.get<{ url: string; fileName: string }>(
      `portal/content-approvals/${requestId}/files/${v1.fileId}/download`,
    );
    expect(dl.status, dl.text).toBe(200);
    expect(dl.body.fileName).toBe('pic.png');
    // a newer version of the same asset was never frozen into this request
    await expectErr(
      await w.clientA.api.get(
        `portal/content-approvals/${requestId}/files/${later.fileId}/download`,
      ),
      404,
      'NOT_FOUND',
    );
    // the staff media route stays closed to a client (PORTAL_ONLY)
    expect((await w.clientA.api.get(`files/${v1.fileId}`)).status).toBe(403);
    // another client cannot download it either
    await expectErr(
      await w.clientB.api.get(`portal/content-approvals/${requestId}/files/${v1.fileId}/download`),
      404,
      'NOT_FOUND',
    );
  });

  it('a withdrawn request no longer lets the client open its media', async () => {
    const assetId = await mkAsset();
    const v1 = await addVersion(assetId, 1);
    const { post, requestId } = await atClientStep(w, {
      media: [{ assetVersionId: v1.versionId }],
    });
    expect(
      (await w.clientA.api.get(`portal/content-approvals/${requestId}/files/${v1.fileId}/download`))
        .status,
    ).toBe(200);
    const edit = await w.author.api.patch(`content/posts/${post.id}`, {
      expectedVersion: post.version,
      caption: 'Changed',
    });
    expect(edit.status, edit.text).toBe(200);
    await expectErr(
      await w.clientA.api.get(`portal/content-approvals/${requestId}/files/${v1.fileId}/download`),
      404,
      'NOT_FOUND',
    );
  });
});

describe('the decision goes through the approval engine', () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  });

  it('the client approves: the request and the post are approved on exactly that version', async () => {
    const { post, requestId, revision } = await atClientStep(w);
    const res = await clientDecide(w.clientA, requestId, revision);
    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual({ requestId, status: 'approved' });
    const after = await w.owner.api.get<PostDetailDto>(`content/posts/${post.id}`);
    expect(after.body.status).toBe('approved');
    expect(after.body.approvedVersionId).toBe(post.currentVersionId);
    // the decided item stays in the list as the record, no longer decidable
    const item = (await portalList(w.clientA)).find((i) => i.requestId === requestId)!;
    expect(item).toMatchObject({ status: 'approved', canDecide: false });
    expect(item.myDecision).toMatchObject({ decision: 'approve' });
    // least privilege: the version closes with the decision. The client keeps a read-only record, no preview,
    // no media and no second decision
    expect(item).toMatchObject({ reviewable: false, channels: [] });
    await expectErr(
      await w.clientA.api.get(`portal/content-approvals/${requestId}`),
      404,
      'NOT_FOUND',
    );
    await expectErr(await clientDecide(w.clientA, requestId, revision), 404, 'NOT_FOUND');
    expect(
      (await sharesOf(w.orgId))
        .filter((x) => x.resourceId === post.currentVersionId)
        .every((x) => x.unsharedAt !== null),
    ).toBe(true);
    expect((await kit.audit(w.orgId, 'approval.decision.approve')).length).toBeGreaterThanOrEqual(
      3,
    );
  });

  it('the client asks for changes with a comment: the post goes back to the author', async () => {
    const { post, requestId, revision } = await atClientStep(w);
    const res = await clientDecide(
      w.clientA,
      requestId,
      revision,
      'request_changes',
      'Logo is off',
    );
    expect(res.status, res.text).toBe(200);
    expect(res.body.status).toBe('changes_requested');
    const after = await w.owner.api.get<PostDetailDto>(`content/posts/${post.id}`);
    expect(after.body.status).toBe('changes_requested');
    const item = (await portalList(w.clientA)).find((i) => i.requestId === requestId)!;
    expect(item.myDecision).toMatchObject({ decision: 'request_changes', reason: 'Logo is off' });
  });

  it('a wrong revision is refused (409) and decides nothing', async () => {
    const { requestId, revision } = await atClientStep(w);
    const res = await clientDecide(w.clientA, requestId, revision + 5);
    expect(res.status, res.text).toBe(409);
    expect((await portalList(w.clientA)).find((i) => i.requestId === requestId)!.canDecide).toBe(
      true,
    );
  });

  it('staff cannot use the portal decision route, a client cannot use the staff one', async () => {
    const { requestId, revision } = await atClientStep(w);
    const staff = await w.owner.api.post(`portal/content-approvals/${requestId}/decisions`, {
      decision: 'approve',
      resourceRevision: revision,
    });
    expect(staff.status).toBe(403);
    expect((staff.body as { error: { code: string } }).error.code).toBe('STAFF_ONLY');
    const viaStaffApi = await w.clientA.api.post(`approvals/requests/${requestId}/decisions`, {
      decision: 'approve',
      resourceRevision: revision,
    });
    expect(viaStaffApi.status).toBe(403);
    expect((viaStaffApi.body as { error: { code: string } }).error.code).toBe('PORTAL_ONLY');
    // the deliverable portal route refuses a content request as well
    await expectErr(
      await w.clientA.api.post(`portal/approvals/${requestId}/decisions`, {
        decision: 'approve',
        resourceRevision: revision,
      }),
      404,
      'NOT_FOUND',
    );
    expect((await portalList(w.clientA)).find((i) => i.requestId === requestId)!.canDecide).toBe(
      true,
    );
  });

  it('an internal member holding approval.decide never gets a client share or portal access', async () => {
    const { requestId } = await atClientStep(w);
    for (const p of [w.owner, w.qa, w.mkt, w.author]) {
      expect((await p.api.get(`portal/content-approvals/${requestId}`)).status).toBe(403);
    }
  });

  it('the client cannot jump the queue: before the client step the request is not theirs (404)', async () => {
    const post = await mkPost(w);
    const sub = await w.author.api.post<PostDetailDto>(`content/posts/${post.id}/submit`, {});
    const list = await w.owner.api.get<{ items: PostApprovalDto[] }>(
      `content/posts/${post.id}/approvals`,
    );
    const requestId = list.body.items[0]!.requestId;
    await expectErr(await clientDecide(w.clientA, requestId, sub.body.revision), 404, 'NOT_FOUND');
    // the share exists already (the request is open) but nothing is listed, previewed or downloadable yet
    expect((await portalList(w.clientA)).find((i) => i.requestId === requestId)).toBeUndefined();
    await expectErr(
      await w.clientA.api.get(`portal/content-approvals/${requestId}`),
      404,
      'NOT_FOUND',
    );
    await expectErr(
      await w.clientA.api.get(`portal/content-approvals/${requestId}/files/${uuid0}/download`),
      404,
      'NOT_FOUND',
    );
  });
});

describe('access ends, the version changes', () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  });

  it('an edit withdraws the request: the item disappears and cannot be decided', async () => {
    const { post, requestId, revision } = await atClientStep(w);
    const edit = await w.author.api.patch(`content/posts/${post.id}`, {
      expectedVersion: post.version,
      caption: 'Changed under review',
    });
    expect(edit.status, edit.text).toBe(200);
    expect((await portalList(w.clientA)).find((i) => i.requestId === requestId)).toBeUndefined();
    await expectErr(
      await w.clientA.api.get(`portal/content-approvals/${requestId}`),
      404,
      'NOT_FOUND',
    );
    await expectErr(await clientDecide(w.clientA, requestId, revision), 404, 'NOT_FOUND');
    const shares = (await sharesOf(w.orgId)).filter((s) => s.resourceId === post.currentVersionId);
    expect(shares.every((s) => s.unsharedAt !== null)).toBe(true);
  });

  it('a new submission shares the NEW version; the superseded one stays gone', async () => {
    const first = await atClientStep(w);
    await w.author.api.patch(`content/posts/${first.post.id}`, {
      expectedVersion: first.post.version,
      caption: 'Second round',
    });
    const resub = await w.author.api.post<PostDetailDto>(
      `content/posts/${first.post.id}/submit`,
      {},
    );
    expect(resub.status, resub.text).toBe(200);
    const list = await w.owner.api.get<{ items: PostApprovalDto[] }>(
      `content/posts/${first.post.id}/approvals`,
    );
    const second = list.body.items[0]!;
    expect((await decideStaff(w.qa.api, second.requestId, resub.body.revision)).status).toBe(200);
    expect((await decideStaff(w.mkt.api, second.requestId, resub.body.revision)).status).toBe(200);
    const items = await portalList(w.clientA);
    expect(items.find((i) => i.requestId === first.requestId)).toBeUndefined();
    expect(items.find((i) => i.requestId === second.requestId)).toMatchObject({
      versionNo: 2,
      canDecide: true,
    });
    await expectErr(
      await clientDecide(w.clientA, first.requestId, first.revision),
      404,
      'NOT_FOUND',
    );
  });

  it('removing the client from the brand recipients ends their access to the open request at once', async () => {
    const w2 = await buildWorld();
    const cur = await w2.author.api.get<{ version: number }>(
      `content/brands/${w2.brandId}/approval-settings`,
    );
    // name both clients, then drop A while B keeps the pending request
    const v2 = (
      await w2.author.api.put<{ version: number }>(
        `content/brands/${w2.brandId}/approval-settings`,
        {
          templateKey: null,
          brandApprovalRequired: false,
          brandApproverMembershipIds: [],
          clientApprovalRequired: true,
          clientRecipientIds: [w2.clientA.id, w2.clientB.id],
          expectedVersion: cur.body.version,
        },
      )
    ).body.version;
    const { requestId, revision } = await atClientStep(w2);
    expect((await portalList(w2.clientA)).some((i) => i.requestId === requestId)).toBe(true);
    expect((await portalList(w2.clientB)).some((i) => i.requestId === requestId)).toBe(true);
    const drop = await w2.author.api.put(`content/brands/${w2.brandId}/approval-settings`, {
      templateKey: null,
      brandApprovalRequired: false,
      brandApproverMembershipIds: [],
      clientApprovalRequired: true,
      clientRecipientIds: [w2.clientB.id],
      expectedVersion: v2,
    });
    expect(drop.status, drop.text).toBe(200);
    expect((await portalList(w2.clientA)).some((i) => i.requestId === requestId)).toBe(false);
    await expectErr(
      await w2.clientA.api.get(`portal/content-approvals/${requestId}`),
      404,
      'NOT_FOUND',
    );
    await expectErr(await clientDecide(w2.clientA, requestId, revision), 404, 'NOT_FOUND');
    // the client that is still named keeps access
    expect((await w2.clientB.api.get(`portal/content-approvals/${requestId}`)).status).toBe(200);
    expect((await clientDecide(w2.clientB, requestId, revision)).status).toBe(200);
    // a removed client never sees the decided record of somebody else's decision (only own decisions are records)
    expect((await portalList(w2.clientA)).find((i) => i.requestId === requestId)).toBeUndefined();
    expect((await portalList(w2.clientB)).find((i) => i.requestId === requestId)).toMatchObject({
      status: 'approved',
      reviewable: false,
    });
  });

  it('a staff member unshares the version (permission-gated, audited); the request stays open', async () => {
    const { post, requestId, revision } = await atClientStep(w);
    const url = `content/posts/${post.id}/client-share`;
    // not allowed without brand management; unknown post 404; clients are locked out
    expect((await w.qa.api.delete(url)).status).toBe(403);
    await expectErr(
      await w.owner.api.delete(`content/posts/${uuid0}/client-share`),
      404,
      'NOT_FOUND',
    );
    expect((await w.clientA.api.delete(url)).status).toBe(403);
    const res = await w.owner.api.delete(url);
    expect(res.status, res.text).toBe(204);
    expect((await portalList(w.clientA)).find((i) => i.requestId === requestId)).toBeUndefined();
    await expectErr(
      await w.clientA.api.get(`portal/content-approvals/${requestId}`),
      404,
      'NOT_FOUND',
    );
    await expectErr(await clientDecide(w.clientA, requestId, revision), 404, 'NOT_FOUND');
    expect((await kit.audit(w.orgId, 'content.client_share.remove')).length).toBeGreaterThanOrEqual(
      1,
    );
    // a repeat is idempotent
    expect((await w.owner.api.delete(url)).status).toBe(204);
    // the client left the client step through the engine: with nobody left it follows the template's exception
    // owner (the organization owner), who can still complete the request
    const req = await w.owner.api.get<{
      steps: {
        key: string;
        approvers: { membershipId: string; source: string; status: string }[];
      }[];
    }>(`approvals/requests/${requestId}`);
    const clientStep = req.body.steps.find((x) => x.key === 'client')!;
    expect(clientStep.approvers.find((a) => a.membershipId === w.clientA.id)?.status).toBe(
      'closed',
    );
    expect(clientStep.approvers.find((a) => a.source === 'exception_owner')?.membershipId).toBe(
      w.owner.id,
    );
    const done = await decideStaff(w.owner.api, requestId, revision);
    expect(done.status, done.text).toBe(200);
    expect((await w.owner.api.get<PostDetailDto>(`content/posts/${post.id}`)).body.status).toBe(
      'approved',
    );
  });

  it('withdrawing the client from the step is persisted: approver closed, version bumped, audited, event emitted, post untouched', async () => {
    const w6 = await buildWorld();
    const { post, requestId } = await atClientStep(w6);
    const read = () =>
      withSystem(
        async (tx) => ({
          request: await tx.approvalRequest.findFirstOrThrow({ where: { id: requestId } }),
          approver: await tx.approvalStepApprover.findFirstOrThrow({
            where: { requestId, membershipId: w6.clientA.id },
          }),
          events: await tx.outboxEvent.findMany({
            where: { eventType: 'approval.approver.withdrawn' },
          }),
        }),
        { db: h.systemDb, context: { orgId: w6.orgId } },
      );
    const before = await read();
    expect(before.approver.status).toBe('pending');
    expect((await w6.owner.api.delete(`content/posts/${post.id}/client-share`)).status).toBe(204);
    const after = await read();
    expect(after.approver.status).toBe('closed');
    expect(after.request.version).toBeGreaterThan(before.request.version);
    expect(after.request.status).toBe('pending'); // a withdrawal never decides
    expect(after.events.some((e) => JSON.stringify(e.payload).includes(w6.clientA.id))).toBe(true);
    expect((await kit.audit(w6.orgId, 'approval.approver.withdraw')).length).toBeGreaterThanOrEqual(
      1,
    );
    expect((await w6.owner.api.get<PostDetailDto>(`content/posts/${post.id}`)).body.status).toBe(
      'in_review',
    );
    // withdrawing again changes nothing (no version bump)
    expect((await w6.owner.api.delete(`content/posts/${post.id}/client-share`)).status).toBe(204);
    expect((await read()).request.version).toBe(after.request.version);
  });

  it('suspending the only client approver routes the client step to the exception owner (audited)', async () => {
    const w4 = await buildWorld();
    const { post, requestId, revision } = await atClientStep(w4);
    expect(
      (await w4.owner.api.post(`members/${w4.clientA.id}/suspend`, { reason: 'left' })).status,
    ).toBe(200);
    const req = await w4.owner.api.get<{
      steps: {
        key: string;
        approvers: { membershipId: string; source: string; status: string }[];
      }[];
    }>(`approvals/requests/${requestId}`);
    const step = req.body.steps.find((x) => x.key === 'client')!;
    expect(step.approvers.find((a) => a.membershipId === w4.clientA.id)?.status).toBe('closed');
    expect(step.approvers.find((a) => a.source === 'exception_owner')?.membershipId).toBe(
      w4.owner.id,
    );
    expect((await kit.audit(w4.orgId, 'approval.approver.withdraw')).length).toBeGreaterThanOrEqual(
      1,
    );
    const done = await decideStaff(w4.owner.api, requestId, revision);
    expect(done.status, done.text).toBe(200);
    expect((await w4.owner.api.get<PostDetailDto>(`content/posts/${post.id}`)).body.status).toBe(
      'approved',
    );
  });

  it('suspending one of two named clients leaves the other able to complete the step', async () => {
    const w5 = await buildWorld();
    const cur = await w5.author.api.get<{ version: number }>(
      `content/brands/${w5.brandId}/approval-settings`,
    );
    const put = await w5.author.api.put(`content/brands/${w5.brandId}/approval-settings`, {
      templateKey: null,
      brandApprovalRequired: false,
      brandApproverMembershipIds: [],
      clientApprovalRequired: true,
      clientRecipientIds: [w5.clientA.id, w5.clientB.id],
      expectedVersion: cur.body.version,
    });
    expect(put.status, put.text).toBe(200);
    const { requestId, revision } = await atClientStep(w5);
    expect((await w5.owner.api.post(`members/${w5.clientA.id}/suspend`, {})).status).toBe(200);
    expect((await clientDecide(w5.clientB, requestId, revision)).body.status).toBe('approved');
  });

  it('withdrawing a client completes the step of a brand-specific template and fires the outcome hook', async () => {
    const w7 = await buildWorld();
    const key = `clients-only-${uniq()}`;
    const tpl = await w7.owner.api.post('approvals/templates', {
      key,
      name: 'Clients only',
      resourceType: 'content_post',
      definition: {
        exceptionOwner: { type: 'role', roleKey: 'owner' },
        separationOfDuties: true,
        steps: [
          {
            key: 'client',
            name: 'Client',
            rule: { mode: 'all' },
            approvers: [{ type: 'request_list', field: 'clientApproverIds' }],
          },
        ],
      },
    });
    expect(tpl.status, tpl.text).toBe(201);
    const settingsUrl = `content/brands/${w7.brandId}/approval-settings`;
    const settings = (clientRecipientIds: string[], expectedVersion: number) =>
      w7.author.api.put<{ version: number; effectiveTemplateKey: string }>(settingsUrl, {
        templateKey: key,
        brandApprovalRequired: false,
        brandApproverMembershipIds: [],
        clientApprovalRequired: true,
        clientRecipientIds,
        expectedVersion,
      });
    const cur = await w7.author.api.get<{ version: number }>(settingsUrl);
    const put = await settings([w7.clientA.id, w7.clientB.id], cur.body.version);
    expect(put.status, put.text).toBe(200);
    expect(put.body.effectiveTemplateKey).toBe(key);

    // The brand's route has no QA/marketing step: the client step is active right after the submission.
    const post = await mkPost(w7);
    const sub = await w7.author.api.post<PostDetailDto>(`content/posts/${post.id}/submit`, {});
    expect(sub.status, sub.text).toBe(200);
    const [request] = (
      await w7.owner.api.get<{ items: PostApprovalDto[] }>(`content/posts/${post.id}/approvals`)
    ).body.items;
    const requestId = request!.requestId;
    const steps = await withSystem(
      (tx) => tx.approvalRequestStep.findMany({ where: { requestId } }),
      { db: h.systemDb, context: { orgId: w7.orgId } },
    );
    expect(steps.map((x) => x.stepKey)).toEqual(['client']);

    // Client B approves; the step still waits for client A ("all").
    const b = await clientDecide(w7.clientB, requestId, sub.body.revision);
    expect(b.status, b.text).toBe(200);
    expect(b.body.status).toBe('pending');

    // The brand drops client A: A is withdrawn from the step, which is now complete, so the request is approved and
    // the content hook moves the post on and closes the share, in the same transaction as the settings change.
    const again = await settings([w7.clientB.id], put.body.version);
    expect(again.status, again.text).toBe(200);
    const after = await withSystem(
      async (tx) => ({
        request: await tx.approvalRequest.findFirstOrThrow({ where: { id: requestId } }),
        approverA: await tx.approvalStepApprover.findFirstOrThrow({
          where: { requestId, membershipId: w7.clientA.id },
        }),
      }),
      { db: h.systemDb, context: { orgId: w7.orgId } },
    );
    expect(after.approverA.status).toBe('closed');
    expect(after.request.status).toBe('approved');
    expect((await w7.owner.api.get<PostDetailDto>(`content/posts/${post.id}`)).body.status).toBe(
      'approved',
    );
    expect(
      (await sharesOf(w7.orgId)).filter(
        (x) => x.resourceId === sub.body.currentVersionId && x.unsharedAt === null,
      ),
    ).toHaveLength(0);
    expect(await portalList(w7.clientA)).toHaveLength(0);
    await expectErr(await clientDecide(w7.clientA, requestId, sub.body.revision), 404, 'NOT_FOUND');
  });

  it('a suspended client account is refused before anything is read (403), and works again once reactivated', async () => {
    const { requestId, revision } = await atClientStep(w);
    expect(
      (await w.owner.api.post(`members/${w.clientA.id}/suspend`, { reason: 'x' })).status,
    ).toBe(200);
    expect((await w.clientA.api.get('portal/content-approvals')).status).toBe(403);
    expect((await clientDecide(w.clientA, requestId, revision)).status).toBe(403);
    expect((await w.owner.api.post(`members/${w.clientA.id}/reactivate`, {})).status).toBe(200);
    expect((await w.clientA.api.get(`portal/content-approvals/${requestId}`)).status).toBe(200);
  });

  it('a client cannot be turned into staff through the API while a request is pending', async () => {
    const w3 = await buildWorld();
    const { requestId, revision } = await atClientStep(w3);
    const grant = await w3.owner.api.post(`memberships/${w3.clientA.id}/grants`, {
      roleId: w3.employeeRoleId,
      scopeType: 'organization',
    });
    // the grants API refuses to mix a client account with staff roles, so the client stays a client
    await expectErr(grant, 403, 'DELEGATION_DENIED');
    expect((await w3.clientA.api.get(`portal/content-approvals/${requestId}`)).status).toBe(200);
    expect((await clientDecide(w3.clientA, requestId, revision)).status).toBe(200);
  });

  it('an earlier request of an edited post cannot be decided even by a stale client revision (409/404)', async () => {
    const { post, requestId, revision } = await atClientStep(w);
    // the post moves on without going through the edit hook: the engine supersedes on the next decision
    await withSystem(
      (tx) =>
        tx.$executeRaw`UPDATE content_posts SET revision = revision + 1 WHERE id = ${post.id}::uuid`,
      { db: h.systemDb, context: { orgId: w.orgId } },
    );
    const res = await clientDecide(w.clientA, requestId, revision);
    expect(res.status, res.text).toBe(409);
    // superseded: the share is gone, the item too
    expect((await portalList(w.clientA)).find((i) => i.requestId === requestId)).toBeUndefined();
    await expectErr(await clientDecide(w.clientA, requestId, revision), 404, 'NOT_FOUND');
  });
});

describe('tenant isolation', () => {
  it('a client of another organization never sees or decides this organization requests', async () => {
    const w = await buildWorld();
    const { requestId, revision } = await atClientStep(w);
    const other = await buildWorld();
    expect((await h.api.anonymous(w.orgId).get('portal/content-approvals')).status).toBe(401);
    expect(await portalList(other.clientA)).toEqual([]);
    await expectErr(
      await other.clientA.api.get(`portal/content-approvals/${requestId}`),
      404,
      'NOT_FOUND',
    );
    await expectErr(await clientDecide(other.clientA, requestId, revision), 404, 'NOT_FOUND');
    // the same account used against the wrong organization is not a member there at all
    const wrongOrg = h.api.as(
      await h.factories.user({ issuer: h.issuer.issuer, displayName: 'Stranger' }),
      w.orgId,
    );
    await expectErr(await wrongOrg.get('portal/content-approvals'), 403, 'NOT_A_MEMBER');
  });

  it('the settings refuse a recipient that is neither a client account nor an approver', async () => {
    const w = await buildWorld();
    const res = await w.author.api.put(`content/brands/${w.brandId}/approval-settings`, {
      templateKey: null,
      brandApprovalRequired: false,
      brandApproverMembershipIds: [],
      clientApprovalRequired: true,
      clientRecipientIds: [uuid0],
      expectedVersion: 1,
    });
    expect(res.status, res.text).toBe(422);
    expect((res.body as { error: { code: string } }).error.code).toBe(
      'CONTENT_APPROVAL_APPROVER_INVALID',
    );
  });

  it('a recipient list that names no active client and no approver cannot be submitted', async () => {
    const w = await buildWorld();
    await withSystem(
      (tx) => tx.membership.update({ where: { id: w.clientA.id }, data: { status: 'suspended' } }),
      { db: h.systemDb, context: { orgId: w.orgId } },
    );
    const post = await mkPost(w);
    await expectErr(
      await w.author.api.post(`content/posts/${post.id}/submit`, {}),
      422,
      'CONTENT_APPROVAL_NO_CLIENT_APPROVER',
    );
  });
});

describe('hardening', () => {
  it('a client whose client role was revoked is no valid recipient and gets no share', async () => {
    const w = await buildWorld();
    // fixture: the grants API refuses to touch a client account, so the revoked role is set up directly
    await withSystem(
      (tx) =>
        tx.membershipRoleGrant.updateMany({
          where: { membershipId: w.clientB.id },
          data: { revokedAt: new Date() },
        }),
      { db: h.systemDb, context: { orgId: w.orgId } },
    );
    const cur = await w.author.api.get<{ version: number }>(
      `content/brands/${w.brandId}/approval-settings`,
    );
    const res = await w.author.api.put(`content/brands/${w.brandId}/approval-settings`, {
      templateKey: null,
      brandApprovalRequired: false,
      brandApproverMembershipIds: [],
      clientApprovalRequired: true,
      clientRecipientIds: [w.clientA.id, w.clientB.id],
      expectedVersion: cur.body.version,
    });
    expect(res.status, res.text).toBe(422);
    expect((res.body as { error: { code: string } }).error.code).toBe(
      'CONTENT_APPROVAL_APPROVER_INVALID',
    );
  });

  it('the file grant is bound to the request: another request freezing other files grants nothing', async () => {
    const w = await buildWorld();
    const mk = async (name: string) => {
      const asset = await w.author.api.post<{ id: string }>('content/media', {
        brandId: w.brandId,
        name: `Asset ${uniq()}`,
        kind: 'image',
      });
      expect(asset.status, asset.text).toBe(201);
      const fileId = randomUUID();
      const versionId = randomUUID();
      await withSystem(
        async (tx) => {
          await tx.$executeRaw`INSERT INTO files (id, organization_id, uploaded_by_membership_id, resource_type, resource_id, file_name, declared_mime, detected_mime, size_bytes, sha256, storage_key, status, scanned_at, expires_at, completed_at)
            VALUES (${fileId}::uuid, ${w.orgId}::uuid, ${w.author.id}::uuid, 'media_asset', ${asset.body.id}::uuid, ${name}, 'image/png', 'image/png', 10, ${'c'.repeat(64)}, ${`k/${fileId}`}, 'clean', now(), now(), now())`;
          await tx.$executeRaw`INSERT INTO media_asset_versions (id, organization_id, asset_id, version_no, file_id, created_by_membership_id)
            VALUES (${versionId}::uuid, ${w.orgId}::uuid, ${asset.body.id}::uuid, 1, ${fileId}::uuid, ${w.author.id}::uuid)`;
        },
        { db: h.systemDb, context: { orgId: w.orgId } },
      );
      return { assetId: asset.body.id, fileId, versionId };
    };
    const fa = await mk('a.png');
    const fb = await mk('b.png');
    const a = await atClientStep(w, { media: [{ assetVersionId: fa.versionId }] });
    const b = await atClientStep(w, { media: [{ assetVersionId: fb.versionId }] });
    const svc = h.app.get(ContentApprovalsService, { strict: false });
    const actor = await h.actor(w.orgId, w.clientA.user);
    const may = (asset: string, file: string, request: string | null) =>
      withTenant(
        w.orgId,
        w.clientA.user.id,
        (tx) => svc.mayOpenFile(tx, actor, asset, file, request),
        { db: h.db },
      );
    expect(await may(fa.assetId, fa.fileId, a.requestId)).toBe(true);
    expect(await may(fa.assetId, fa.fileId, b.requestId)).toBe(false);
    expect(await may(fb.assetId, fb.fileId, b.requestId)).toBe(true);
    expect(await may(fb.assetId, fb.fileId, a.requestId)).toBe(false);
    // and over http: request A never serves the file frozen into request B
    await expectErr(
      await w.clientA.api.get(
        `portal/content-approvals/${a.requestId}/files/${fb.fileId}/download`,
      ),
      404,
      'NOT_FOUND',
    );
    expect(
      (
        await w.clientA.api.get(
          `portal/content-approvals/${a.requestId}/files/${fa.fileId}/download`,
        )
      ).status,
    ).toBe(200);
  });
});
