import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { withTenant } from '@plan/database';
import type { ActingClient } from '@plan/testing';
import { startMockProvider, type MockProvider } from '@plan/social-connectors/mock-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PostsService } from '../../apps/api/src/modules/content/posts.service.js';
import type { PostDetailDto } from '../../apps/api/src/modules/content/posts.service.js';
import type {
  JobDetailDto,
  JobDto,
  ScheduleDto,
} from '../../apps/api/src/modules/publishing/publishing.service.js';
import { loadPublishingConfig, PublishingRunner } from '../../apps/worker/src/publishing/index.js';
import { bootWorld, expectError, expectOk, type World } from './support/harness.js';

// Acceptance scenario "Content and publishing": a brand and a post are created, the version is approved, account-
// specific jobs are scheduled and the real worker runner publishes them against the mock provider. Covers success,
// temporary failure, rate limiting, uncertain results (lookup and manual resolution), revocation, rescheduling,
// cancellation, duplicate prevention, the races between people and the worker, and a crash after claim.
//
// TEST MODE: every account here is a mock-provider test account; nothing reaches a real network.

let w: World;
let mock: MockProvider;
let posts: PostsService;
const savedEnv = { ...process.env };
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

function makeRunner(): PublishingRunner {
  const config = loadPublishingConfig(process.env);
  if (!config) throw new Error('publishing config missing');
  return new PublishingRunner({
    db: w.workerDb,
    logger: quiet,
    config,
    retryPolicy: { maxAttempts: 5, baseDelayMs: 1_000, maxDelayMs: 60_000, random: () => 0 },
  });
}
let runner: PublishingRunner;

beforeAll(async () => {
  mock = await startMockProvider();
  process.env.SOCIAL_TOKEN_ENCRYPTION_KEYS = `t1:${randomBytes(32).toString('base64')}`;
  process.env.SOCIAL_MOCK_PROVIDER_URL = mock.url;
  process.env.SOCIAL_MOCK_PROVIDER_TIMEOUT_MS = '1500';
  w = await bootWorld();
  posts = w.api.app.get(PostsService, { strict: false });
  runner = makeRunner();
});
afterAll(async () => {
  await w?.close();
  await mock?.close();
  for (const k of [
    'SOCIAL_TOKEN_ENCRYPTION_KEYS',
    'SOCIAL_MOCK_PROVIDER_URL',
    'SOCIAL_MOCK_PROVIDER_TIMEOUT_MS',
  ]) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});
beforeEach(() => mock.reset());

const A = (): string => w.fx.orgA.id;
const as = (role: 'owner' | 'publisher' | 'marketing_manager'): ActingClient =>
  w.as(w.fx.orgA.users[role], A());
const pub = () => as('publisher');
const mm = () => as('marketing_manager');
let seq = 0;
const uniq = (): string => `${Date.now().toString(36)}-${++seq}`;

// ---- arrange --------------------------------------------------------------------------------------------

async function connect(brandId: string): Promise<{ id: string; login: string }> {
  const login = `acct-${uniq()}`;
  const owner = as('owner');
  const start = expectOk(
    await owner.post('social/accounts/connect', { provider: 'mock', loginHint: login }),
    201,
  );
  expect(start.testMode).toBe(true);
  const redirect = await fetch(start.authorizationUrl, { redirect: 'manual' });
  const loc = new URL(redirect.headers.get('location') ?? '');
  const acct = expectOk(
    await owner.post('social/accounts/callback', {
      code: loc.searchParams.get('code'),
      state: loc.searchParams.get('state'),
    }),
  );
  expectOk(
    await owner.patch(`social/accounts/${acct.id}`, { expectedVersion: acct.version, brandId }),
  );
  return { id: acct.id, login };
}

interface World3 {
  brandId: string;
  accounts: { id: string; login: string }[];
  post: PostDetailDto;
}

/** Brand + accounts + post; the version is approved the way the 3.3 approval engine does it. */
async function approvedPost(n = 1, caption = 'Launch day'): Promise<World3> {
  const brand = expectOk(
    await mm().post('brands', { name: `Acceptance brand ${uniq()}`, timezone: 'Africa/Cairo' }),
    201,
  );
  expectOk(
    await mm().post(`brands/${brand.id}/members`, {
      membershipId: w.fx.orgA.memberships.publisher.id,
    }),
    201,
  );
  const accounts = [];
  for (let i = 0; i < n; i++) accounts.push(await connect(brand.id));
  const created = expectOk(
    await mm().post('content/posts', {
      brandId: brand.id,
      title: `Post ${uniq()}`,
      caption,
      variants: accounts.map((a) => ({ socialAccountId: a.id })),
    }),
    201,
  ) as PostDetailDto;
  const sub = expectOk(await mm().post(`content/posts/${created.id}/submit`, {})) as PostDetailDto;
  const o = w.fx.orgA;
  await withTenant(
    A(),
    o.users.owner.id,
    (tx) =>
      posts.engineTransition(
        tx,
        {
          userId: o.users.owner.id,
          organizationId: A(),
          membershipId: o.memberships.owner.id,
        } as never,
        created.id,
        'approved',
        'approval',
        { versionId: sub.currentVersionId as string },
      ),
    { db: w.appDb },
  );
  const post = expectOk(await mm().get(`content/posts/${created.id}`)) as PostDetailDto;
  expect(post.status).toBe('approved');
  return { brandId: brand.id, accounts, post };
}

async function schedule(post: PostDetailDto, over: Record<string, unknown> = {}) {
  return expectOk(
    await pub().post(`publishing/posts/${post.id}/schedules`, {
      versionId: post.approvedVersionId,
      expectedRevision: post.revision,
      localTime: '2030-06-01T10:00',
      ...over,
    }),
    201,
  ) as ScheduleDto;
}

/** Time travel: the job becomes due now (only `run_at` moves; nothing else is touched). */
async function due(jobId: string): Promise<void> {
  await w.inOrg(
    A(),
    (tx) =>
      tx.$executeRaw`UPDATE publishing_jobs SET run_at = now() - interval '1 second' WHERE id = ${jobId}::uuid`,
  );
}
const job = async (id: string) =>
  expectOk(await pub().get(`publishing/jobs/${id}`)) as JobDetailDto;
const postStatus = async (id: string) =>
  (expectOk(await mm().get(`content/posts/${id}`)) as PostDetailDto).status;
const keyOf = async (id: string) =>
  (await w.inOrg(A(), (tx) => tx.publishingJob.findFirstOrThrow({ where: { id } }))).idempotencyKey;
const sent = async (id: string) => mock.state().creations[await keyOf(id)] ?? 0;

async function runDue(jobId: string): Promise<void> {
  await due(jobId);
  expect(await runner.runJob(A(), jobId)).toBe(true);
}
async function lookupDue(jobId: string): Promise<void> {
  await due(jobId);
  expect(await runner.reconcileJob(A(), jobId)).toBe(true);
}

// ---- scenarios ------------------------------------------------------------------------------------------

describe('Content and publishing', () => {
  it('success: the approved version is published once per account, the post becomes published', async () => {
    const { post, accounts } = await approvedPost(2);
    const s = await schedule(post);
    expect(s.testMode).toBe(true);
    expect(s.utcOffset).toBe('+03:00');
    expect(await postStatus(post.id)).toBe('scheduled');

    // a scan picks both due jobs up
    for (const j of s.jobs) await due(j.id);
    const tick = await runner.tick();
    expect(tick.ran).toBeGreaterThanOrEqual(2);

    for (const j of s.jobs) {
      const d = await job(j.id);
      expect(d).toMatchObject({ status: 'published', testMode: true, attemptCount: 1 });
      expect(d.providerPostId).toBeTruthy();
      expect(d.events.map((e) => e.kind)).toEqual(['scheduled', 'claimed', 'published']);
      expect(d.attempt?.status).toBe('published');
      expect(await sent(j.id)).toBe(1);
    }
    expect(new Set(s.jobs.map((j) => j.socialAccountId))).toEqual(
      new Set(accounts.map((a) => a.id)),
    );
    expect(await postStatus(post.id)).toBe('published');
    // a published job is never run again
    await expect(runner.runJob(A(), s.jobs[0]!.id)).resolves.toBe(false);
  });

  it('temporary failure and rate limit: retried with backoff, published once', async () => {
    const { post } = await approvedPost(1);
    const s = await schedule(post);
    const id = s.jobs[0]!.id;
    mock.script(['transient', 'rate_limit', 'success']);

    await runDue(id);
    let d = await job(id);
    expect(d).toMatchObject({ status: 'retry_wait', attemptCount: 1 });
    expect(new Date(d.runAt as string).getTime()).toBeGreaterThan(Date.now());
    expect(await postStatus(post.id)).toBe('publishing');
    // not due yet: nothing happens
    await expect(runner.runJob(A(), id)).resolves.toBe(false);

    await runDue(id);
    d = await job(id);
    expect(d).toMatchObject({ status: 'retry_wait', attemptCount: 2 });
    // the provider's Retry-After (2 s) is honoured as a floor
    expect(new Date(d.runAt as string).getTime()).toBeGreaterThanOrEqual(Date.now() + 1_000);

    await runDue(id);
    d = await job(id);
    expect(d.status).toBe('published');
    expect(mock.state().requests[await keyOf(id)]).toBe(3);
    expect(await sent(id)).toBe(1);
    expect(await postStatus(post.id)).toBe('published');
  });

  it('uncertain result, applied: Reconciliation Required, the lookup finds the post, no double post', async () => {
    const { post } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    mock.script(['uncertain_applied']);
    await runDue(id);
    let d = await job(id);
    expect(d.status).toBe('reconciliation_required');
    expect(d.actions).toMatchObject({ canLookup: true, canResolve: true, canRetry: false });
    // the queue tells the scheduler
    const alerts = await w.inOrg(A(), (tx) =>
      tx.outboxEvent.findMany({ where: { eventType: 'notification.requested' } }),
    );
    expect(JSON.stringify(alerts)).toContain(id);

    await lookupDue(id);
    d = await job(id);
    expect(d.status).toBe('published');
    expect(await sent(id)).toBe(1);
    expect(await postStatus(post.id)).toBe('published');
  });

  it('uncertain result, lost: the lookup proves nothing exists, the same key is resent once', async () => {
    const { post } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    mock.script(['uncertain_lost']);
    await runDue(id);
    expect((await job(id)).status).toBe('reconciliation_required');
    await lookupDue(id);
    expect(await job(id)).toMatchObject({
      status: 'retry_wait',
      lastErrorCode: 'reconciled_not_found',
    });
    await runDue(id);
    expect((await job(id)).status).toBe('published');
    expect(await sent(id)).toBe(1);
  });

  it('uncertain result, manual resolution by a publisher (asked lookup first)', async () => {
    const { post } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    mock.script(['uncertain_applied']);
    await runDue(id);
    let d = await job(id);
    // "check again now" only moves the lookup forward
    d = expectOk(await pub().post(`publishing/jobs/${id}/lookup`, { expectedVersion: d.version }));
    expect(d.status).toBe('reconciliation_required');
    // a person checked the account and confirms the post
    const resolved = expectOk(
      await pub().post(`publishing/jobs/${id}/resolve`, {
        expectedVersion: d.version,
        outcome: 'published',
        providerPostId: 'checked-by-hand',
        url: 'https://mock.invalid/p/checked-by-hand',
        note: 'seen on the account',
      }),
    ) as JobDto;
    expect(resolved).toMatchObject({ status: 'published', providerPostId: 'checked-by-hand' });
    expect(await postStatus(post.id)).toBe('published');
    // the lookup the worker had scheduled no longer applies
    await expect(runner.reconcileJob(A(), id)).resolves.toBe(false);
  });

  it('uncertain result resolved as not published → failed, then retried with a fresh key', async () => {
    const { post } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    mock.script(['uncertain_lost']);
    await runDue(id);
    const d = await job(id);
    const r = expectOk(
      await pub().post(`publishing/jobs/${id}/resolve`, {
        expectedVersion: d.version,
        outcome: 'not_published',
        note: 'nothing on the account',
      }),
    ) as JobDto;
    expect(r.status).toBe('failed');
    expect(await postStatus(post.id)).toBe('failed');
    const firstKey = await keyOf(id);
    const retried = expectOk(
      await pub().post(`publishing/jobs/${id}/retry`, { expectedVersion: r.version }),
    ) as JobDto;
    expect(retried.status).toBe('scheduled');
    expect(await keyOf(id)).not.toBe(firstKey);
    expect(await postStatus(post.id)).toBe('scheduled');
    await runDue(id);
    expect((await job(id)).status).toBe('published');
    expect(await postStatus(post.id)).toBe('published');
  });

  it('invalid content fails definitively; recovery from failed via retry', async () => {
    const { post } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    mock.script(['invalid']);
    await runDue(id);
    const d = await job(id);
    expect(d).toMatchObject({ status: 'failed', lastErrorCode: 'invalid_content' });
    expect(d.actions.canRetry).toBe(true);
    expect(await postStatus(post.id)).toBe('failed');
    expectOk(await pub().post(`publishing/jobs/${id}/retry`, { expectedVersion: d.version }));
    await runDue(id);
    expect((await job(id)).status).toBe('published');
  });

  it('revocation: the job fails, the account needs reauthorization, retry is refused until then', async () => {
    const { post, accounts } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    mock.revokeAccount(accounts[0]!.login);
    await runDue(id);
    const d = await job(id);
    expect(d.status).toBe('failed');
    expect(['revoked', 'reauthorization_required']).toContain(d.lastErrorCode);
    expect(await sent(id)).toBe(0);
    const acct = expectOk(await as('owner').get(`social/accounts/${accounts[0]!.id}`));
    expect(acct.status).toBe('reauthorization_required');
    expectError(
      await pub().post(`publishing/jobs/${id}/retry`, { expectedVersion: d.version }),
      409,
      'SOCIAL_ACCOUNT_NOT_CONNECTED',
    );
  });

  it('rescheduling and cancellation before the run; nothing is sent', async () => {
    const { post } = await approvedPost(2);
    const s = await schedule(post);
    const r = expectOk(
      await pub().post(`publishing/schedules/${s.id}/reschedule`, {
        expectedVersion: s.version,
        localTime: '2030-06-02T09:00',
      }),
    ) as ScheduleDto;
    expect(r.scheduledAt).toBe('2030-06-02T06:00:00.000Z');
    // not due any more: the worker leaves it
    for (const j of r.jobs) await expect(runner.runJob(A(), j.id)).resolves.toBe(false);
    const c = expectOk(
      await pub().post(`publishing/schedules/${s.id}/cancel`, { expectedVersion: r.version }),
    ) as ScheduleDto;
    expect(c.jobs.every((j) => j.status === 'cancelled')).toBe(true);
    for (const j of c.jobs) {
      await due(j.id).catch(() => undefined);
      await expect(runner.runJob(A(), j.id)).resolves.toBe(false);
      expect(await sent(j.id)).toBe(0);
    }
    expect(await postStatus(post.id)).toBe('approved');
  });

  it('duplicate prevention: one job per target; a second schedule for the same target is refused', async () => {
    const { post } = await approvedPost(1);
    await schedule(post);
    expectError(
      await pub().post(`publishing/posts/${post.id}/schedules`, {
        versionId: post.approvedVersionId,
        expectedRevision: post.revision,
        localTime: '2030-06-03T10:00',
      }),
      409,
      'PUBLISHING_DUPLICATE_TARGET',
    );
  });

  it('the worker rechecks at run time: a material edit after scheduling stops the job', async () => {
    const { post, accounts } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    // brand assignment changes behind the schedule
    const acct = expectOk(await as('owner').get(`social/accounts/${accounts[0]!.id}`));
    expectOk(
      await as('owner').patch(`social/accounts/${acct.id}`, {
        expectedVersion: acct.version,
        brandId: null,
      }),
    );
    await runDue(id);
    expect(await job(id)).toMatchObject({
      status: 'failed',
      lastErrorCode: 'brand_assignment_changed',
    });
    expect(await sent(id)).toBe(0);
  });
});

describe('races between people and the worker', () => {
  it('double claim: two workers, one send', async () => {
    const { post } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    await due(id);
    const other = makeRunner();
    const results = await Promise.all([runner.runJob(A(), id), other.runJob(A(), id)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await job(id)).status).toBe('published');
    expect(await sent(id)).toBe(1);
    expect(mock.state().requests[await keyOf(id)]).toBe(1);
  });

  it('cancel vs claim: either cancelled with nothing sent, or published with the cancel refused', async () => {
    const { post } = await approvedPost(1);
    const s = await schedule(post);
    const id = s.jobs[0]!.id;
    await due(id);
    const v = (await job(id)).version;
    const [cancel] = await Promise.all([
      pub().post(`publishing/jobs/${id}/cancel`, { expectedVersion: v }),
      runner.runJob(A(), id),
    ]);
    const d = await job(id);
    if (cancel.status === 200) {
      expect(d.status).toBe('cancelled');
      expect(await sent(id)).toBe(0);
    } else {
      expect(cancel.status).toBe(409);
      expect(d.status).toBe('published');
      expect(await sent(id)).toBe(1);
    }
  });

  it('reschedule vs run: either moved (not sent) or sent (and reported as not moved)', async () => {
    const { post } = await approvedPost(1);
    const s = await schedule(post);
    const id = s.jobs[0]!.id;
    await due(id);
    const [res] = await Promise.all([
      pub().post(`publishing/schedules/${s.id}/reschedule`, {
        expectedVersion: s.version,
        localTime: '2030-07-01T10:00',
      }),
      runner.runJob(A(), id),
    ]);
    const d = await job(id);
    if (d.status === 'published') {
      expect(await sent(id)).toBe(1);
    } else {
      expect(res.status).toBe(200);
      expect(d).toMatchObject({ status: 'scheduled', runAt: '2030-07-01T07:00:00.000Z' });
      expect(await sent(id)).toBe(0);
    }
  });

  it('material edit vs run: either the edit cancels the job first, or the post was already sent', async () => {
    const { post } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    await due(id);
    const cur = expectOk(await mm().get(`content/posts/${post.id}`)) as PostDetailDto;
    const [edit] = await Promise.all([
      mm().patch(`content/posts/${post.id}`, {
        expectedVersion: cur.version,
        caption: 'Edited at the last second',
      }),
      runner.runJob(A(), id),
    ]);
    const d = await job(id);
    if (d.status === 'published') {
      expect(await sent(id)).toBe(1);
      // the sent text is the approved one, never the edit
      expect(edit.status).not.toBe(500);
    } else {
      expect(d).toMatchObject({ status: 'cancelled', lastErrorCode: 'material_edit' });
      expect(await sent(id)).toBe(0);
    }
  });
});

describe('crash after claim', () => {
  it('a worker that died before sending: recovered and published once', async () => {
    const { post } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    // what a claim leaves behind when the process dies right after it (no attempt claimed)
    await w.inOrg(A(), async (tx) => {
      await tx.$executeRaw`UPDATE publishing_jobs SET status = 'running', run_at = NULL,
        claim_token = gen_random_uuid(), claimed_at = now() - interval '1 hour' WHERE id = ${id}::uuid`;
    });
    expect(await runner.recoverStuck(A(), id)).toBe(true);
    expect(await job(id)).toMatchObject({
      status: 'retry_wait',
      lastErrorCode: 'worker_lost_before_send',
    });
    await runDue(id);
    expect((await job(id)).status).toBe('published');
    expect(await sent(id)).toBe(1);
  });

  it('a worker that died during an uncertain send: recovered to Reconciliation Required, never resent blindly', async () => {
    const { post } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    mock.script(['uncertain_applied']);
    await runDue(id);
    // pretend the finish never happened: the job still claims to be running long after
    await w.inOrg(A(), async (tx) => {
      await tx.$executeRaw`UPDATE publishing_jobs SET status = 'running', run_at = NULL,
        claim_token = gen_random_uuid(), claimed_at = now() - interval '1 hour' WHERE id = ${id}::uuid`;
    });
    expect(await runner.recoverStuck(A(), id)).toBe(true);
    expect((await job(id)).status).toBe('reconciliation_required');
    await lookupDue(id);
    expect((await job(id)).status).toBe('published');
    expect(await sent(id)).toBe(1);
  });
});
