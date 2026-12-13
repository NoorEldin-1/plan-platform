import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { withSystem, withTenant } from '@plan/database';
import type { ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  bootOrgAccess,
  type OrgAccessHarness,
  type TestOrg,
} from '../../../testing/org-access-harness.js';
import { makeKit, uuid0 } from '../../sprints/planning.test-support.js';
import { hashSnapshot, type ContentSnapshot } from '../content.snapshot.js';
import { MediaService } from '../media.service.js';
import type { PostDetailDto } from '../posts.service.js';
import {
  ClientApprovers,
  explicitMembershipResolver,
  type ClientApproverResolver,
} from './client-approvers.js';
import type {
  ApprovalSettingsDto,
  ContentApprovalPreviewDto,
  ContentApprovalSummaryDto,
  PostApprovalDto,
} from './content-approvals.service.js';

// Task 3.3: content approvals against the real module stack and PostgreSQL. Each group runs in its own fresh
// organization (owner, author, QA, marketing approvers, brand approver, client) so the approver sets are exact.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
const kit = makeKit(() => h);
const { expectErr } = kit;
let seq = 0;
const uniq = (): string => `${Date.now()}-${++seq}`;

type Added = Awaited<ReturnType<TestOrg['addMember']>>;
interface Person {
  user: Added['user'];
  id: string;
  api: ActingClient;
}
interface World {
  t: TestOrg;
  orgId: string;
  owner: Person;
  author: Person; // marketing_manager: creates, owns and submits content
  author2: Person; // another marketing_manager: a colleague who may submit what `author` owns
  qa: Person; // team_lead
  qa2: Person; // team_lead
  mkt: Person; // marketing_manager (the marketing approvers; the authors are excluded)
  mkt2: Person; // marketing_manager
  brandApprover: Person; // executive: sees no brand, may only decide what is assigned
  client: Person; // executive: approval.read + approval.decide, member of no brand (an external client role cannot decide in the engine)
  outsider: Person; // employee, no relation to anything
  brandId: string;
  accountId: string;
}

async function buildWorld(): Promise<World> {
  const t = await h.freshOrg(`CA ${uniq()}`);
  const person = (m: Added): Person => ({
    user: m.user,
    id: m.membership.id,
    api: h.api.as(m.user, t.org.id),
  });
  const add = async (role: string, label: string): Promise<Person> =>
    person(await t.addMember(role, { label }));
  const owner = person(t.owner);
  const author = await add('marketing_manager', 'Author');
  const author2 = await add('marketing_manager', 'Author two');
  const qa = await add('team_lead', 'QA one');
  const qa2 = await add('team_lead', 'QA two');
  const mkt = await add('marketing_manager', 'Marketing one');
  const mkt2 = await add('marketing_manager', 'Marketing two');
  const brandApprover = await add('executive', 'Brand approver');
  const client = await add('executive', 'Client');
  const outsider = await add('employee', 'Outsider');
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
  return {
    t,
    orgId: t.org.id,
    owner,
    author,
    author2,
    qa,
    qa2,
    mkt,
    mkt2,
    brandApprover,
    client,
    outsider,
    brandId: brand.body.id,
    accountId: account.id,
  };
}

async function mkPost(w: World, by: Person = w.author, over: Record<string, unknown> = {}) {
  const res = await by.api.post<PostDetailDto>('content/posts', {
    brandId: w.brandId,
    title: `Post ${uniq()}`,
    caption: 'Launch day',
    variants: [{ socialAccountId: w.accountId }],
    ...over,
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

const getPost = async (w: World, id: string): Promise<PostDetailDto> =>
  (await w.owner.api.get<PostDetailDto>(`content/posts/${id}`)).body;

/** Submits (the freeze opens the approval request) and returns the post and its newest request. */
async function submit(w: World, post: PostDetailDto, by: Person = w.author) {
  const res = await by.api.post<PostDetailDto>(`content/posts/${post.id}/submit`, {});
  expect(res.status, res.text).toBe(200);
  const list = await w.owner.api.get<{ items: PostApprovalDto[] }>(
    `content/posts/${post.id}/approvals`,
  );
  expect(list.status, list.text).toBe(200);
  return { post: res.body, request: list.body.items[0]!, requests: list.body.items };
}

const decide = (
  api: ActingClient,
  requestId: string,
  revision: number,
  decision: 'approve' | 'reject' | 'request_changes' = 'approve',
  extra: Record<string, unknown> = {},
) =>
  api.post<{ id: string; status: string }>(`approvals/requests/${requestId}/decisions`, {
    decision,
    resourceRevision: revision,
    ...(decision === 'approve' ? {} : { reason: 'Please rework' }),
    ...extra,
  });

/** One rejection does not close an `any` step with two approvers: both QA members reject. */
async function rejectRequest(w: World, requestId: string, revision: number): Promise<void> {
  expect((await decide(w.qa.api, requestId, revision, 'reject')).status).toBe(200);
  expect((await decide(w.qa2.api, requestId, revision, 'reject')).status).toBe(200);
}

async function requestRow(w: World, id: string) {
  const res = await w.owner.api.get<{
    id: string;
    status: string;
    data: Record<string, unknown>;
    steps: { key: string; status: string; approvers: { membershipId: string }[] }[];
  }>(`approvals/requests/${id}`);
  expect(res.status, res.text).toBe(200);
  return res.body;
}

describe('default templates', () => {
  it('every organization starts with the default content route (QA, marketing, brand, client)', async () => {
    const w = await buildWorld();
    const res = await w.owner.api.get<{
      items: { id: string; key: string; resourceType: string }[];
    }>('approvals/templates?limit=100');
    expect(res.status, res.text).toBe(200);
    const t = res.body.items.find((x) => x.key === 'content-default');
    expect(t).toMatchObject({ resourceType: 'content_post' });
    const detail = await w.owner.api.get<{
      latest: { definition: { steps: { key: string }[]; exceptionOwner: unknown } };
    }>(`approvals/templates/${t!.id}`);
    expect(detail.body.latest.definition.steps.map((s) => s.key)).toEqual([
      'qa',
      'marketing',
      'brand',
      'client',
    ]);
    expect(detail.body.latest.definition.exceptionOwner).toEqual({
      type: 'role',
      roleKey: 'owner',
    });
  });

  it('the demo organizations got exactly one default template (migration / trigger)', async () => {
    for (const org of [h.fx.orgA, h.fx.orgB]) {
      const rows = await withSystem(
        (tx) => tx.approvalTemplate.findMany({ where: { key: 'content-default' } }),
        { db: h.systemDb, context: { orgId: org.id } },
      );
      expect(rows).toHaveLength(1);
    }
  });

  it('the provisioning function only works inside the tenant it is called for', async () => {
    const w = await buildWorld();
    await expect(
      withTenant(
        h.fx.orgB.id,
        h.fx.orgB.users.owner.id,
        (tx) => tx.$executeRaw`SELECT plan_ensure_content_approval_templates(${w.orgId}::uuid)`,
        { db: h.db },
      ),
    ).rejects.toThrow(/tenant context/);
  });
});

describe('the approval route: QA, then marketing, bound to the frozen version', () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  });

  it('submit freezes a version and opens a request bound to that exact version and hash', async () => {
    const { post, request } = await submit(w, await mkPost(w));
    expect(post.status).toBe('in_review');
    expect(request).toMatchObject({
      status: 'pending',
      resourceRevision: post.revision,
      versionId: post.currentVersionId,
      versionNo: 1,
    });
    const req = await requestRow(w, request.requestId);
    const version = await w.author.api.get<{ contentHash: string }>(
      `content/posts/${post.id}/versions/${post.currentVersionId}`,
    );
    expect(req.data).toMatchObject({
      postId: post.id,
      versionId: post.currentVersionId,
      contentHash: version.body.contentHash,
      brandApprovalRequired: false,
      clientApprovalRequired: false,
    });
    expect(req.steps.map((s) => s.key)).toEqual(['qa', 'marketing', 'brand', 'client']);
    expect(req.steps[0]!.approvers.map((a) => a.membershipId).sort()).toEqual(
      [w.qa.id, w.qa2.id].sort(),
    );
    expect(req.data.excludedApproverIds).toEqual([w.author.id]);
  });

  it('QA then marketing approve: the post becomes approved on exactly that version', async () => {
    const { post, request } = await submit(w, await mkPost(w));
    expect((await decide(w.qa.api, request.requestId, post.revision)).status).toBe(200);
    expect((await getPost(w, post.id)).status).toBe('in_review');
    const final = await decide(w.mkt.api, request.requestId, post.revision);
    expect(final.status, final.text).toBe(200);
    expect(final.body.status).toBe('approved');
    const after = await getPost(w, post.id);
    expect(after.status).toBe('approved');
    expect(after.approvedVersionId).toBe(post.currentVersionId);
    expect(after.revision).toBe(post.revision);
    const status = await kit.audit(w.orgId, 'content.post.status');
    expect(status.some((a) => (a.summary as { to?: string }).to === 'approved')).toBe(true);
    const row = await requestRow(w, request.requestId);
    expect(row.steps.map((s) => s.status)).toEqual(['approved', 'approved', 'skipped', 'skipped']);
  });

  it('changes requested sends the post back, the author edits and resubmits a new revision', async () => {
    const { post, request } = await submit(w, await mkPost(w));
    const res = await decide(w.qa.api, request.requestId, post.revision, 'request_changes');
    expect(res.status, res.text).toBe(200);
    expect(res.body.status).toBe('changes_requested');
    const back = await getPost(w, post.id);
    expect(back.status).toBe('changes_requested');
    expect(back.approvedVersionId).toBeNull();

    // resubmitting the identical revision is refused with a clear reason, and changes nothing
    await expectErr(
      await w.author.api.post(`content/posts/${post.id}/submit`, {}),
      409,
      'CONTENT_APPROVAL_NO_CHANGES',
    );
    expect((await getPost(w, post.id)).status).toBe('changes_requested');

    const edited = await w.author.api.patch<PostDetailDto>(`content/posts/${post.id}`, {
      expectedVersion: back.version,
      caption: 'Reworked caption',
    });
    expect(edited.status, edited.text).toBe(200);
    expect(edited.body.status).toBe('in_production');
    expect(edited.body.revision).toBe(post.revision + 1);
    const again = await submit(w, edited.body);
    expect(again.request.requestId).not.toBe(request.requestId);
    expect(again.request).toMatchObject({ status: 'pending', versionNo: 2 });
    expect(again.requests.map((r) => r.status)).toEqual(['pending', 'changes_requested']);
  });

  it('a rejection returns the post to production and closes the round', async () => {
    const { post, request } = await submit(w, await mkPost(w));
    await rejectRequest(w, request.requestId, post.revision);
    const back = await getPost(w, post.id);
    expect(back.status).toBe('in_production');
    expect(back.currentVersionId).toBeNull();
    expect((await requestRow(w, request.requestId)).status).toBe('rejected');
  });

  it('an edit while the review is open withdraws the request; the old request cannot be decided', async () => {
    const { post, request } = await submit(w, await mkPost(w));
    const edit = await w.author.api.patch<PostDetailDto>(`content/posts/${post.id}`, {
      expectedVersion: post.version,
      caption: 'Changed under review',
    });
    expect(edit.status, edit.text).toBe(200);
    expect(edit.body.status).toBe('in_production');
    expect((await requestRow(w, request.requestId)).status).toBe('cancelled');
    await expectErr(
      await decide(w.qa.api, request.requestId, post.revision),
      409,
      'REQUEST_NOT_PENDING',
    );
    expect((await getPost(w, post.id)).status).toBe('in_production');
  });

  it('withdrawing or cancelling the post withdraws the request', async () => {
    const a = await submit(w, await mkPost(w));
    const back = await w.author.api.post(`content/posts/${a.post.id}/transitions`, {
      to: 'in_production',
    });
    expect(back.status, back.text).toBe(200);
    expect((await requestRow(w, a.request.requestId)).status).toBe('cancelled');

    const b = await submit(w, await mkPost(w));
    const cancelled = await w.author.api.post(`content/posts/${b.post.id}/transitions`, {
      to: 'cancelled',
    });
    expect(cancelled.status, cancelled.text).toBe(200);
    expect((await requestRow(w, b.request.requestId)).status).toBe('cancelled');
    expect((await getPost(w, b.post.id)).status).toBe('cancelled');
  });

  it('cancelling the request in the approvals API pulls the post back to production', async () => {
    const { post, request } = await submit(w, await mkPost(w));
    const res = await w.author.api.post(`approvals/requests/${request.requestId}/cancel`, {
      reason: 'Wrong version',
    });
    expect(res.status, res.text).toBe(200);
    const after = await getPost(w, post.id);
    expect(after.status).toBe('in_production');
    expect(after.approvedVersionId).toBeNull();
  });

  it('a decision on another revision than the one under review is refused', async () => {
    const { post, request } = await submit(w, await mkPost(w));
    await expectErr(
      await decide(w.qa.api, request.requestId, post.revision + 5),
      409,
      'STALE_REVISION',
    );
    expect((await getPost(w, post.id)).status).toBe('in_review');
  });

  it('only the approvers of the active step may decide', async () => {
    const { post, request } = await submit(w, await mkPost(w));
    // marketing is not on the QA step; a member without approval rights cannot decide at all
    await expectErr(await decide(w.mkt.api, request.requestId, post.revision), 403, 'NOT_ASSIGNED');
    expect((await decide(w.outsider.api, request.requestId, post.revision)).status).toBe(403);
    expect((await getPost(w, post.id)).status).toBe('in_review');
  });
});

describe('separation of duties', () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  });

  it('the submitter cannot decide, whatever role they hold', async () => {
    const { post, request } = await submit(w, await mkPost(w));
    for (const decision of ['approve', 'reject', 'request_changes'] as const) {
      await expectErr(
        await decide(w.author.api, request.requestId, post.revision, decision),
        403,
        'SELF_APPROVAL',
      );
    }
    expect((await getPost(w, post.id)).status).toBe('in_review');
  });

  it('the author cannot decide even when a colleague submitted the content', async () => {
    // `author` owns and created the post; `author2` (also a marketing manager) freezes and submits it
    const draft = await mkPost(w, w.author, { ownerMembershipId: w.author.id });
    const { post, request } = await submit(w, draft, w.author2);
    const req = await requestRow(w, request.requestId);
    expect([...(req.data.excludedApproverIds as string[])].sort()).toEqual(
      [w.author.id, w.author2.id].sort(),
    );
    expect((await decide(w.qa.api, request.requestId, post.revision)).status).toBe(200);
    const marketing = (await requestRow(w, request.requestId)).steps[1]!.approvers.map(
      (a) => a.membershipId,
    );
    expect(marketing).not.toContain(w.author.id);
    expect(marketing).not.toContain(w.author2.id);
    await expectErr(
      await decide(w.author.api, request.requestId, post.revision),
      403,
      'SELF_APPROVAL',
    );
    await expectErr(
      await decide(w.author2.api, request.requestId, post.revision),
      403,
      'SELF_APPROVAL',
    );
    expect((await decide(w.mkt2.api, request.requestId, post.revision)).body.status).toBe(
      'approved',
    );
  });

  it('the author cannot use a delegation to decide for someone else', async () => {
    const { post, request } = await submit(w, await mkPost(w));
    const del = await w.owner.api.post('approvals/delegations', {
      delegatorMembershipId: w.qa.id,
      delegateMembershipId: w.author.id,
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(del.status, del.text).toBe(201);
    await expectErr(
      await decide(w.author.api, request.requestId, post.revision, 'approve', {
        onBehalfOf: w.qa.id,
      }),
      403,
      'SELF_APPROVAL',
    );
  });

  it('a content request cannot be filed by hand: wrong state, wrong submitter, duplicate', async () => {
    const file = (by: Person, post: PostDetailDto) =>
      by.api.post('approvals/requests', {
        resourceType: 'content_post',
        resourceId: post.id,
        resourceRevision: post.revision,
        templateKey: 'content-default',
      });
    const draft = await mkPost(w);
    await expectErr(await file(w.author, draft), 409, 'CONTENT_APPROVAL_NOT_IN_REVIEW');
    const { post } = await submit(w, draft);
    // somebody else than the member who froze the version
    await expectErr(await file(w.author2, post), 409, 'CONTENT_APPROVAL_NOT_SUBMITTER');
    // the freezer filing it a second time
    await expectErr(await file(w.author, post), 409, 'DUPLICATE_SUBMISSION');
    expect(
      (await w.owner.api.get<{ items: unknown[] }>(`content/posts/${post.id}/approvals`)).body
        .items,
    ).toHaveLength(1);
  });
});

describe('concurrent decisions and edits', () => {
  it('two approvers deciding the same step at once: exactly one wins, the other is refused', async () => {
    const w = await buildWorld();
    const { post, request } = await submit(w, await mkPost(w));
    const results = await Promise.all([
      decide(w.qa.api, request.requestId, post.revision),
      decide(w.qa2.api, request.requestId, post.revision),
    ]);
    // the loser waits for the winner's step to close and is then no longer an approver of it
    expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
    const row = await requestRow(w, request.requestId);
    expect(row.status).toBe('pending');
    expect(row.steps[0]!.status).toBe('approved');
    expect(row.steps[1]!.status).toBe('active');
  });

  it('the final approval racing an edit never approves content that changed', async () => {
    const w = await buildWorld();
    const { post, request } = await submit(w, await mkPost(w));
    expect((await decide(w.qa.api, request.requestId, post.revision)).status).toBe(200);
    const [approve, edit] = await Promise.all([
      decide(w.mkt.api, request.requestId, post.revision),
      w.author.api.patch<PostDetailDto>(`content/posts/${post.id}`, {
        expectedVersion: post.version,
        caption: 'Edited while approving',
      }),
    ]);
    expect(edit.status, edit.text).toBe(200);
    const after = await getPost(w, post.id);
    // whichever way the race went, the edited revision is not approved
    expect(after.revision).toBe(post.revision + 1);
    expect(after.status).toBe('in_production');
    expect(after.approvedVersionId).toBeNull();
    if (approve.status !== 200) expect(approve.status).toBe(409);
  });

  it('a decision after the post was edited cannot approve the old version', async () => {
    const w = await buildWorld();
    const { post, request } = await submit(w, await mkPost(w));
    await w.author.api.patch(`content/posts/${post.id}`, {
      expectedVersion: post.version,
      caption: 'v2',
    });
    expect((await decide(w.qa.api, request.requestId, post.revision)).status).toBe(409);
    expect((await getPost(w, post.id)).approvedVersionId).toBeNull();
  });
});

describe('brand and client approval, brand-level route', () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  });
  const settingsUrl = (): string => `content/brands/${w.brandId}/approval-settings`;

  it('reads the default route, then a brand manager configures it', async () => {
    const got = await w.author.api.get<ApprovalSettingsDto>(settingsUrl());
    expect(got.status, got.text).toBe(200);
    expect(got.body).toMatchObject({
      effectiveTemplateKey: 'content-default',
      brandApprovalRequired: false,
      version: null,
      canManage: true,
    });
    const put = await w.author.api.put<ApprovalSettingsDto>(settingsUrl(), {
      templateKey: null,
      brandApprovalRequired: true,
      brandApproverMembershipIds: [w.brandApprover.id],
      clientApprovalRequired: true,
      clientRecipientIds: [w.client.id],
    });
    expect(put.status, put.text).toBe(200);
    expect(put.body).toMatchObject({ version: 1, brandApprovalRequired: true });
    expect(
      (await kit.audit(w.orgId, 'content.approval_settings.update')).length,
    ).toBeGreaterThanOrEqual(1);
  });

  it('QA, marketing, brand and client all have to approve, in that order', async () => {
    const { post, request } = await submit(w, await mkPost(w));
    const req = await requestRow(w, request.requestId);
    expect(req.data).toMatchObject({
      brandApprovalRequired: true,
      brandApproverIds: [w.brandApprover.id],
      clientApprovalRequired: true,
      clientApproverIds: [w.client.id],
    });
    expect((await decide(w.qa.api, request.requestId, post.revision)).status).toBe(200);
    expect((await decide(w.mkt.api, request.requestId, post.revision)).status).toBe(200);
    expect((await getPost(w, post.id)).status).toBe('in_review');
    // the client cannot jump the queue; the brand approver goes first
    await expectErr(
      await decide(w.client.api, request.requestId, post.revision),
      403,
      'NOT_ASSIGNED',
    );
    expect((await decide(w.brandApprover.api, request.requestId, post.revision)).status).toBe(200);
    expect((await getPost(w, post.id)).status).toBe('in_review');
    const last = await decide(w.client.api, request.requestId, post.revision);
    expect(last.status, last.text).toBe(200);
    expect(last.body.status).toBe('approved');
    expect((await getPost(w, post.id)).approvedVersionId).toBe(post.currentVersionId);
  });

  it('a client who requests changes sends the post back', async () => {
    const { post, request } = await submit(w, await mkPost(w));
    await decide(w.qa.api, request.requestId, post.revision);
    await decide(w.mkt.api, request.requestId, post.revision);
    await decide(w.brandApprover.api, request.requestId, post.revision);
    const res = await decide(w.client.api, request.requestId, post.revision, 'request_changes');
    expect(res.status, res.text).toBe(200);
    expect((await getPost(w, post.id)).status).toBe('changes_requested');
  });

  it('a pluggable client resolver decides who may approve as the client', async () => {
    const clients = h.app.get(ClientApprovers, { strict: false });
    const calls: { recipientIds: readonly string[]; versionId: string }[] = [];
    const portal: ClientApproverResolver = {
      resolve: async (_tx, ctx) => {
        calls.push({ recipientIds: ctx.recipientIds, versionId: ctx.versionId });
        return [w.outsider.id];
      },
      invalidRecipients: async () => [],
    };
    clients.use(portal);
    try {
      const { post, request } = await submit(w, await mkPost(w));
      // asked during the pre-submit check and again when the request freezes its data (a resolver must be
      // repeatable): every ask carries the brand's recipient list and the exact frozen version
      expect(calls.length).toBeGreaterThanOrEqual(1);
      for (const call of calls)
        expect(call).toEqual({ recipientIds: [w.client.id], versionId: post.currentVersionId });
      expect((await requestRow(w, request.requestId)).data.clientApproverIds).toEqual([
        w.outsider.id,
      ]);
    } finally {
      clients.use(explicitMembershipResolver);
    }
  });

  it('refuses to submit when the client step would have nobody to approve it', async () => {
    const clients = h.app.get(ClientApprovers, { strict: false });
    clients.use({ resolve: async () => [], invalidRecipients: async () => [] });
    try {
      const post = await mkPost(w);
      await expectErr(
        await w.author.api.post(`content/posts/${post.id}/submit`, {}),
        422,
        'CONTENT_APPROVAL_NO_CLIENT_APPROVER',
      );
      // the failed submission left nothing behind
      expect((await getPost(w, post.id)).status).toBe('draft');
      expect(
        (await w.owner.api.get<{ items: unknown[] }>(`content/posts/${post.id}/approvals`)).body
          .items,
      ).toHaveLength(0);
    } finally {
      clients.use(explicitMembershipResolver);
    }
  });

  it('the brand can route its content through its own template; a hand-filed request cannot dodge it', async () => {
    const key = `quick-${uniq()}`;
    const tpl = await w.owner.api.post('approvals/templates', {
      key,
      name: 'Quick',
      resourceType: 'content_post',
      definition: {
        exceptionOwner: { type: 'role', roleKey: 'owner' },
        separationOfDuties: true,
        steps: [
          {
            key: 'one',
            name: 'One',
            rule: { mode: 'any' },
            approvers: [{ type: 'person', membershipId: w.mkt2.id }],
          },
        ],
      },
    });
    expect(tpl.status, tpl.text).toBe(201);
    const cur = await w.author.api.get<ApprovalSettingsDto>(settingsUrl());
    const put = await w.author.api.put<ApprovalSettingsDto>(settingsUrl(), {
      expectedVersion: cur.body.version,
      templateKey: key,
      brandApprovalRequired: false,
      brandApproverMembershipIds: [],
      clientApprovalRequired: false,
      clientRecipientIds: [],
    });
    expect(put.status, put.text).toBe(200);
    expect(put.body.effectiveTemplateKey).toBe(key);

    const { post, request } = await submit(w, await mkPost(w));
    expect((await requestRow(w, request.requestId)).steps.map((s) => s.key)).toEqual(['one']);
    // the default route is not this brand's route: a hand-filed request on it is refused
    const byHand = await w.author.api.post('approvals/requests', {
      resourceType: 'content_post',
      resourceId: post.id,
      resourceRevision: post.revision,
      templateKey: 'content-default',
    });
    await expectErr(byHand, 422, 'CONTENT_APPROVAL_ROUTE_MISMATCH');
    expect((await decide(w.mkt2.api, request.requestId, post.revision)).body.status).toBe(
      'approved',
    );
    // an archived template can no longer be the route: the submission says so instead of using another route
    const archived = await w.owner.api.get<{ items: { id: string; key: string }[] }>(
      'approvals/templates?limit=100',
    );
    const id = archived.body.items.find((t) => t.key === key)!.id;
    expect((await w.owner.api.post(`approvals/templates/${id}/archive`, {})).status).toBeLessThan(
      300,
    );
    const next = await mkPost(w);
    await expectErr(
      await w.author.api.post(`content/posts/${next.id}/submit`, {}),
      422,
      'CONTENT_APPROVAL_TEMPLATE_INVALID',
    );
    expect((await getPost(w, next.id)).status).toBe('draft');
  });

  it('settings validation, authorization and isolation', async () => {
    const url = settingsUrl();
    const cur = await w.author.api.get<ApprovalSettingsDto>(url);
    const base = {
      ...(cur.body.version ? { expectedVersion: cur.body.version } : {}),
      templateKey: null,
      brandApprovalRequired: false,
      brandApproverMembershipIds: [],
      clientApprovalRequired: false,
      clientRecipientIds: [],
    };
    expect((await h.api.anonymous(w.orgId).request('GET', url)).status).toBe(401);
    expect((await w.outsider.api.get(url)).status).toBe(403);
    expect((await w.qa.api.put(url, base)).status).toBe(403);
    await expectErr(
      await w.owner.api.get(`content/brands/${uuid0}/approval-settings`),
      404,
      'NOT_FOUND',
    );
    await expectErr(
      await w.owner.api.get('content/brands/nope/approval-settings'),
      400,
      'INVALID_ID',
    );
    await expectErr(await w.author.api.put(url, { ...base, extra: 1 }), 422, 'VALIDATION_FAILED');
    await expectErr(
      await w.author.api.put(url, { ...base, brandApprovalRequired: true }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await w.author.api.put(url, { ...base, clientApprovalRequired: true }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await w.author.api.put(url, { ...base, templateKey: 'no-such-template' }),
      422,
      'CONTENT_APPROVAL_TEMPLATE_INVALID',
    );
    await expectErr(
      await w.author.api.put(url, { ...base, templateKey: 'Bad Key' }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await w.author.api.put(url, {
        ...base,
        brandApprovalRequired: true,
        brandApproverMembershipIds: [randomUUID()],
      }),
      422,
      'CONTENT_APPROVAL_APPROVER_INVALID',
    );
    await expectErr(
      await w.author.api.put(url, {
        ...base,
        clientApprovalRequired: true,
        clientRecipientIds: [randomUUID()],
      }),
      422,
      'CONTENT_APPROVAL_APPROVER_INVALID',
    );
    await expectErr(
      await w.author.api.put(url, { ...base, expectedVersion: 99 }),
      409,
      'STALE_VERSION',
    );
    const { expectedVersion: _drop, ...withoutVersion } = base as { expectedVersion?: number };
    await expectErr(await w.author.api.put(url, withoutVersion), 422, 'VALIDATION_FAILED');
    const foreign = h.api.as(h.fx.orgB.users.owner, h.fx.orgB.id);
    await expectErr(await foreign.get(url), 404, 'NOT_FOUND');
    await expectErr(await foreign.put(url, base), 404, 'NOT_FOUND');
  });
});

describe('exact-version preview', () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  });
  const previewUrl = (requestId: string): string => `content/approvals/${requestId}/preview`;

  it('shows the frozen version byte for byte, per channel, with its hash verified', async () => {
    const { post, request } = await submit(
      w,
      await mkPost(w, w.author, { caption: 'Original caption' }),
    );
    const version = await w.author.api.get<{
      id: string;
      contentHash: string;
      snapshot: ContentSnapshot;
    }>(`content/posts/${post.id}/versions/${post.currentVersionId}`);
    const res = await w.qa.api.get<ContentApprovalPreviewDto>(previewUrl(request.requestId));
    expect(res.status, res.text).toBe(200);
    expect(res.body.snapshot).toEqual(version.body.snapshot);
    expect(hashSnapshot(res.body.snapshot)).toBe(version.body.contentHash);
    expect(res.body.version).toMatchObject({
      id: post.currentVersionId,
      versionNo: 1,
      contentHash: version.body.contentHash,
      verified: true,
    });
    expect(res.body.version.frozenBy.membershipId).toBe(w.author.id);
    expect(res.body.snapshot.variants).toHaveLength(1);
    expect(res.body.snapshot.variants[0]).toMatchObject({
      socialAccountId: w.accountId,
      copy: 'Original caption',
    });
    expect(res.body.post).toMatchObject({ id: post.id, title: post.title, stale: false });
    expect(res.body.request?.my.canDecide).toBe(true);
  });

  it('keeps showing what was submitted after the post moves on, and flags it stale', async () => {
    const { post, request } = await submit(w, await mkPost(w, w.author, { caption: 'Before' }));
    await w.author.api.patch(`content/posts/${post.id}`, {
      expectedVersion: post.version,
      caption: 'After',
    });
    const res = await w.qa.api.get<ContentApprovalPreviewDto>(previewUrl(request.requestId));
    expect(res.status, res.text).toBe(200);
    expect(res.body.snapshot.caption).toBe('Before');
    expect(res.body.post.stale).toBe(true);
    expect(res.body.requestStatus).toBe('cancelled');
    expect(res.body.version.verified).toBe(true);
  });

  it('is visible to the submitter, assigned approvers and brand readers; nobody else', async () => {
    const { request } = await submit(w, await mkPost(w));
    const url = previewUrl(request.requestId);
    for (const p of [w.author, w.qa, w.qa2, w.owner, w.mkt])
      expect((await p.api.get(url)).status, p.id).toBe(200);
    // approval rights but no relation to this request and no brand access
    await expectErr(await w.client.api.get(url), 404, 'NOT_FOUND');
    await expectErr(await w.brandApprover.api.get(url), 404, 'NOT_FOUND');
    // no approval or social scope at all: refused at the door, not hidden
    await expectErr(await w.outsider.api.get(url), 403, 'FORBIDDEN');
    await expectErr(await w.owner.api.get('content/approvals/nope/preview'), 400, 'INVALID_ID');
    await expectErr(await w.owner.api.get(previewUrl(uuid0)), 404, 'NOT_FOUND');
    const foreign = h.api.as(h.fx.orgB.users.owner, h.fx.orgB.id);
    await expectErr(await foreign.get(url), 404, 'NOT_FOUND');
    expect((await h.api.anonymous(w.orgId).request('GET', url)).status).toBe(401);
  });

  it('an active delegate sees what they are asked to decide, a revoked delegation no longer', async () => {
    const { request } = await submit(w, await mkPost(w));
    const del = await w.owner.api.post<{ id: string }>('approvals/delegations', {
      delegatorMembershipId: w.qa.id,
      delegateMembershipId: w.client.id,
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(del.status, del.text).toBe(201);
    const url = previewUrl(request.requestId);
    expect((await w.client.api.get(url)).status).toBe(200);
    expect(
      (await w.owner.api.post(`approvals/delegations/${del.body.id}/revoke`, {})).status,
    ).toBeLessThan(300);
    await expectErr(await w.client.api.get(url), 404, 'NOT_FOUND');
  });

  it('the preview of a request that is not about content is a 404', async () => {
    const resourceType = `other-${uniq()}`;
    const tpl = await w.owner.api.post<{ id: string }>('approvals/templates', {
      key: `other-${uniq()}`,
      name: 'Other',
      resourceType,
      definition: {
        exceptionOwner: { type: 'role', roleKey: 'owner' },
        separationOfDuties: true,
        steps: [
          {
            key: 's',
            name: 'S',
            rule: { mode: 'any' },
            approvers: [{ type: 'role', roleKey: 'owner' }],
          },
        ],
      },
    });
    const req = await w.author.api.post<{ id: string }>('approvals/requests', {
      templateId: tpl.body.id,
      resourceType,
      resourceId: randomUUID(),
      resourceRevision: 1,
      data: {},
    });
    expect(req.status, req.text).toBe(201);
    await expectErr(await w.owner.api.get(previewUrl(req.body.id)), 404, 'NOT_FOUND');
  });

  it('summaries describe inbox entries and leave out requests the caller cannot see', async () => {
    const a = await submit(w, await mkPost(w, w.author, { title: 'Summary post' }));
    const res = await w.qa.api.get<{ items: ContentApprovalSummaryDto[] }>(
      `content/approvals/summaries?requestIds=${a.request.requestId},${uuid0}`,
    );
    expect(res.status, res.text).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({
      requestId: a.request.requestId,
      postId: a.post.id,
      title: 'Summary post',
      versionNo: 1,
      stale: false,
    });
    expect(res.body.items[0]!.channels).toEqual([
      { provider: 'mock', accountName: 'Mock account' },
    ]);
    const none = await w.client.api.get<{ items: unknown[] }>(
      `content/approvals/summaries?requestIds=${a.request.requestId}`,
    );
    expect(none.status, none.text).toBe(200);
    expect(none.body.items).toEqual([]);
    await expectErr(
      await w.outsider.api.get(`content/approvals/summaries?requestIds=${a.request.requestId}`),
      403,
      'FORBIDDEN',
    );
    await expectErr(
      await w.qa.api.get('content/approvals/summaries?requestIds=nope'),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(await w.qa.api.get('content/approvals/summaries'), 422, 'VALIDATION_FAILED');
  });

  it('the approval history of a post needs read access to the brand', async () => {
    const { post } = await submit(w, await mkPost(w));
    expect((await w.owner.api.get(`content/posts/${post.id}/approvals`)).status).toBe(200);
    expect((await w.outsider.api.get(`content/posts/${post.id}/approvals`)).status).toBe(403);
    await expectErr(await w.owner.api.get(`content/posts/${uuid0}/approvals`), 404, 'NOT_FOUND');
    const foreign = h.api.as(h.fx.orgB.users.owner, h.fx.orgB.id);
    await expectErr(await foreign.get(`content/posts/${post.id}/approvals`), 404, 'NOT_FOUND');
  });
});

// ---- review hardening ---------------------------------------------------------------------------------------

describe('media access of reviewers is limited to the exact frozen files', () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  });
  const previewUrl = (requestId: string): string => `content/approvals/${requestId}/preview`;

  const mkAsset = async (): Promise<string> => {
    const asset = await w.author.api.post<{ id: string }>('content/media', {
      brandId: w.brandId,
      name: `Asset ${uniq()}`,
      kind: 'image',
    });
    expect(asset.status, asset.text).toBe(201);
    return asset.body.id;
  };
  // fixture rows for an asset version (the upload flow belongs to the files module)
  const addVersion = async (assetId: string, versionNo: number) => {
    const fileId = randomUUID();
    const versionId = randomUUID();
    await withSystem(
      async (tx) => {
        await tx.$executeRaw`INSERT INTO files (id, organization_id, uploaded_by_membership_id, resource_type, resource_id, file_name, declared_mime, detected_mime, size_bytes, sha256, storage_key, status, scanned_at, expires_at, completed_at)
          VALUES (${fileId}::uuid, ${w.orgId}::uuid, ${w.author.id}::uuid, 'media_asset', ${assetId}::uuid, 'pic.png', 'image/png', 'image/png', 10, ${'b'.repeat(64)}, ${`k/${fileId}`}, 'clean', now(), now(), now())`;
        await tx.$executeRaw`INSERT INTO media_asset_versions (id, organization_id, asset_id, version_no, file_id, created_by_membership_id)
          VALUES (${versionId}::uuid, ${w.orgId}::uuid, ${assetId}::uuid, ${versionNo}, ${fileId}::uuid, ${w.author.id}::uuid)`;
      },
      { db: h.systemDb, context: { orgId: w.orgId } },
    );
    return { fileId, versionId };
  };
  const media = (): MediaService => h.app.get(MediaService, { strict: false });
  const open = async (p: Person, assetId: string, fileId?: string): Promise<boolean> => {
    const actor = await h.actor(w.orgId, p.user);
    try {
      await withTenant(
        w.orgId,
        p.user.id,
        (tx) => media().authorizeFileRead(tx, actor, assetId, fileId),
        { db: h.db },
      );
      return true;
    } catch {
      return false;
    }
  };
  const httpStatus = async (p: Person, fileId: string): Promise<number> =>
    (await p.api.get(`files/${fileId}`)).status;

  it('an approver without brand access opens the files of the version they review, and only those', async () => {
    const assetId = await mkAsset();
    const otherAssetId = await mkAsset();
    const v1 = await addVersion(assetId, 1);
    const other = await addVersion(otherAssetId, 1);
    const { request } = await submit(
      w,
      await mkPost(w, w.author, { media: [{ assetVersionId: v1.versionId }] }),
    );
    const preview = await w.qa.api.get<ContentApprovalPreviewDto>(previewUrl(request.requestId));
    expect(preview.body.snapshot.variants[0]!.media).toEqual([
      expect.objectContaining({
        assetId,
        assetVersionId: v1.versionId,
        versionNo: 1,
        fileId: v1.fileId,
        sha256: 'b'.repeat(64),
        kind: 'image',
      }),
    ]);
    expect(await open(w.qa, assetId, v1.fileId)).toBe(true);
    expect(await httpStatus(w.qa, v1.fileId)).toBe(200);
    // another asset's file, a file of this asset the request never froze, and listing the asset: not granted
    expect(await open(w.qa, otherAssetId, other.fileId)).toBe(false);
    expect(await open(w.qa, assetId, other.fileId)).toBe(false);
    expect(await open(w.qa, assetId)).toBe(false);
    // people with no relation to the request
    expect(await open(w.client, assetId, v1.fileId)).toBe(false);
    expect(await open(w.outsider, assetId, v1.fileId)).toBe(false);
    expect(await httpStatus(w.outsider, v1.fileId)).toBe(404);
  });

  it('a past approver cannot open a newer version of the asset, whether the request was approved or not', async () => {
    const assetId = await mkAsset();
    const v1 = await addVersion(assetId, 1);
    const first = await submit(
      w,
      await mkPost(w, w.author, { media: [{ assetVersionId: v1.versionId }] }),
    );
    expect((await decide(w.qa.api, first.request.requestId, first.post.revision)).status).toBe(200);
    expect(
      (await decide(w.mkt.api, first.request.requestId, first.post.revision)).body.status,
    ).toBe('approved');
    // a newer version is uploaded later (an unreleased campaign)
    const v2 = await addVersion(assetId, 2);
    expect(await open(w.qa, assetId, v1.fileId)).toBe(true);
    expect(await httpStatus(w.qa, v1.fileId)).toBe(200);
    expect(await open(w.qa, assetId, v2.fileId)).toBe(false);
    expect(await httpStatus(w.qa, v2.fileId)).toBe(404);
    // members without brand visibility who never reviewed anything get nothing, old or new
    for (const p of [w.client, w.outsider]) {
      expect(await open(p, assetId, v2.fileId), 'newer version').toBe(false);
      expect(await httpStatus(p, v2.fileId), 'newer version over http').toBe(404);
    }

    // a rejected request is the same: its own frozen file, nothing newer
    const second = await submit(
      w,
      await mkPost(w, w.author, { media: [{ assetVersionId: v1.versionId }] }),
    );
    await rejectRequest(w, second.request.requestId, second.post.revision);
    expect(await open(w.qa2, assetId, v2.fileId)).toBe(false);
    expect(await httpStatus(w.qa2, v2.fileId)).toBe(404);
  });

  it('a withdrawn request grants nothing any more', async () => {
    const assetId = await mkAsset();
    const v1 = await addVersion(assetId, 1);
    const { post, request } = await submit(
      w,
      await mkPost(w, w.author, { media: [{ assetVersionId: v1.versionId }] }),
    );
    expect(await open(w.qa, assetId, v1.fileId)).toBe(true);
    const edit = await w.author.api.patch(`content/posts/${post.id}`, {
      expectedVersion: post.version,
      caption: 'Changed',
    });
    expect(edit.status, edit.text).toBe(200);
    expect((await requestRow(w, request.requestId)).status).toBe('cancelled');
    expect(await open(w.qa, assetId, v1.fileId)).toBe(false);
    expect(await httpStatus(w.qa, v1.fileId)).toBe(404);
  });

  it('an active delegate opens the frozen file, a revoked delegation does not', async () => {
    const assetId = await mkAsset();
    const v1 = await addVersion(assetId, 1);
    await submit(w, await mkPost(w, w.author, { media: [{ assetVersionId: v1.versionId }] }));
    const del = await w.owner.api.post<{ id: string }>('approvals/delegations', {
      delegatorMembershipId: w.qa.id,
      delegateMembershipId: w.client.id,
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(del.status, del.text).toBe(201);
    expect(await open(w.client, assetId, v1.fileId)).toBe(true);
    expect(
      (await w.owner.api.post(`approvals/delegations/${del.body.id}/revoke`, {})).status,
    ).toBeLessThan(300);
    expect(await open(w.client, assetId, v1.fileId)).toBe(false);
  });

  it('an asset shared by more than 50 requests is still readable by the approver of the oldest one', async () => {
    const assetId = await mkAsset();
    const v1 = await addVersion(assetId, 1);
    const media = [{ assetVersionId: v1.versionId }];
    // the first request is on the default route (QA reviews it) ...
    await submit(w, await mkPost(w, w.author, { media }));
    // ... the next 55 go to a route QA is not part of
    const key = `solo-${uniq()}`;
    const tpl = await w.owner.api.post('approvals/templates', {
      key,
      name: 'Solo',
      resourceType: 'content_post',
      definition: {
        exceptionOwner: { type: 'role', roleKey: 'owner' },
        separationOfDuties: true,
        steps: [
          {
            key: 'one',
            name: 'One',
            rule: { mode: 'any' },
            approvers: [{ type: 'person', membershipId: w.mkt2.id }],
          },
        ],
      },
    });
    expect(tpl.status, tpl.text).toBe(201);
    const url = `content/brands/${w.brandId}/approval-settings`;
    const put = await w.owner.api.put(url, {
      templateKey: key,
      brandApprovalRequired: false,
      brandApproverMembershipIds: [],
      clientApprovalRequired: false,
      clientRecipientIds: [],
    });
    expect(put.status, put.text).toBe(200);
    for (let chunk = 0; chunk < 5; chunk++) {
      await Promise.all(
        Array.from({ length: 11 }, async () => {
          const post = await mkPost(w, w.author, { media });
          const res = await w.author.api.post(`content/posts/${post.id}/submit`, {});
          expect(res.status, res.text).toBe(200);
        }),
      );
    }
    expect(await open(w.qa, assetId, v1.fileId)).toBe(true);
    expect(await httpStatus(w.qa, v1.fileId)).toBe(200);
    // mkt2 reviews the newest ones only through the other route: also fine, and an unrelated member is not
    expect(await open(w.mkt2, assetId, v1.fileId)).toBe(true);
    expect(await open(w.client, assetId, v1.fileId)).toBe(false);
  });
});

describe('races between a decision and an edit', () => {
  it('a non-final step decision racing an edit leaves no pending request behind', async () => {
    const w = await buildWorld();
    for (let i = 0; i < 4; i++) {
      const { post, request } = await submit(w, await mkPost(w));
      const [approve, edit] = await Promise.all([
        decide(w.qa.api, request.requestId, post.revision),
        w.author.api.patch<PostDetailDto>(`content/posts/${post.id}`, {
          expectedVersion: post.version,
          caption: `Edited ${i}`,
        }),
      ]);
      expect(edit.status, edit.text).toBe(200);
      expect([200, 409]).toContain(approve.status);
      const after = await getPost(w, post.id);
      expect(after.status).toBe('in_production');
      expect(after.approvedVersionId).toBeNull();
      // whichever side won, the old round is closed: no ghost in the marketing inbox
      expect((await requestRow(w, request.requestId)).status).not.toBe('pending');
      const pending = (
        await w.owner.api.get<{ items: PostApprovalDto[] }>(`content/posts/${post.id}/approvals`)
      ).body.items.filter((r) => r.status === 'pending');
      expect(pending).toEqual([]);
    }
  });
});

describe('approval routes: every refusal', () => {
  it('brand and client approvers must be able to decide', async () => {
    const w = await buildWorld();
    const url = `content/brands/${w.brandId}/approval-settings`;
    const base = {
      templateKey: null,
      brandApprovalRequired: false,
      brandApproverMembershipIds: [],
      clientApprovalRequired: false,
      clientRecipientIds: [],
    };
    // an employee holds no approval.decide: naming them could never be satisfied
    await expectErr(
      await w.author.api.put(url, {
        ...base,
        brandApprovalRequired: true,
        brandApproverMembershipIds: [w.outsider.id],
      }),
      422,
      'CONTENT_APPROVAL_APPROVER_INVALID',
    );
    await expectErr(
      await w.author.api.put(url, {
        ...base,
        clientApprovalRequired: true,
        clientRecipientIds: [w.outsider.id],
      }),
      422,
      'CONTENT_APPROVAL_APPROVER_INVALID',
    );
  });

  it('brand approval with no active approver left is refused at submit and leaves nothing behind', async () => {
    const w = await buildWorld();
    const url = `content/brands/${w.brandId}/approval-settings`;
    const put = await w.author.api.put(url, {
      templateKey: null,
      brandApprovalRequired: true,
      brandApproverMembershipIds: [w.brandApprover.id],
      clientApprovalRequired: false,
      clientRecipientIds: [],
    });
    expect(put.status, put.text).toBe(200);
    await withSystem(
      (tx) =>
        tx.$executeRaw`UPDATE memberships SET status = 'suspended' WHERE id = ${w.brandApprover.id}::uuid AND organization_id = ${w.orgId}::uuid`,
      { db: h.systemDb, context: { orgId: w.orgId } },
    );
    const post = await mkPost(w);
    await expectErr(
      await w.author.api.post(`content/posts/${post.id}/submit`, {}),
      422,
      'CONTENT_APPROVAL_NO_BRAND_APPROVER',
    );
    expect((await getPost(w, post.id)).status).toBe('draft');
    expect(
      (await w.owner.api.get<{ items: unknown[] }>(`content/posts/${post.id}/approvals`)).body
        .items,
    ).toHaveLength(0);
  });

  it('an archived default route refuses the submission with a clear error', async () => {
    const w = await buildWorld();
    const list = await w.owner.api.get<{ items: { id: string; key: string }[] }>(
      'approvals/templates?limit=100',
    );
    const id = list.body.items.find((t) => t.key === 'content-default')!.id;
    expect((await w.owner.api.post(`approvals/templates/${id}/archive`, {})).status).toBeLessThan(
      300,
    );
    const post = await mkPost(w);
    await expectErr(
      await w.author.api.post(`content/posts/${post.id}/submit`, {}),
      422,
      'CONTENT_APPROVAL_TEMPLATE_INVALID',
    );
    expect((await getPost(w, post.id)).status).toBe('draft');
  });

  it('resubmitting an unchanged rejected revision is refused; a withdrawn one may go again', async () => {
    const w = await buildWorld();
    const rejected = await submit(w, await mkPost(w));
    await rejectRequest(w, rejected.request.requestId, rejected.post.revision);
    await expectErr(
      await w.author.api.post(`content/posts/${rejected.post.id}/submit`, {}),
      409,
      'CONTENT_APPROVAL_NO_CHANGES',
    );
    expect((await getPost(w, rejected.post.id)).status).toBe('in_production');

    const withdrawn = await submit(w, await mkPost(w));
    const back = await w.author.api.post(`content/posts/${withdrawn.post.id}/transitions`, {
      to: 'in_production',
    });
    expect(back.status, back.text).toBe(200);
    const again = await submit(w, await getPost(w, withdrawn.post.id));
    expect(again.request.status).toBe('pending');
    expect(again.request.requestId).not.toBe(withdrawn.request.requestId);
    expect(again.requests.map((r) => r.status)).toEqual(['pending', 'cancelled']);
  });
});
