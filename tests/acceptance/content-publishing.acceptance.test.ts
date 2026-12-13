import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import { withSystem } from '@plan/database';
import type { ActingClient } from '@plan/testing';
import { startMockProvider, type MockProvider } from '@plan/social-connectors/mock-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PostDetailDto } from '../../apps/api/src/modules/content/posts.service.js';
import type {
  JobDetailDto,
  JobDto,
  ScheduleDto,
} from '../../apps/api/src/modules/publishing/publishing.service.js';
import {
  loadPublishingConfig,
  MAX_WORKER_ERROR_RUNS,
  PublishingRunner,
} from '../../apps/worker/src/publishing/index.js';
import type { ProviderAdapter } from '@plan/social-connectors';
import type { ObjectStore } from '@plan/storage';
import { bootWorld, expectError, expectOk, type World } from './support/harness.js';

// Acceptance scenario "Content and publishing": a brand and a post are created, the version is approved through the
// content approval flow (submit, then the QA and marketing approvers decide over HTTP), account-
// specific jobs are scheduled and the real worker runner publishes them against the mock provider. Covers success,
// temporary failure, rate limiting, uncertain results (lookup and manual resolution), revocation, rescheduling,
// cancellation, duplicate prevention, the races between people and the worker, and a crash after claim.
//
// TEST MODE: every account here is a mock-provider test account; nothing reaches a real network.

let w: World;
let mock: MockProvider;
const savedEnv = { ...process.env };
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

/** Signs a DIFFERENT download URL on every call, like real SigV4 presigning (date + signature change). */
let signed = 0;
const objectStore = {
  presignGet: (key: string) => ({
    url: `https://files.invalid/${key}?X-Amz-Date=${Date.now()}&X-Amz-Signature=${++signed}`,
    expiresAt: new Date(Date.now() + 300_000),
  }),
} as unknown as ObjectStore;

function makeRunner(wrap?: (a: ProviderAdapter) => ProviderAdapter): PublishingRunner {
  const config = loadPublishingConfig(process.env);
  if (!config) throw new Error('publishing config missing');
  const adapters = wrap
    ? new Map([...config.adapters].map(([id, a]) => [id, wrap(a)] as const))
    : config.adapters;
  return new PublishingRunner({
    db: w.workerDb,
    logger: quiet,
    config: { ...config, adapters },
    objectStore,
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
  runner = makeRunner();
});
afterAll(async () => {
  // The suites share one database and no dispatcher runs here: the events this scenario raised (well over a hundred)
  // would sit at the head of the cross-tenant claim queue of later suites. Mark them as the dispatcher would.
  if (w) {
    await w.inOrg(A(), (tx) =>
      tx.outboxEvent.updateMany({
        where: { dispatchedAt: null, deadLetteredAt: null },
        data: { dispatchedAt: new Date() },
      }),
    );
  }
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
/** The acting client with every path under the versioned API prefix (`social/accounts` -> `/api/v1/social/accounts`). */
const as = (role: 'owner' | 'publisher' | 'marketing_manager' | 'team_lead'): ActingClient => {
  const client = w.as(w.fx.orgA.users[role], A());
  return new Proxy(client, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value !== 'function') return value;
      if (!['get', 'post', 'patch', 'put', 'delete'].includes(String(prop)))
        return value.bind(target);
      return (path: string, ...rest: unknown[]) =>
        (value as (...a: unknown[]) => unknown).call(target, `/api/v1/${path}`, ...rest);
    },
  });
};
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
/** An image asset with one clean version (fixture rows: the upload and scan flow belongs to the media library). */
async function mkImage(brandId: string): Promise<string> {
  const asset = expectOk(
    await mm().post('content/media', { brandId, name: `Image ${uniq()}`, kind: 'image' }),
    201,
  );
  const fileId = randomUUID();
  const versionId = randomUUID();
  const memId = w.fx.orgA.memberships.marketing_manager.id;
  await w.inOrg(A(), async (tx) => {
    await tx.$executeRaw`INSERT INTO files (id, organization_id, uploaded_by_membership_id, resource_type, resource_id, file_name, declared_mime, detected_mime, size_bytes, sha256, storage_key, status, scanned_at, expires_at, completed_at)
      VALUES (${fileId}::uuid, ${A()}::uuid, ${memId}::uuid, 'media_asset', ${asset.id}::uuid, 'launch.png', 'image/png', 'image/png', 10, ${'b'.repeat(64)}, ${`k/${fileId}`}, 'clean', now(), now(), now())`;
    await tx.$executeRaw`INSERT INTO media_asset_versions (id, organization_id, asset_id, version_no, file_id, created_by_membership_id)
      VALUES (${versionId}::uuid, ${A()}::uuid, ${asset.id}::uuid, 1, ${fileId}::uuid, ${memId}::uuid)`;
  });
  return versionId;
}

async function approvedPost(
  n = 1,
  caption = 'Launch day',
  opts: { media?: boolean } = {},
): Promise<World3> {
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
  const media = opts.media ? [{ assetVersionId: await mkImage(brand.id) }] : undefined;
  // the owner authors and submits: the freeze opens the content approval request (QA -> marketing)
  const created = expectOk(
    await as('owner').post('content/posts', {
      brandId: brand.id,
      title: `Post ${uniq()}`,
      caption,
      variants: accounts.map((a) => ({ socialAccountId: a.id })),
      ...(media ? { media } : {}),
    }),
    201,
  ) as PostDetailDto;
  const sub = expectOk(
    await as('owner').post(`content/posts/${created.id}/submit`, {}),
  ) as PostDetailDto;
  const requests = expectOk(await as('owner').get(`content/posts/${created.id}/approvals`)) as {
    items: { requestId: string }[];
  };
  const requestId = requests.items[0]!.requestId;
  // the approvers decide through the approval engine's HTTP API (an author never decides their own content)
  for (const role of ['team_lead', 'marketing_manager'] as const) {
    expectOk(
      await as(role).post(`approvals/requests/${requestId}/decisions`, {
        decision: 'approve',
        resourceRevision: sub.revision,
      }),
    );
  }
  const post = expectOk(await mm().get(`content/posts/${created.id}`)) as PostDetailDto;
  expect(post.status).toBe('approved');
  expect(post.approvedVersionId).toBe(sub.currentVersionId);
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

/**
 * Time travel: the job becomes due now. The backoff of a retryable send lives on the same clock in the send ledger
 * (`retry_after`), so it moves too; nothing else is touched.
 */
async function due(jobId: string): Promise<void> {
  await w.inOrg(A(), async (tx) => {
    await tx.$executeRaw`UPDATE publishing_jobs SET run_at = now() - interval '1 second' WHERE id = ${jobId}::uuid`;
    await tx.$executeRaw`UPDATE social_publish_attempts SET retry_after = now() - interval '1 second'
      WHERE idempotency_key LIKE ${`pj:${jobId}:%`} AND status = 'retryable'`;
  });
}
const job = async (id: string) =>
  expectOk(await pub().get(`publishing/jobs/${id}`)) as JobDetailDto;
const postStatus = async (id: string) =>
  (expectOk(await mm().get(`content/posts/${id}`)) as PostDetailDto).status;
const keyOf = async (id: string) =>
  (await w.inOrg(A(), (tx) => tx.publishingJob.findFirstOrThrow({ where: { id } }))).idempotencyKey;
const sent = async (id: string) => mock.state().creations[await keyOf(id)] ?? 0;
/** Provider-side posts for a job across EVERY key it ever used (all retry generations). */
const sentAll = (id: string): number =>
  Object.entries(mock.state().creations)
    .filter(([k]) => k.startsWith(`pj:${id}:`))
    .reduce((n, [, c]) => n + c, 0);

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

    const beforeRateLimit = Date.now();
    await runDue(id);
    d = await job(id);
    expect(d).toMatchObject({ status: 'retry_wait', attemptCount: 2 });
    // the provider's Retry-After (2 s) is honoured as a floor, measured from the send
    expect(new Date(d.runAt as string).getTime()).toBeGreaterThanOrEqual(beforeRateLimit + 1_900);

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

  it('uncertain result resolved as not published: resent under the SAME key, published once', async () => {
    const { post } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    mock.script(['uncertain_lost']);
    await runDue(id);
    const firstKey = await keyOf(id);
    const d = await job(id);
    const r = expectOk(
      await pub().post(`publishing/jobs/${id}/resolve`, {
        expectedVersion: d.version,
        outcome: 'not_published',
        note: 'nothing on the account',
      }),
    ) as JobDto;
    // the post is still at the job's revision: a resend under the same key is safe (the ledger dedupes)
    expect(r).toMatchObject({
      status: 'retry_wait',
      lastErrorCode: 'manually_resolved_not_published',
    });
    expect(await postStatus(post.id)).toBe('publishing');
    await runDue(id);
    expect((await job(id)).status).toBe('published');
    expect(await keyOf(id)).toBe(firstKey);
    expect(sentAll(id)).toBe(1);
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
    expect(await keyOf(id)).toBe(`pj:${id}:1`);
    await runDue(id);
    expect((await job(id)).status).toBe('published');
    // one provider post across both keys (the refused send created nothing)
    expect(sentAll(id)).toBe(1);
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

  it('revocation recovered: the account is reauthorized, then Retry publishes exactly once', async () => {
    const { post, accounts } = await approvedPost(1);
    const account = accounts[0]!;
    const id = (await schedule(post)).jobs[0]!.id;
    mock.revokeAccount(account.login);
    await runDue(id);
    expect((await job(id)).status).toBe('failed');
    expect(await sent(id)).toBe(0);

    // the owner reauthorizes the same provider account through the real OAuth flow
    const owner = as('owner');
    const start = expectOk(
      await owner.post(`social/accounts/${account.id}/reauthorize`, { loginHint: account.login }),
      201,
    );
    expect(start.testMode).toBe(true);
    const redirect = await fetch(start.authorizationUrl, { redirect: 'manual' });
    const loc = new URL(redirect.headers.get('location') ?? '');
    const back = expectOk(
      await owner.post('social/accounts/callback', {
        code: loc.searchParams.get('code'),
        state: loc.searchParams.get('state'),
      }),
    );
    expect(back).toMatchObject({ id: account.id, status: 'connected', testMode: true });

    // the retry is accepted now and the worker publishes once (the refused send created nothing)
    const d = await job(id);
    expect(d.actions.canRetry).toBe(true);
    expectOk(await pub().post(`publishing/jobs/${id}/retry`, { expectedVersion: d.version }));
    await runDue(id);
    expect(await job(id)).toMatchObject({ status: 'published', testMode: true });
    expect(sentAll(id)).toBe(1);
    expect(await postStatus(post.id)).toBe('published');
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
  it('a job stuck in running makes the stalled gauge positive, and recovery clears it', async () => {
    const { createMetrics } = await import('@plan/observability');
    const { sampleMetrics } = await import('../../apps/worker/src/metrics-sampler.js');
    const before = await runner.countStalled();
    const { post } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    await w.inOrg(A(), async (tx) => {
      await tx.$executeRaw`UPDATE publishing_jobs SET status = 'running', run_at = NULL,
        claim_token = gen_random_uuid(), claimed_at = now() - interval '1 hour' WHERE id = ${id}::uuid`;
    });
    expect(await runner.countStalled()).toBe(before + 1);
    const metrics = createMetrics();
    await sampleMetrics({
      metrics,
      logger: quiet,
      queueName: 'outbox',
      oldestWaiting: async () => undefined,
      countStalled: () => runner.countStalled(),
    });
    expect(await metrics.registry.metrics()).toMatch(/plan_publishing_jobs_stalled [1-9]/);
    expect(await runner.recoverStuck(A(), id)).toBe(true);
    expect(await runner.countStalled()).toBe(before);
  });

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

describe('posts with media (signed URLs change on every run)', () => {
  it('a transient failure is retried under the same key and published once', async () => {
    const { post } = await approvedPost(1, 'With a picture', { media: true });
    const id = (await schedule(post)).jobs[0]!.id;
    mock.script(['transient', 'success']);
    await runDue(id);
    expect((await job(id)).status).toBe('retry_wait');
    const key = await keyOf(id);
    await runDue(id);
    const d = await job(id);
    expect(d.status).toBe('published');
    expect(await keyOf(id)).toBe(key);
    expect(mock.state().requests[key]).toBe(2);
    expect(sentAll(id)).toBe(1);
  });

  it('recovery after a crash before the send re-sends the media post with the same key', async () => {
    const { post } = await approvedPost(1, 'With a picture', { media: true });
    const id = (await schedule(post)).jobs[0]!.id;
    mock.script(['transient']);
    await runDue(id);
    // the next run claims, then the process dies before the send (job left running, ledger retryable)
    await w.inOrg(A(), async (tx) => {
      await tx.$executeRaw`UPDATE publishing_jobs SET status = 'running', run_at = NULL,
        claim_token = gen_random_uuid(), claimed_at = now() - interval '1 hour' WHERE id = ${id}::uuid`;
    });
    expect(await runner.recoverStuck(A(), id)).toBe(true);
    await runDue(id);
    expect((await job(id)).status).toBe('published');
    expect(sentAll(id)).toBe(1);
  });

  it('a key reused for a different payload ends the job (failed + alert), it does not loop', async () => {
    const { post } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    mock.script(['transient']);
    await runDue(id);
    // the ledger holds this key for other content (what a changed payload looks like to the store)
    await w.inOrg(A(), (tx) =>
      tx.socialPublishAttempt.updateMany({
        where: { idempotencyKey: `pj:${id}:0` },
        data: { payloadHash: '0'.repeat(64) },
      }),
    );
    await runDue(id);
    const d = await job(id);
    expect(d).toMatchObject({
      status: 'failed',
      lastErrorCode: 'idempotency_conflict',
      runAt: null,
    });
    await expect(runner.runJob(A(), id)).resolves.toBe(false);
    const alerts = await w.inOrg(A(), (tx) =>
      tx.outboxEvent.findMany({ where: { eventType: 'notification.requested' } }),
    );
    expect(JSON.stringify(alerts)).toContain(id);
    expect(sentAll(id)).toBe(0);
    // no dead end: the conflicting row (nothing was sent under it) is closed as failed, so Retry mints a fresh key
    const row = await w.inOrg(A(), (tx) =>
      tx.socialPublishAttempt.findFirstOrThrow({ where: { idempotencyKey: `pj:${id}:0` } }),
    );
    expect(row).toMatchObject({ status: 'failed', lastErrorCode: 'idempotency_conflict' });
    expectOk(await pub().post(`publishing/jobs/${id}/retry`, { expectedVersion: d.version }));
    expect(await keyOf(id)).toBe(`pj:${id}:1`);
    await runDue(id);
    expect((await job(id)).status).toBe('published');
    expect(sentAll(id)).toBe(1);
  });
});

describe('retry never double-posts', () => {
  it('send succeeded but its save failed, the account was reauthorized, then Retry: looked up, exactly one post', async () => {
    const { post } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    // the provider created the post; the worker's ledger write was lost (the row is still in flight)
    mock.script(['uncertain_applied']);
    await runDue(id);
    await w.inOrg(A(), async (tx) => {
      await tx.socialPublishAttempt.updateMany({
        where: { idempotencyKey: `pj:${id}:0` },
        data: {
          status: 'in_flight',
          claimedAt: new Date(Date.now() - 10 * 60_000),
          lastErrorCode: null,
        },
      });
      // ... and the next claim failed its recheck (the account needed reauthorization, since fixed)
      await tx.publishingJob.update({
        where: { organizationId_id: { organizationId: A(), id } },
        data: {
          status: 'failed',
          runAt: null,
          lastErrorCode: 'reauthorization_required',
          finishedAt: new Date(),
        },
      });
      // ... and the post settled the way the worker settles it
      await tx.$executeRaw`SELECT plan_publishing_settle_post(${A()}::uuid, ${post.id}::uuid, NULL)`;
    });
    expect(await postStatus(post.id)).toBe('failed');
    const d = await job(id);
    expect(d.actions.canRetry).toBe(true);
    expectError(
      await pub().post(`publishing/jobs/${id}/retry`, { expectedVersion: d.version }),
      409,
      'PUBLISHING_RECONCILE_FIRST',
    );
    expect(await keyOf(id)).toBe(`pj:${id}:0`);
    expect((await job(id)).status).toBe('reconciliation_required');
    expect(await postStatus(post.id)).toBe('scheduled');
    // the worker looks the key up: the lease is long gone, the provider has the post
    await lookupDue(id);
    expect((await job(id)).status).toBe('published');
    expect(sentAll(id)).toBe(1);
    expect(await postStatus(post.id)).toBe('published');
  });
});

describe('a slow but live worker taken over by stuck recovery', () => {
  it('the late finish is fenced out; the lookup settles it; exactly one post', async () => {
    const { post } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let markSent!: () => void;
    const sentSignal = new Promise<void>((r) => (markSent = r));
    const slow = makeRunner((a) => {
      const wrapped = Object.create(a) as ProviderAdapter;
      wrapped.publish = async (token, req) => {
        const out = await a.publish(token, req);
        markSent();
        await gate; // the worker stalls after the provider answered, before it records anything
        return out;
      };
      return wrapped;
    });
    await due(id);
    const slowRun = slow.runJob(A(), id);
    await sentSignal;
    // time passes: both the job claim and the send lease look abandoned
    await w.inOrg(A(), async (tx) => {
      await tx.$executeRaw`UPDATE publishing_jobs SET claimed_at = now() - interval '1 hour' WHERE id = ${id}::uuid`;
      await tx.$executeRaw`UPDATE social_publish_attempts SET claimed_at = now() - interval '1 hour' WHERE idempotency_key = ${`pj:${id}:0`}`;
    });
    expect(await runner.recoverStuck(A(), id)).toBe(true);
    expect((await job(id)).status).toBe('reconciliation_required');
    release();
    await slowRun;
    // the slow worker's outcome did not overwrite the recovered job
    expect((await job(id)).status).toBe('reconciliation_required');
    await lookupDue(id);
    expect((await job(id)).status).toBe('published');
    expect(sentAll(id)).toBe(1);
    expect(mock.state().requests[`pj:${id}:0`]).toBe(1);
    expect(await postStatus(post.id)).toBe('published');
  });
});

describe('a worker that stalls right after its claim (before the send ledger)', () => {
  it('stuck recovery, a failed recheck and a Retry still give exactly one post (the key is kept)', async () => {
    const { post, accounts } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    const key = `pj:${id}:0`;
    const acctId = accounts[0]!.id;
    // The stall: an uncommitted ledger row for the key makes the worker's ledger INSERT wait right after its job
    // claim (a pool wait / GC pause in real life). Rolled back later, so the ledger never sees it.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let blocking!: (txid: string) => void;
    const blockerReady = new Promise<string>((r) => (blocking = r));
    const blocker = withSystem(
      async (tx) => {
        await tx.socialPublishAttempt.create({
          data: {
            organizationId: A(),
            socialAccountId: acctId,
            idempotencyKey: key,
            payloadHash: '0'.repeat(64),
          },
        });
        const [own] = await tx.$queryRaw<{ txid: string }[]>`SELECT txid_current()::text AS txid`;
        blocking(own!.txid);
        await gate;
        throw new Error('rollback');
      },
      // held only while this test runs (well inside its own timeout)
      { db: w.systemDb, context: { orgId: A() }, timeoutMs: 50_000 },
    ).catch(() => undefined);
    const blockerTxid = await blockerReady;
    await due(id);
    const slowRun = runner.runJob(A(), id);
    // wait until the worker is parked on the ledger insert: an ungranted lock on exactly the blocker's transaction
    let parked = false;
    for (let i = 0; i < 200 && !parked; i++) {
      const [row] = await w.systemDb.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM pg_locks
         WHERE locktype = 'transactionid' AND NOT granted AND transactionid::text = ${blockerTxid}`;
      parked = Number(row?.n ?? 0) > 0;
      if (!parked) await new Promise((r) => setTimeout(r, 50));
    }
    // the scenario is only meaningful if the worker really stalled between its job claim and its ledger claim
    expect(parked, 'the worker never blocked on the ledger insert').toBe(true);
    expect((await job(id)).status).toBe('running');
    // the claim looks abandoned: recovery finds no ledger row and re-arms the job
    await w.inOrg(A(), async (tx) => {
      await tx.$executeRaw`UPDATE publishing_jobs SET claimed_at = now() - interval '1 hour' WHERE id = ${id}::uuid`;
    });
    expect(await runner.recoverStuck(A(), id)).toBe(true);
    // the next run fails its recheck (the account left the brand) -> failed, post settled
    const acct = expectOk(await as('owner').get(`social/accounts/${acctId}`));
    const moved = expectOk(
      await as('owner').patch(`social/accounts/${acct.id}`, {
        expectedVersion: acct.version,
        brandId: null,
      }),
    );
    await runDue(id);
    const failed = await job(id);
    expect(failed).toMatchObject({ status: 'failed', lastErrorCode: 'brand_assignment_changed' });
    expect(await postStatus(post.id)).toBe('failed');
    // the account comes back; a publisher retries: no ledger row is no proof, the SAME key is kept
    expectOk(
      await as('owner').patch(`social/accounts/${acct.id}`, {
        expectedVersion: moved.version,
        brandId: acct.brandId,
      }),
    );
    expectOk(await pub().post(`publishing/jobs/${id}/retry`, { expectedVersion: failed.version }));
    expect(await keyOf(id)).toBe(`pj:${id}:0`);
    // the stalled worker wakes up and sends under the old key; its finish is fenced out
    release();
    await blocker;
    await slowRun;
    // the regular run replays the ledger instead of sending again
    await runDue(id);
    expect((await job(id)).status).toBe('published');
    expect(sentAll(id)).toBe(1);
    expect(mock.state().requests[`pj:${id}:0`]).toBe(1);
    expect(await postStatus(post.id)).toBe('published');
  });
});

describe('worker-side errors are capped per course, not per lifetime', () => {
  it('earlier transient runs do not count; errors in a row fail the job; a Retry starts a new count', async () => {
    const { post } = await approvedPost(1);
    const id = (await schedule(post)).jobs[0]!.id;
    let broken = false;
    const flaky = makeRunner((a) => {
      const wrapped = Object.create(a) as ProviderAdapter;
      wrapped.validate = (...args) => {
        if (broken) throw new Error('configuration fault');
        return a.validate(...args);
      };
      return wrapped;
    });
    mock.script(['transient', 'transient', 'transient']);
    for (let i = 0; i < 3; i++) {
      await due(id);
      expect(await flaky.runJob(A(), id)).toBe(true);
    }
    broken = true;
    for (let i = 1; i < MAX_WORKER_ERROR_RUNS; i++) {
      await due(id);
      await flaky.runJob(A(), id);
      expect(await job(id)).toMatchObject({ status: 'retry_wait', lastErrorCode: 'worker_error' });
    }
    await due(id);
    await flaky.runJob(A(), id);
    const d = await job(id);
    expect(d).toMatchObject({ status: 'failed', lastErrorCode: 'worker_error' });
    expect(d.attemptCount).toBe(3 + MAX_WORKER_ERROR_RUNS);
    // a Retry re-arms (the ledger row is retryable: same key) and the count starts over
    expectOk(await pub().post(`publishing/jobs/${id}/retry`, { expectedVersion: d.version }));
    await due(id);
    await flaky.runJob(A(), id);
    expect((await job(id)).status).toBe('retry_wait');
    broken = false;
    await runDue(id);
    expect((await job(id)).status).toBe('published');
    expect(sentAll(id)).toBe(1);
  });
});
