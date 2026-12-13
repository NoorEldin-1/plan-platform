import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { withSystem, withTenant, type Prisma } from '@plan/database';
import { expectForbidden, expectNotFound, expectUnauthorized } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import type { PostDetailDto } from '../content/posts.service.js';
import { PostsService } from '../content/posts.service.js';
import type { Actor } from '../organizations/actor.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import {
  RESOLVE_LEASE_MS,
  type JobDetailDto,
  type JobDto,
  type ScheduleDto,
} from './publishing.service.js';
import { SocialPublishService } from '../social-accounts/social-publish.service.js';

// Task 3.6: the scheduling API against the real module stack and PostgreSQL (RLS, grants, partial unique indexes,
// the settle function). The worker side (claim, send, retry, reconcile, recovery) is exercised end to end with the
// mock provider in tests/acceptance/content-publishing.acceptance.test.ts.

let h: OrgAccessHarness;
let posts: PostsService;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  posts = h.app.get(PostsService, { strict: false });
});
afterAll(async () => {
  await h?.close();
});

const k = makeKit(() => h);
const { as, expectErr, audit, outbox } = k;
const A = (): string => h.fx.orgA.id;
const mm = () => as('marketing_manager');
const pub = () => as('publisher');
let seq = 0;
const uniq = (): string => `${Date.now()}-${++seq}`;

/** The current UTC minute as a local wall time (due immediately once scheduled). */
const nowLocal = (offsetMin = 0): string =>
  new Date(Date.now() + offsetMin * 60_000).toISOString().slice(0, 16);
const futureLocal = (days = 30): string => nowLocal(days * 24 * 60);

async function mkBrand(timezone = 'UTC', org = h.fx.orgA): Promise<string> {
  const api = as('marketing_manager', org);
  const res = await api.post<{ id: string }>('brands', { name: `Pub brand ${uniq()}`, timezone });
  expect(res.status, res.text).toBe(201);
  // the publisher works on this brand
  const m = await api.post(`brands/${res.body.id}/members`, {
    membershipId: org.memberships.publisher.id,
  });
  expect(m.status, m.text).toBe(201);
  return res.body.id;
}

async function mkAccount(brandId: string, org = h.fx.orgA, over: Record<string, unknown> = {}) {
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

const actorOf = (role: 'owner', org = h.fx.orgA): Actor => ({
  userId: org.users[role].id,
  organizationId: org.id,
  membershipId: org.memberships[role].id,
  principal: undefined as never,
});

/**
 * Approves the post's frozen version through the real content approval flow of 3.3: the owner authors and submits
 * (which freezes the version and opens the request), the team lead decides the QA step and the marketing manager the
 * marketing step (an author never decides their own content).
 */
async function approveThroughFlow(postId: string, org = h.fx.orgA): Promise<PostDetailDto> {
  const author = as('owner', org);
  const sub = await author.post<PostDetailDto>(`content/posts/${postId}/submit`, {});
  expect(sub.status, sub.text).toBe(200);
  const list = await author.get<{ items: { requestId: string }[] }>(
    `content/posts/${postId}/approvals`,
  );
  expect(list.status, list.text).toBe(200);
  const requestId = list.body.items[0]!.requestId;
  for (const role of ['team_lead', 'marketing_manager'] as const) {
    const d = await as(role, org).post(`approvals/requests/${requestId}/decisions`, {
      decision: 'approve',
      resourceRevision: sub.body.revision,
    });
    expect(d.status, d.text).toBe(200);
  }
  const post = (await author.get<PostDetailDto>(`content/posts/${postId}`)).body;
  expect(post.status).toBe('approved');
  expect(post.approvedVersionId).toBe(sub.body.currentVersionId);
  return post;
}

/** A post with `n` target accounts, approved through the content approval flow. */
async function approvedPost(n = 2, tz = 'UTC', org = h.fx.orgA) {
  const brandId = await mkBrand(tz, org);
  const accounts: string[] = [];
  for (let i = 0; i < n; i++) accounts.push(await mkAccount(brandId, org));
  const created = await as('owner', org).post<PostDetailDto>('content/posts', {
    brandId,
    title: `Post ${uniq()}`,
    caption: 'Hello world',
    variants: accounts.map((socialAccountId) => ({ socialAccountId })),
  });
  expect(created.status, created.text).toBe(201);
  const post = await approveThroughFlow(created.body.id, org);
  return { brandId, accounts, post };
}

const scheduleBody = (post: PostDetailDto, over: Record<string, unknown> = {}) => ({
  versionId: post.approvedVersionId,
  expectedRevision: post.revision,
  localTime: futureLocal(),
  ...over,
});

async function schedule(post: PostDetailDto, over: Record<string, unknown> = {}, api = pub()) {
  const res = await api.post<ScheduleDto>(
    `publishing/posts/${post.id}/schedules`,
    scheduleBody(post, over),
  );
  expect(res.status, res.text).toBe(201);
  return res.body;
}

const postStatus = async (id: string): Promise<string> =>
  (await mm().get<PostDetailDto>(`content/posts/${id}`)).body.status;

/** Fixture-only: a job state the worker would produce (the worker itself runs in the acceptance suite). */
async function forceJob(jobId: string, data: Prisma.PublishingJobUpdateInput): Promise<void> {
  await withSystem(
    (tx) =>
      tx.publishingJob.update({
        where: { organizationId_id: { organizationId: A(), id: jobId } },
        data,
      }),
    { db: h.systemDb, context: { orgId: A() } },
  );
}

/** Fixture-only: the send ledger row a worker leaves for a job's current key. */
async function forceAttempt(
  job: { id: string; socialAccountId: string },
  data: Partial<Prisma.SocialPublishAttemptUncheckedCreateInput>,
): Promise<void> {
  await withSystem(
    async (tx) => {
      const { idempotencyKey } = await tx.publishingJob.findFirstOrThrow({ where: { id: job.id } });
      await tx.socialPublishAttempt.create({
        data: {
          organizationId: A(),
          socialAccountId: job.socialAccountId,
          idempotencyKey,
          payloadHash: 'f'.repeat(64),
          ...data,
        },
      });
    },
    { db: h.systemDb, context: { orgId: A() } },
  );
}

const running = (): Prisma.PublishingJobUpdateInput => ({
  status: 'running',
  claimToken: randomUUID(),
  claimedAt: new Date(),
  runAt: null,
});
/**
 * What a definitive failure (or a failed recheck) leaves: the job failed AND the post settled the way the worker
 * settles it (plan_publishing_settle_post), so the post states match what the real path produces.
 */
async function failJob(job: { id: string; postId: string }, code: string): Promise<void> {
  await forceJob(job.id, failedWith(code));
  await withSystem(
    async (tx) => {
      await tx.$executeRaw`SELECT plan_publishing_settle_post(${A()}::uuid, ${job.postId}::uuid, NULL)`;
    },
    { db: h.systemDb, context: { orgId: A() } },
  );
}

const failedWith = (code: string): Prisma.PublishingJobUpdateInput => ({
  status: 'failed',
  runAt: null,
  lastErrorCode: code,
  finishedAt: new Date(),
  attemptCount: 1,
});

describe('401 / 400 / 403 / 404', () => {
  it.each([
    ['POST', `publishing/posts/${uuid0}/schedules`],
    ['GET', 'publishing/schedules'],
    ['GET', `publishing/schedules/${uuid0}`],
    ['POST', `publishing/schedules/${uuid0}/cancel`],
    ['POST', `publishing/schedules/${uuid0}/reschedule`],
    ['GET', 'publishing/jobs'],
    ['GET', 'publishing/analytics'],
    ['GET', `publishing/jobs/${uuid0}`],
    ['POST', `publishing/jobs/${uuid0}/cancel`],
    ['POST', `publishing/jobs/${uuid0}/retry`],
    ['POST', `publishing/jobs/${uuid0}/lookup`],
    ['POST', `publishing/jobs/${uuid0}/resolve`],
  ])('%s /%s without a token is 401', async (method, path) => {
    expectUnauthorized(
      await h.api.anonymous(A()).request(method, path, { body: method === 'GET' ? undefined : {} }),
    );
  });

  it('malformed ids are 400, unknown ids 404', async () => {
    const p = pub();
    await expectErr(await p.get('publishing/jobs/nope'), 400, 'INVALID_ID');
    await expectErr(await p.get('publishing/schedules/nope'), 400, 'INVALID_ID');
    await expectErr(await p.get(`publishing/jobs/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(await p.get(`publishing/schedules/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(
      await p.post(`publishing/posts/${uuid0}/schedules`, {
        versionId: uuid0,
        expectedRevision: 1,
        localTime: futureLocal(),
      }),
      404,
      'NOT_FOUND',
    );
    for (const action of ['cancel', 'retry', 'lookup']) {
      await expectErr(
        await p.post(`publishing/jobs/${uuid0}/${action}`, { expectedVersion: 1 }),
        404,
        'NOT_FOUND',
      );
    }
    await expectErr(
      await p.post(`publishing/jobs/${uuid0}/resolve`, {
        expectedVersion: 1,
        outcome: 'not_published',
      }),
      404,
      'NOT_FOUND',
    );
  });

  it('validates bodies strictly', async () => {
    const { post } = await approvedPost(1);
    const p = pub();
    const url = `publishing/posts/${post.id}/schedules`;
    for (const bad of [
      {},
      scheduleBody(post, { localTime: '2027-01-01 10:00' }),
      scheduleBody(post, { localTime: '2027-01-01T10:00:00Z' }),
      scheduleBody(post, { timeZone: '+02:00' }),
      scheduleBody(post, { timeZone: 'EST' }),
      scheduleBody(post, { disambiguation: 'first' }),
      scheduleBody(post, { accountIds: [] }),
      scheduleBody(post, { extra: true }),
    ]) {
      await expectErr(await p.post(url, bad), 422, 'VALIDATION_FAILED');
    }
    await expectErr(
      await p.post(`publishing/jobs/${uuid0}/resolve`, {
        expectedVersion: 1,
        outcome: 'published',
      }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(await p.get('publishing/jobs?limit=0'), 422, 'VALIDATION_FAILED');
    await expectErr(await p.get('publishing/jobs?status=bogus'), 422, 'VALIDATION_FAILED');
  });

  it('only schedulers schedule and cancel; only publishers retry, look up and resolve', async () => {
    const { post } = await approvedPost(1);
    // marketing manager: content and brands, but no social.schedule / social.publish
    expectForbidden(await mm().post(`publishing/posts/${post.id}/schedules`, scheduleBody(post)));
    const s = await schedule(post);
    const job = s.jobs[0] as JobDto;
    expect(job.actions).toEqual({
      canCancel: true,
      canRetry: false,
      canResolve: false,
      canLookup: false,
    });
    expectForbidden(await mm().post(`publishing/schedules/${s.id}/cancel`, { expectedVersion: 1 }));
    expectForbidden(await mm().post(`publishing/jobs/${job.id}/retry`, { expectedVersion: 1 }));
    expectForbidden(
      await mm().post(`publishing/jobs/${job.id}/resolve`, {
        expectedVersion: 1,
        outcome: 'not_published',
      }),
    );
    // an employee cannot even read the queue
    expectForbidden(await as('employee').get('publishing/jobs'));
    // the marketing manager reads it (social.read; sees every brand)
    const list = await mm().get<{ items: JobDto[] }>(`publishing/jobs?postId=${post.id}`);
    expect(list.status).toBe(200);
    expect(list.body.items[0]?.actions.canCancel).toBe(false);
  });

  it('a brand the member cannot see is a 404 (no existence oracle)', async () => {
    const { post } = await approvedPost(1);
    const s = await schedule(post);
    // the creator role reads content but is not a member of this brand
    const c = as('creator_designer');
    await expectErr(await c.get(`publishing/jobs/${s.jobs[0]?.id}`), 404, 'NOT_FOUND');
    await expectErr(await c.get(`publishing/schedules/${s.id}`), 404, 'NOT_FOUND');
    const list = await c.get<{ items: JobDto[] }>(`publishing/jobs?postId=${post.id}`);
    expect(list.body.items).toEqual([]);
  });
});

describe('scheduling the approved version', () => {
  it('creates one schedule and one job per target, binds them to the revision and version, and moves the post to scheduled', async () => {
    const { post, accounts, brandId } = await approvedPost(2, 'Africa/Cairo');
    const s = await schedule(post, { localTime: '2027-07-01T09:30' });
    expect(s).toMatchObject({
      postId: post.id,
      brandId,
      revision: post.revision,
      versionId: post.approvedVersionId,
      status: 'active',
      timeZone: 'Africa/Cairo', // the brand zone by default
      localTime: '2027-07-01T09:30',
      testMode: true,
      actions: { canReschedule: true, canCancel: true },
    });
    // a viewer who may not schedule sees the same schedule with no actions
    const viewer = await as('marketing_manager').get<ScheduleDto>(`publishing/schedules/${s.id}`);
    expect(viewer.body.actions).toEqual({ canReschedule: false, canCancel: false });
    // Cairo observes summer time in July 2027 (+03:00)
    expect(s.utcOffset).toBe('+03:00');
    expect(s.scheduledAt).toBe('2027-07-01T06:30:00.000Z');
    expect(s.jobs.map((j) => j.socialAccountId).sort()).toEqual([...accounts].sort());
    for (const j of s.jobs) {
      expect(j).toMatchObject({
        status: 'scheduled',
        runAt: '2027-07-01T06:30:00.000Z',
        revision: post.revision,
        versionId: post.approvedVersionId,
        testMode: true,
        attemptCount: 0,
      });
    }
    expect(await postStatus(post.id)).toBe('scheduled');
    expect(await audit(A(), 'publishing.schedule.create')).toEqual(
      expect.arrayContaining([expect.objectContaining({ resourceId: s.id })]),
    );
    const detail = await pub().get<JobDetailDto>(`publishing/jobs/${s.jobs[0]?.id}`);
    expect(detail.body.events.map((e) => e.kind)).toEqual(['scheduled']);
    expect(detail.body.attempt).toBeNull();
  });

  it('a subset of targets, then the rest later; the same target twice is a duplicate (409)', async () => {
    const { post, accounts } = await approvedPost(2);
    const first = await schedule(post, { accountIds: [accounts[0]] });
    expect(first.jobs).toHaveLength(1);
    // the post is now scheduled: more targets can still be added
    const second = await schedule(post, { accountIds: [accounts[1]] });
    expect(second.jobs).toHaveLength(1);
    await expectErr(
      await pub().post(
        `publishing/posts/${post.id}/schedules`,
        scheduleBody(post, { accountIds: [accounts[0]] }),
      ),
      409,
      'PUBLISHING_DUPLICATE_TARGET',
    );
    // concurrent duplicates: exactly one wins
    const { post: p2 } = await approvedPost(1);
    const results = await Promise.all(
      [0, 1, 2].map(() => pub().post(`publishing/posts/${p2.id}/schedules`, scheduleBody(p2))),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    const jobs = await pub().get<{ items: JobDto[]; total: number }>(
      `publishing/jobs?postId=${p2.id}`,
    );
    expect(jobs.body.total).toBe(1);
  });

  it('the publisher must confirm the exact approved version and revision', async () => {
    const { post } = await approvedPost(1);
    await expectErr(
      await pub().post(
        `publishing/posts/${post.id}/schedules`,
        scheduleBody(post, { versionId: uuid0 }),
      ),
      409,
      'CONTENT_VERSION_STALE',
    );
    await expectErr(
      await pub().post(
        `publishing/posts/${post.id}/schedules`,
        scheduleBody(post, { expectedRevision: post.revision + 1 }),
      ),
      409,
      'CONTENT_VERSION_STALE',
    );
  });

  it('only a version approved through the content approval flow is accepted (a status forced past it is refused)', async () => {
    const brandId = await mkBrand();
    const acct = await mkAccount(brandId);
    const created = await as('owner').post<PostDetailDto>('content/posts', {
      brandId,
      title: `Forced ${uniq()}`,
      caption: 'x',
      variants: [{ socialAccountId: acct }],
    });
    const sub = await as('owner').post<PostDetailDto>(
      `content/posts/${created.body.id}/submit`,
      {},
    );
    expect(sub.status, sub.text).toBe(200);
    // INTENTIONAL FAKE: the post is forced to approved through the engine entry point, bypassing the approvers
    const actor = actorOf('owner');
    await withTenant(
      A(),
      actor.userId,
      (tx) =>
        posts.engineTransition(tx, actor, created.body.id, 'approved', 'approval', {
          versionId: sub.body.currentVersionId as string,
        }),
      { db: h.db },
    );
    const post = (await mm().get<PostDetailDto>(`content/posts/${created.body.id}`)).body;
    expect(post.status).toBe('approved');
    await expectErr(
      await pub().post(`publishing/posts/${post.id}/schedules`, scheduleBody(post)),
      409,
      'PUBLISHING_VERSION_NOT_APPROVED',
    );
  });

  it('a post that is not approved cannot be scheduled', async () => {
    const brandId = await mkBrand();
    const acct = await mkAccount(brandId);
    const draft = await mm().post<PostDetailDto>('content/posts', {
      brandId,
      title: 'Draft',
      caption: 'x',
      variants: [{ socialAccountId: acct }],
    });
    await expectErr(
      await pub().post(`publishing/posts/${draft.body.id}/schedules`, {
        versionId: uuid0,
        expectedRevision: 1,
        localTime: futureLocal(),
      }),
      409,
      'PUBLISHING_POST_NOT_SCHEDULABLE',
    );
  });

  it('every target must be a channel of the version, connected, on the brand and verified', async () => {
    const { post, accounts, brandId } = await approvedPost(2);
    const stranger = await mkAccount(brandId);
    const e1 = await expectErr(
      await pub().post(
        `publishing/posts/${post.id}/schedules`,
        scheduleBody(post, { accountIds: [stranger] }),
      ),
      422,
      'PUBLISHING_TARGET_NOT_IN_VERSION',
    );
    expect(e1.details).toMatchObject({ accountIds: [stranger] });
    // account problems are reported per account
    await withTenant(
      A(),
      h.fx.orgA.users.owner.id,
      async (tx) => {
        await tx.socialAccount.update({
          where: { id: accounts[0] },
          data: { status: 'reauthorization_required' },
        });
        await tx.socialAccount.update({ where: { id: accounts[1] }, data: { brandId: null } });
      },
      { db: h.db },
    );
    const e2 = await expectErr(
      await pub().post(`publishing/posts/${post.id}/schedules`, scheduleBody(post)),
      422,
      'PUBLISHING_TARGET_NOT_READY',
    );
    expect((e2.details as { problems: unknown[] }).problems).toEqual(
      expect.arrayContaining([
        { accountId: accounts[0], reason: 'reauthorization_required' },
        { accountId: accounts[1], reason: 'brand_mismatch' },
      ]),
    );
    expect(await postStatus(post.id)).toBe('approved');
  });
});

describe('daylight saving: explicit rules over HTTP', () => {
  it('a nonexistent local time is rejected and the next valid one is named', async () => {
    const { post } = await approvedPost(1, 'America/New_York');
    const e = await expectErr(
      await pub().post(
        `publishing/posts/${post.id}/schedules`,
        scheduleBody(post, { localTime: '2027-03-14T02:30' }),
      ),
      422,
      'SCHEDULE_TIME_NONEXISTENT',
    );
    expect(e.details).toMatchObject({
      timeZone: 'America/New_York',
      nextValidLocalTime: '2027-03-14T03:00',
    });
    // a disambiguation does not rescue it
    await expectErr(
      await pub().post(
        `publishing/posts/${post.id}/schedules`,
        scheduleBody(post, { localTime: '2027-03-14T02:30', disambiguation: 'later' }),
      ),
      422,
      'SCHEDULE_TIME_NONEXISTENT',
    );
    expect(await postStatus(post.id)).toBe('approved');
  });

  it('an ambiguous local time asks for the intended offset, then stores the chosen instant', async () => {
    const { post } = await approvedPost(1, 'America/New_York');
    const e = await expectErr(
      await pub().post(
        `publishing/posts/${post.id}/schedules`,
        scheduleBody(post, { localTime: '2027-11-07T01:30' }),
      ),
      422,
      'SCHEDULE_TIME_AMBIGUOUS',
    );
    expect(e.details).toMatchObject({
      field: 'disambiguation',
      options: [
        { disambiguation: 'earlier', utc: '2027-11-07T05:30:00.000Z', utcOffset: '-04:00' },
        { disambiguation: 'later', utc: '2027-11-07T06:30:00.000Z', utcOffset: '-05:00' },
      ],
    });
    const s = await schedule(post, { localTime: '2027-11-07T01:30', disambiguation: 'later' });
    expect(s).toMatchObject({
      scheduledAt: '2027-11-07T06:30:00.000Z',
      utcOffset: '-05:00',
      localTime: '2027-11-07T01:30',
      timeZone: 'America/New_York',
    });
  });

  it('an explicit zone overrides the brand zone; a time in the past is refused', async () => {
    const { post } = await approvedPost(1, 'UTC');
    await expectErr(
      await pub().post(
        `publishing/posts/${post.id}/schedules`,
        scheduleBody(post, { localTime: '2020-01-01T10:00' }),
      ),
      422,
      'SCHEDULE_TIME_IN_PAST',
    );
    const s = await schedule(post, { localTime: '2027-01-15T10:00', timeZone: 'asia/tokyo' });
    expect(s).toMatchObject({ timeZone: 'Asia/Tokyo', scheduledAt: '2027-01-15T01:00:00.000Z' });
  });
});

describe('cancel and reschedule (locked, pending work only)', () => {
  it('reschedule moves the schedule and its pending jobs; a stale version is 409', async () => {
    const { post } = await approvedPost(2);
    const s = await schedule(post);
    await expectErr(
      await pub().post(`publishing/schedules/${s.id}/reschedule`, {
        expectedVersion: s.version + 1,
        localTime: '2027-09-01T08:00',
      }),
      409,
      'STALE_VERSION',
    );
    const r = await pub().post<ScheduleDto>(`publishing/schedules/${s.id}/reschedule`, {
      expectedVersion: s.version,
      localTime: '2027-09-01T08:00',
      timeZone: 'Europe/London',
    });
    expect(r.status, r.text).toBe(200);
    expect(r.body).toMatchObject({
      scheduledAt: '2027-09-01T07:00:00.000Z',
      timeZone: 'Europe/London',
      utcOffset: '+01:00',
    });
    expect(r.body.jobs.every((j) => j.runAt === '2027-09-01T07:00:00.000Z')).toBe(true);
    const ev = await pub().get<JobDetailDto>(`publishing/jobs/${s.jobs[0]?.id}`);
    expect(ev.body.events.map((e) => e.kind)).toEqual(['scheduled', 'rescheduled']);
    // DST rules apply to rescheduling too
    await expectErr(
      await pub().post(`publishing/schedules/${s.id}/reschedule`, {
        expectedVersion: r.body.version,
        localTime: '2027-03-28T01:30',
        timeZone: 'Europe/London',
      }),
      422,
      'SCHEDULE_TIME_NONEXISTENT',
    );
  });

  it('a job that already started sending is not rescheduled or cancelled under it; the true state is reported', async () => {
    const { post } = await approvedPost(2);
    const s = await schedule(post);
    const [a, b] = s.jobs as [JobDto, JobDto];
    await forceJob(a.id, running());
    const r = await pub().post<ScheduleDto>(`publishing/schedules/${s.id}/reschedule`, {
      expectedVersion: s.version,
      localTime: '2027-10-01T08:00',
    });
    expect(r.status, r.text).toBe(200);
    expect(r.body.jobs.find((j) => j.id === a.id)?.status).toBe('running');
    expect(r.body.jobs.find((j) => j.id === b.id)?.runAt).toBe('2027-10-01T08:00:00.000Z');
    await expectErr(
      await pub().post(`publishing/jobs/${a.id}/cancel`, {
        expectedVersion: (await pub().get<JobDto>(`publishing/jobs/${a.id}`)).body.version,
      }),
      409,
      'PUBLISHING_JOB_STATE',
    );
    const c = await pub().post<ScheduleDto & { notCancelled: { jobId: string; status: string }[] }>(
      `publishing/schedules/${s.id}/cancel`,
      { expectedVersion: r.body.version, reason: 'campaign moved' },
    );
    expect(c.status, c.text).toBe(200);
    expect(c.body.status).toBe('cancelled');
    expect(c.body.notCancelled).toEqual([{ jobId: a.id, status: 'running' }]);
    expect(c.body.jobs.find((j) => j.id === b.id)).toMatchObject({
      status: 'cancelled',
      lastErrorCode: 'cancelled_by_publisher',
      lastErrorMessage: 'campaign moved',
    });
    // a cancelled schedule cannot be cancelled or rescheduled again
    await expectErr(
      await pub().post(`publishing/schedules/${s.id}/cancel`, { expectedVersion: c.body.version }),
      409,
      'PUBLISHING_SCHEDULE_NOT_ACTIVE',
    );
  });

  it('cancelling every target unschedules the post (back to approved); a single job can be cancelled', async () => {
    const { post } = await approvedPost(2);
    const s = await schedule(post);
    const [a] = s.jobs as [JobDto, JobDto];
    const one = await pub().post<JobDto>(`publishing/jobs/${a.id}/cancel`, {
      expectedVersion: a.version,
    });
    expect(one.status, one.text).toBe(200);
    expect(one.body.status).toBe('cancelled');
    expect(await postStatus(post.id)).toBe('scheduled');
    const all = await pub().post(`publishing/schedules/${s.id}/cancel`, {
      expectedVersion: s.version,
    });
    expect(all.status, all.text).toBe(200);
    expect(await postStatus(post.id)).toBe('approved');
    // ... and it can be scheduled again (a cancelled job never blocks a new one)
    await schedule(post);
    expect(await postStatus(post.id)).toBe('scheduled');
    expect(await outbox(A(), 'publishing.schedule.cancelled')).toEqual(
      expect.arrayContaining([expect.objectContaining({ resourceId: s.id })]),
    );
  });

  it('cancel and reschedule of the same schedule at once: both are serialized, the state is consistent', async () => {
    const { post } = await approvedPost(2);
    const s = await schedule(post);
    const [cancel, resched] = await Promise.all([
      pub().post(`publishing/schedules/${s.id}/cancel`, { expectedVersion: s.version }),
      pub().post(`publishing/schedules/${s.id}/reschedule`, {
        expectedVersion: s.version,
        localTime: '2027-12-01T08:00',
      }),
    ]);
    const statuses = [cancel.status, resched.status].sort();
    expect(statuses).toEqual([200, 409]);
    const after = await pub().get<ScheduleDto>(`publishing/schedules/${s.id}`);
    if (cancel.status === 200) {
      expect(after.body.status).toBe('cancelled');
      expect(after.body.jobs.every((j) => j.status === 'cancelled')).toBe(true);
    } else {
      expect(after.body.status).toBe('active');
      expect(after.body.jobs.every((j) => j.runAt === '2027-12-01T08:00:00.000Z')).toBe(true);
    }
  });
});

describe('material edits invalidate pending schedules', () => {
  it('editing the caption cancels the pending jobs, invalidates the schedule and requires fresh approval', async () => {
    const { post } = await approvedPost(2);
    const s = await schedule(post);
    const edit = await mm().patch<PostDetailDto>(`content/posts/${post.id}`, {
      expectedVersion: (await mm().get<PostDetailDto>(`content/posts/${post.id}`)).body.version,
      caption: 'Changed copy',
    });
    expect(edit.status, edit.text).toBe(200);
    expect(edit.body).toMatchObject({ status: 'in_production', revision: post.revision + 1 });
    const after = await pub().get<ScheduleDto>(`publishing/schedules/${s.id}`);
    expect(after.body.status).toBe('invalidated');
    for (const j of after.body.jobs) {
      expect(j).toMatchObject({ status: 'cancelled', lastErrorCode: 'material_edit' });
    }
    // the settle function counts only the current revision: an edit must leave no open job of the older one
    const open = await withSystem(
      (tx) =>
        tx.publishingJob.count({
          where: {
            postId: post.id,
            status: { notIn: ['published', 'failed', 'cancelled'] },
          },
        }),
      { db: h.systemDb, context: { orgId: A() } },
    );
    expect(open).toBe(0);
  });

  it('cancelling the post cancels its pending jobs', async () => {
    const { post } = await approvedPost(1);
    const s = await schedule(post);
    const t = await mm().post(`content/posts/${post.id}/transitions`, { to: 'cancelled' });
    expect(t.status, t.text).toBe(200);
    const after = await pub().get<ScheduleDto>(`publishing/schedules/${s.id}`);
    expect(after.body.jobs[0]).toMatchObject({
      status: 'cancelled',
      lastErrorCode: 'post_cancelled',
    });
  });
});

describe('a new revision after a partial publish (duplicate prevention across revisions)', () => {
  it('leaves out the account that already published, refuses it when named, and accepts it only with republish', async () => {
    const {
      post,
      accounts: [live, missed],
    } = await approvedPost(2);
    const first = await schedule(post);
    const jobOn = (id: string) => first.jobs.find((j) => j.socialAccountId === id) as JobDto;
    // account `live` published, account `missed` failed: the post settles as failed
    await forceJob(jobOn(live!).id, {
      status: 'published',
      publishedAt: new Date(),
      providerPostId: `live-${uniq()}`,
      runAt: null,
      finishedAt: new Date(),
      attemptCount: 1,
    });
    await failJob(jobOn(missed!), 'invalid_content');
    expect(await postStatus(post.id)).toBe('failed');

    // the author fixes the caption (a new revision) and it is approved again
    const edit = await mm().patch<PostDetailDto>(`content/posts/${post.id}`, {
      expectedVersion: (await mm().get<PostDetailDto>(`content/posts/${post.id}`)).body.version,
      caption: 'Fixed copy',
    });
    expect(edit.status, edit.text).toBe(200);
    expect(edit.body.revision).toBe(post.revision + 1);
    const again = await approveThroughFlow(post.id);

    // naming the live account without the confirmation is refused, and nothing is created
    const refused = await pub().post(
      `publishing/posts/${post.id}/schedules`,
      scheduleBody(again, { accountIds: [live, missed] }),
    );
    await expectErr(refused, 409, 'PUBLISHING_ALREADY_PUBLISHED');
    expect(
      (refused.body as { error: { details?: { accountIds?: string[] } } }).error.details,
    ).toMatchObject({ accountIds: [live] });
    expect(await postStatus(post.id)).toBe('approved');

    // the default targets leave the live account out
    const second = await schedule(again);
    expect(second.jobs.map((j) => j.socialAccountId)).toEqual([missed]);
    expect(second.revision).toBe(again.revision);

    // an explicit, confirmed repost is accepted (one job, on the live account)
    const third = await schedule(again, { accountIds: [live], republish: true });
    expect(third.jobs.map((j) => j.socialAccountId)).toEqual([live]);
    // a confirmed repost to an account with an open job of this revision is still a duplicate
    await expectErr(
      await pub().post(
        `publishing/posts/${post.id}/schedules`,
        scheduleBody(again, { accountIds: [missed], republish: true }),
      ),
      409,
      'PUBLISHING_DUPLICATE_TARGET',
    );
  });

  it('republish must be a boolean', async () => {
    const { post } = await approvedPost(1);
    const res = await pub().post(
      `publishing/posts/${post.id}/schedules`,
      scheduleBody(post, { republish: 'yes' }),
    );
    await expectErr(res, 422, 'VALIDATION_FAILED');
  });
});

describe('recovery actions', () => {
  it('retry re-arms a failed job (no send claimed yet: the SAME key) and reschedules a failed post', async () => {
    const { post } = await approvedPost(1);
    const s = await schedule(post);
    const job = s.jobs[0] as JobDto;
    // the only target failed its run-time recheck before any send was claimed
    await failJob(job, 'brand_assignment_changed');
    expect(await postStatus(post.id)).toBe('failed');
    const before = (await pub().get<JobDetailDto>(`publishing/jobs/${job.id}`)).body;
    expect(before.actions.canRetry).toBe(true);
    const r = await pub().post<JobDto>(`publishing/jobs/${job.id}/retry`, {
      expectedVersion: before.version,
    });
    expect(r.status, r.text).toBe(200);
    expect(r.body).toMatchObject({ status: 'scheduled', lastErrorCode: null });
    expect(await postStatus(post.id)).toBe('scheduled');
    const keys = await withSystem(
      (tx) => tx.publishingJob.findFirstOrThrow({ where: { id: job.id } }),
      { db: h.systemDb, context: { orgId: A() } },
    );
    // no ledger row is no proof: a stalled worker may still send under the old key, so it is kept
    expect(keys.idempotencyKey).toBe(`pj:${job.id}:0`);
    // only a failed job can be retried
    await expectErr(
      await pub().post(`publishing/jobs/${job.id}/retry`, { expectedVersion: r.body.version }),
      409,
      'PUBLISHING_JOB_STATE',
    );
  });

  it('retry refuses an account that still needs reauthorization', async () => {
    const { post, accounts } = await approvedPost(1);
    const s = await schedule(post);
    const job = s.jobs[0] as JobDto;
    await failJob(job, 'revoked');
    await withTenant(
      A(),
      h.fx.orgA.users.owner.id,
      (tx) =>
        tx.socialAccount.update({
          where: { id: accounts[0] },
          data: { status: 'reauthorization_required' },
        }),
      { db: h.db },
    );
    const v = (await pub().get<JobDto>(`publishing/jobs/${job.id}`)).body.version;
    await expectErr(
      await pub().post(`publishing/jobs/${job.id}/retry`, { expectedVersion: v }),
      409,
      'SOCIAL_ACCOUNT_NOT_CONNECTED',
    );
  });

  it('lookup and resolve only apply to uncertain sends', async () => {
    const { post } = await approvedPost(1);
    const s = await schedule(post);
    const job = s.jobs[0] as JobDto;
    await expectErr(
      await pub().post(`publishing/jobs/${job.id}/lookup`, { expectedVersion: job.version }),
      409,
      'PUBLISHING_JOB_STATE',
    );
    await expectErr(
      await pub().post(`publishing/jobs/${job.id}/resolve`, {
        expectedVersion: job.version,
        outcome: 'not_published',
      }),
      409,
      'PUBLISHING_JOB_STATE',
    );
  });
});

describe('retry decides against the send ledger (no double post)', () => {
  async function failedJob() {
    const { post } = await approvedPost(1);
    const s = await schedule(post);
    const job = s.jobs[0] as JobDto;
    await failJob(job, 'reauthorization_required');
    expect(await postStatus(post.id)).toBe('failed');
    return { post, job };
  }
  const keyOf = (id: string) =>
    withSystem((tx) => tx.publishingJob.findFirstOrThrow({ where: { id } }), {
      db: h.systemDb,
      context: { orgId: A() },
    });

  it.each([
    ['in_flight', {}],
    ['reconciliation_required', { lastErrorCode: 'uncertain_result' }],
    ['pending', { providerJobId: 'job_1' }],
    ['published', { providerPostId: 'p-1' }],
  ])(
    'a %s send under the current key: 409 PUBLISHING_RECONCILE_FIRST, the job is looked up, the key is kept',
    async (status, extra) => {
      const { job } = await failedJob();
      await forceAttempt(job, { status, ...extra });
      const before = await keyOf(job.id);
      const v = (await pub().get<JobDto>(`publishing/jobs/${job.id}`)).body.version;
      const e = await expectErr(
        await pub().post(`publishing/jobs/${job.id}/retry`, { expectedVersion: v }),
        409,
        'PUBLISHING_RECONCILE_FIRST',
      );
      expect(e.details).toMatchObject({ attemptStatus: status });
      const after = await keyOf(job.id);
      expect(after.idempotencyKey).toBe(before.idempotencyKey);
      expect(after).toMatchObject({
        status: 'reconciliation_required',
        lastErrorCode: 'reconcile_before_retry',
      });
      expect(after.runAt).not.toBeNull();
      // the failed post is back in the publishing flow while the key is looked up
      expect(await postStatus(job.postId)).toBe('scheduled');
    },
  );

  it('a retryable send (nothing went out): re-armed with the SAME key', async () => {
    const { job } = await failedJob();
    await forceAttempt(job, {
      status: 'retryable',
      lastErrorCode: 'transient_failure',
      retryAfter: new Date(),
    });
    const before = await keyOf(job.id);
    const v = (await pub().get<JobDto>(`publishing/jobs/${job.id}`)).body.version;
    const r = await pub().post<JobDto>(`publishing/jobs/${job.id}/retry`, { expectedVersion: v });
    expect(r.status, r.text).toBe(200);
    expect((await keyOf(job.id)).idempotencyKey).toBe(before.idempotencyKey);
  });

  it('a definitively failed send: a fresh key; the database refuses a key change on any other state', async () => {
    const { job } = await failedJob();
    await forceAttempt(job, { status: 'failed', lastErrorCode: 'invalid_content' });
    const v = (await pub().get<JobDto>(`publishing/jobs/${job.id}`)).body.version;
    const r = await pub().post<JobDto>(`publishing/jobs/${job.id}/retry`, { expectedVersion: v });
    expect(r.status, r.text).toBe(200);
    expect((await keyOf(job.id)).idempotencyKey).toBe(`pj:${job.id}:1`);
    // the job is scheduled now: its key is frozen
    await expect(
      withTenant(
        A(),
        h.fx.orgA.users.owner.id,
        (tx) =>
          tx.publishingJob.update({
            where: { organizationId_id: { organizationId: A(), id: job.id } },
            data: { idempotencyKey: `pj:${job.id}:9` },
          }),
        { db: h.db },
      ),
    ).rejects.toThrow(/idempotency key/);
  });
});

describe('manual resolution is fenced on the send ledger', () => {
  async function uncertainJob() {
    const { post } = await approvedPost(1);
    const s = await schedule(post);
    const job = s.jobs[0] as JobDto;
    await forceJob(job.id, {
      status: 'reconciliation_required',
      runAt: new Date(Date.now() + 3_600_000),
      lastErrorCode: 'uncertain_result',
    });
    await forceAttempt(job, {
      status: 'reconciliation_required',
      lastErrorCode: 'uncertain_result',
    });
    return { post, job };
  }

  it('resolves as published when the ledger is still uncertain', async () => {
    const { post, job } = await uncertainJob();
    const v = (await pub().get<JobDto>(`publishing/jobs/${job.id}`)).body.version;
    const r = await pub().post<JobDto>(`publishing/jobs/${job.id}/resolve`, {
      expectedVersion: v,
      outcome: 'published',
      providerPostId: 'seen-1',
    });
    expect(r.status, r.text).toBe(200);
    expect(r.body).toMatchObject({ status: 'published', providerPostId: 'seen-1' });
    expect(await postStatus(post.id)).toBe('published');
    const d = await pub().get<JobDetailDto>(`publishing/jobs/${job.id}`);
    expect(d.body.attempt).toMatchObject({ status: 'published', providerPostId: 'seen-1' });
  });

  it('409 when a lookup settled the ledger after the person read the job; the worker maps the ledger next', async () => {
    const { job } = await uncertainJob();
    const v = (await pub().get<JobDto>(`publishing/jobs/${job.id}`)).body.version;
    // a worker lookup found the real post meanwhile
    await withSystem(
      (tx) =>
        tx.socialPublishAttempt.updateMany({
          where: { socialAccountId: job.socialAccountId, idempotencyKey: `pj:${job.id}:0` },
          data: { status: 'published', providerPostId: 'real-1', lastErrorCode: null },
        }),
      { db: h.systemDb, context: { orgId: A() } },
    );
    await expectErr(
      await pub().post(`publishing/jobs/${job.id}/resolve`, {
        expectedVersion: v,
        outcome: 'not_published',
      }),
      409,
      'PUBLISHING_JOB_STATE',
    );
    const after = await pub().get<JobDetailDto>(`publishing/jobs/${job.id}`);
    // the person's outcome was not written; the job waits for the (immediate) lookup
    expect(after.body.status).toBe('reconciliation_required');
    expect(after.body.attempt).toMatchObject({ status: 'published', providerPostId: 'real-1' });
    expect(new Date(after.body.runAt as string).getTime()).toBeLessThanOrEqual(Date.now() + 5_000);
  });

  it('a resolution that dies between its steps never strands the job: the reservation is a lease', async () => {
    const { job } = await uncertainJob();
    const v = (await pub().get<JobDto>(`publishing/jobs/${job.id}`)).body.version;
    const svc = h.app.get(SocialPublishService, { strict: false });
    const original = svc.resolveManually.bind(svc);
    let seenRunAt: Date | null | undefined;
    // the process "dies" at step 2: observe what step 1 committed, then fail
    svc.resolveManually = async () => {
      seenRunAt = (
        await withSystem((tx) => tx.publishingJob.findFirstOrThrow({ where: { id: job.id } }), {
          db: h.systemDb,
          context: { orgId: A() },
        })
      ).runAt;
      throw new Error('process died');
    };
    try {
      const res = await pub().post(`publishing/jobs/${job.id}/resolve`, {
        expectedVersion: v,
        outcome: 'not_published',
      });
      expect(res.status).toBe(500);
    } finally {
      svc.resolveManually = original;
    }
    // step 1 left a bounded lease (never NULL): the worker's lookups resume on their own after it
    expect(seenRunAt).toBeInstanceOf(Date);
    const lease = (seenRunAt as Date).getTime() - Date.now();
    expect(lease).toBeGreaterThan(60_000);
    expect(lease).toBeLessThanOrEqual(RESOLVE_LEASE_MS + 5_000);
    // and when the failure is observed (not a hard crash), the lookup is re-armed at once
    const after = await pub().get<JobDetailDto>(`publishing/jobs/${job.id}`);
    expect(after.body.status).toBe('reconciliation_required');
    expect(new Date(after.body.runAt as string).getTime()).toBeLessThanOrEqual(Date.now() + 5_000);
    expect(after.body.attempt?.status).toBe('reconciliation_required');
  });

  it('a stale job version is refused before anything changes', async () => {
    const { job } = await uncertainJob();
    const v = (await pub().get<JobDto>(`publishing/jobs/${job.id}`)).body.version;
    await expectErr(
      await pub().post(`publishing/jobs/${job.id}/resolve`, {
        expectedVersion: v + 1,
        outcome: 'not_published',
      }),
      409,
      'STALE_VERSION',
    );
    const d = await pub().get<JobDetailDto>(`publishing/jobs/${job.id}`);
    expect(d.body.attempt?.status).toBe('reconciliation_required');
  });
});

describe('listing the soonest jobs', () => {
  it('order=run_at with runFrom returns the soonest scheduled jobs first, not the most recently changed', async () => {
    // created in this order, so the default (recently changed first) order would be P3, P2, P1
    const p1 = await schedule((await approvedPost(1)).post, { localTime: '2031-03-03T10:00' });
    const p2 = await schedule((await approvedPost(1)).post, { localTime: '2031-03-01T10:00' });
    const p3 = await schedule((await approvedPost(1)).post, { localTime: '2031-03-02T10:00' });
    const q = { status: 'scheduled', order: 'run_at', runFrom: '2031-01-01T00:00:00Z' };
    const soonest = await pub().get<{ items: JobDto[]; total: number }>('publishing/jobs', {
      query: { ...q, limit: '2' },
    });
    expect(soonest.status, soonest.text).toBe(200);
    expect(soonest.body.items.map((j) => j.id)).toEqual([p2.jobs[0]?.id, p3.jobs[0]?.id]);
    expect(soonest.body.total).toBeGreaterThanOrEqual(3);
    const later = await pub().get<{ items: JobDto[] }>('publishing/jobs', {
      query: { ...q, runFrom: '2031-03-02T00:00:00Z', limit: '1' },
    });
    expect(later.body.items.map((j) => j.id)).toEqual([p3.jobs[0]?.id]);
    const recent = await pub().get<{ items: JobDto[] }>('publishing/jobs', {
      query: { status: 'scheduled', limit: '1' },
    });
    expect(recent.body.items[0]?.id).not.toBe(p2.jobs[0]?.id);
    expect(p1.jobs).toHaveLength(1);
  });

  it('rejects an unknown order and a malformed runFrom (422)', async () => {
    for (const query of [{ order: 'newest' }, { runFrom: 'tomorrow' }]) {
      expect((await pub().get('publishing/jobs', { query })).status).toBe(422);
    }
  });
});

describe('tenant isolation', () => {
  it('org B cannot see or act on org A schedules and jobs; RLS hides the rows', async () => {
    const { post } = await approvedPost(1);
    const s = await schedule(post);
    const job = s.jobs[0] as JobDto;
    const b = as('publisher', h.fx.orgB);
    await expectErr(await b.get(`publishing/jobs/${job.id}`), 404, 'NOT_FOUND');
    await expectErr(await b.get(`publishing/schedules/${s.id}`), 404, 'NOT_FOUND');
    expectNotFound(
      await b.post(`publishing/jobs/${job.id}/cancel`, { expectedVersion: job.version }),
    );
    expectNotFound(
      await b.post(`publishing/schedules/${s.id}/cancel`, { expectedVersion: s.version }),
    );
    expectNotFound(await b.post(`publishing/posts/${post.id}/schedules`, scheduleBody(post)));
    expect(
      (await b.get<{ items: JobDto[] }>('publishing/jobs')).body.items.map((j) => j.id),
    ).not.toContain(job.id);
    const seen = await withTenant(
      h.fx.orgB.id,
      h.fx.orgB.users.owner.id,
      async (tx) => ({
        jobs: await tx.publishingJob.count({ where: { id: job.id } }),
        schedules: await tx.publishingSchedule.count({ where: { id: s.id } }),
        events: await tx.publishingJobEvent.count({ where: { jobId: job.id } }),
      }),
      { db: h.db },
    );
    expect(seen).toEqual({ jobs: 0, schedules: 0, events: 0 });
    // org A still sees its own job untouched
    expect((await pub().get<JobDto>(`publishing/jobs/${job.id}`)).body.status).toBe('scheduled');
  });

  it('a job can never be re-targeted (the job guard), and a published job is final', async () => {
    const { post } = await approvedPost(2);
    const s = await schedule(post);
    const [a, b] = s.jobs as [JobDto, JobDto];
    await expect(
      withTenant(
        A(),
        h.fx.orgA.users.owner.id,
        (tx) =>
          tx.$executeRaw`UPDATE publishing_jobs SET social_account_id = ${b.socialAccountId}::uuid WHERE id = ${a.id}::uuid`,
        { db: h.db },
      ),
    ).rejects.toThrow();
    await forceJob(a.id, {
      status: 'published',
      publishedAt: new Date(),
      providerPostId: 'p1',
      runAt: null,
    });
    await expect(
      withTenant(
        A(),
        h.fx.orgA.users.owner.id,
        (tx) =>
          tx.$executeRaw`UPDATE publishing_jobs SET status = 'failed' WHERE id = ${a.id}::uuid`,
        { db: h.db },
      ),
    ).rejects.toThrow(/final/);
  });
});

// ---- analytics (3.7b): grouped in SQL, paged by group, no silent cap ----------------------------------------------

interface AnalyticsBody {
  groupBy: string;
  total: number;
  items: {
    key: string;
    label: string | null;
    published: number;
    failed: number;
    metricsLinkPending: number;
    lastPublishedAt: string | null;
    metrics: Record<string, number>;
  }[];
}

describe('analytics grouping', () => {
  /** A post whose `n` jobs are published with provider ids and readings (fixtures: the worker does this in prod). */
  async function publishedPost(n: number, campaignId?: string) {
    const { brandId, accounts, post } = await approvedPost(n);
    const s = await schedule(post);
    if (campaignId) {
      await withSystem(
        (tx) =>
          tx.contentPost.update({
            where: { organizationId_id: { organizationId: A(), id: post.id } },
            data: { campaignId },
          }),
        { db: h.systemDb, context: { orgId: A() } },
      );
    }
    const readings: Prisma.SocialMetricCreateManyInput[] = [];
    for (const [i, j] of s.jobs.entries()) {
      await forceJob(j.id, {
        status: 'published',
        publishedAt: new Date(Date.UTC(2026, 11, 1, 10, i)),
        providerPostId: `pp-${j.id}`,
        runAt: null,
      });
      // an old and a newer reading: only the newer one counts
      for (const [day, likes] of [
        [1, 1],
        [2, 10],
      ] as const) {
        readings.push({
          organizationId: A(),
          socialAccountId: j.socialAccountId,
          provider: 'mock',
          providerPostId: `pp-${j.id}`,
          metric: 'likes',
          value: likes,
          snapshotAt: new Date(Date.UTC(2026, 11, day, 12)),
        });
      }
    }
    await withSystem((tx) => tx.socialMetric.createMany({ data: readings }), {
      db: h.systemDb,
      context: { orgId: A() },
    });
    return { brandId, accounts, post, jobs: s.jobs };
  }

  it('groups by platform, brand, campaign, content item and account over more rows than a page', async () => {
    const campaign = await withSystem(
      async (tx) => {
        const brandId = await mkBrand();
        return tx.campaign.create({
          data: {
            organizationId: A(),
            brandId,
            name: `Camp ${uniq()}`,
            startDate: new Date('2026-12-01'),
            endDate: new Date('2026-12-31'),
            ownerMembershipId: h.fx.orgA.memberships.owner.id,
            createdByMembershipId: h.fx.orgA.memberships.owner.id,
          },
        });
      },
      { db: h.systemDb, context: { orgId: A() } },
    );
    const a = await publishedPost(20, campaign.id);
    const failedPost = await approvedPost(1);
    const fs = await schedule(failedPost.post);
    await failJob(fs.jobs[0] as JobDto, 'invalid_content');

    const byAccount = async (offset: number) =>
      (
        await mm().get<AnalyticsBody>(
          `publishing/analytics?groupBy=account&brandId=${a.brandId}&limit=8&offset=${offset}`,
        )
      ).body;
    const pages = [await byAccount(0), await byAccount(8), await byAccount(16)];
    expect(pages.map((p) => p.items.length)).toEqual([8, 8, 4]);
    expect(pages.every((p) => p.total === 20)).toBe(true);
    const keys = pages.flatMap((p) => p.items.map((i) => i.key));
    expect(new Set(keys).size).toBe(20);
    expect(new Set(keys)).toEqual(new Set(a.accounts));
    // a page past the last group is empty but the total is still right
    const past = await byAccount(40);
    expect(past.items).toEqual([]);
    expect(past.total).toBe(20);
    for (const i of pages.flatMap((p) => p.items)) {
      expect(i).toMatchObject({
        published: 1,
        failed: 0,
        metricsLinkPending: 0,
        label: 'Mock account',
      });
      expect(i.metrics).toEqual({ likes: 10 });
    }

    const brand = (
      await mm().get<AnalyticsBody>(`publishing/analytics?groupBy=brand&brandId=${a.brandId}`)
    ).body;
    expect(brand.items).toHaveLength(1);
    expect(brand.items[0]).toMatchObject({
      key: a.brandId,
      published: 20,
      failed: 0,
      metrics: { likes: 200 },
    });
    expect(brand.items[0]?.label).toMatch(/^Pub brand /);

    const camp = (
      await mm().get<AnalyticsBody>(
        `publishing/analytics?groupBy=campaign&campaignId=${campaign.id}`,
      )
    ).body;
    expect(camp.items).toEqual([
      expect.objectContaining({
        key: campaign.id,
        label: campaign.name,
        published: 20,
        metrics: { likes: 200 },
      }),
    ]);

    const content = (
      await mm().get<AnalyticsBody>(`publishing/analytics?groupBy=content&brandId=${a.brandId}`)
    ).body;
    expect(content.items).toEqual([
      expect.objectContaining({
        key: a.post.id,
        label: a.post.title,
        published: 20,
        metrics: { likes: 200 },
      }),
    ]);

    const platform = (
      await mm().get<AnalyticsBody>('publishing/analytics?groupBy=platform&provider=mock')
    ).body;
    expect(platform.items).toHaveLength(1);
    expect(platform.items[0]).toMatchObject({ key: 'mock', label: 'mock' });
    expect(platform.items[0]!.published).toBeGreaterThanOrEqual(20);
    expect(platform.items[0]!.failed).toBeGreaterThanOrEqual(1);

    // failed jobs are counted but have no readings
    const failedGroup = (
      await mm().get<AnalyticsBody>(
        `publishing/analytics?groupBy=brand&brandId=${failedPost.brandId}`,
      )
    ).body;
    expect(failedGroup.items[0]).toMatchObject({ published: 0, failed: 1, metrics: {} });
  });

  it('a published job without a provider post id counts as metrics link pending and has no metrics', async () => {
    const { brandId, post } = await approvedPost(1);
    const s = await schedule(post);
    await forceJob((s.jobs[0] as JobDto).id, {
      status: 'published',
      publishedAt: new Date(),
      lastErrorCode: 'metrics_link_pending',
      runAt: null,
    });
    const r = (
      await mm().get<AnalyticsBody>(`publishing/analytics?groupBy=brand&brandId=${brandId}`)
    ).body;
    expect(r.items[0]).toMatchObject({ published: 1, metricsLinkPending: 1, metrics: {} });
  });

  it('hides brands the viewer cannot see, other organizations, and refuses bad queries', async () => {
    const { brandId, post } = await approvedPost(1);
    const s = await schedule(post);
    await forceJob((s.jobs[0] as JobDto).id, {
      status: 'published',
      publishedAt: new Date(),
      providerPostId: 'hid-1',
      runAt: null,
    });
    const c = as('creator_designer');
    const hidden = await c.get<AnalyticsBody>(
      `publishing/analytics?groupBy=brand&brandId=${brandId}`,
    );
    expect(hidden.status).toBe(200);
    expect(hidden.body.items).toEqual([]);
    const other = await as('publisher', h.fx.orgB).get<AnalyticsBody>(
      'publishing/analytics?groupBy=brand&limit=100',
    );
    expect(other.body.items.map((i) => i.key)).not.toContain(brandId);
    await expectErr(await pub().get('publishing/analytics?groupBy=nope'), 422, 'VALIDATION_FAILED');
    await expectErr(await pub().get('publishing/analytics?limit=0'), 422, 'VALIDATION_FAILED');
    await expectErr(await pub().get('publishing/analytics?limit=101'), 422, 'VALIDATION_FAILED');
    await expectErr(await pub().get('publishing/analytics?brandId=nope'), 422, 'VALIDATION_FAILED');
    await expectErr(await pub().get('publishing/analytics?bogus=1'), 422, 'VALIDATION_FAILED');
    expectForbidden(await as('employee').get('publishing/analytics'));
  });
});
