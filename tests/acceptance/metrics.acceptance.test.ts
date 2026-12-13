import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { setTenantContext, type Tx } from '@plan/database';
import { startMockProvider, type MockProvider } from '@plan/social-connectors/mock-server';
import type { ObjectStore } from '@plan/storage';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PostDetailDto } from '../../apps/api/src/modules/content/posts.service.js';
import type {
  JobDetailDto,
  ScheduleDto,
} from '../../apps/api/src/modules/publishing/publishing.service.js';
import {
  loadPublishingConfig,
  MetricsPuller,
  PublishingRunner,
} from '../../apps/worker/src/publishing/index.js';
import { bootWorld, expectOk, type World } from './support/harness.js';

// Acceptance scenario "Measure": a post is published through the real runner against the mock provider, the metrics
// puller appends provider readings to social_metrics, and the API serves them back. TEST MODE: mock provider only.

let w: World;
let mock: MockProvider;
let runner: PublishingRunner;
let puller: MetricsPuller;
const savedEnv = { ...process.env };
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
const objectStore = {} as unknown as ObjectStore;
const A = (): string => w.fx.orgA.id;
let seq = 0;
const uniq = (): string => `${Date.now().toString(36)}-${++seq}`;

beforeAll(async () => {
  mock = await startMockProvider();
  process.env.SOCIAL_TOKEN_ENCRYPTION_KEYS = `t1:${randomBytes(32).toString('base64')}`;
  process.env.SOCIAL_MOCK_PROVIDER_URL = mock.url;
  process.env.SOCIAL_MOCK_PROVIDER_TIMEOUT_MS = '1500';
  process.env.METRICS_PULL_INTERVAL_SECONDS = '3600';
  w = await bootWorld();
  const config = loadPublishingConfig(process.env);
  if (!config) throw new Error('publishing config missing');
  runner = new PublishingRunner({ db: w.workerDb, logger: quiet, config, objectStore });
  puller = new MetricsPuller({ db: w.workerDb, logger: quiet, config });
});
afterAll(async () => {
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
    'METRICS_PULL_INTERVAL_SECONDS',
  ]) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});
beforeEach(() => mock.reset());

const as = (role: 'owner' | 'publisher' | 'marketing_manager' | 'team_lead') => {
  const c = w.as(w.fx.orgA.users[role], A());
  const wrap =
    (fn: (p: string, ...r: unknown[]) => unknown) =>
    (p: string, ...r: unknown[]) =>
      fn.call(c, `/api/v1/${p}`, ...r);
  return {
    get: wrap(c.get as never) as typeof c.get,
    post: wrap(c.post as never) as typeof c.post,
    patch: wrap(c.patch as never) as typeof c.patch,
  };
};

/** Brand + connected mock account + approved post + one published job. */
async function published(
  opts: { run?: boolean; hint?: string } = {},
): Promise<{ accountId: string; jobId: string; providerPostId: string }> {
  const owner = as('owner');
  const brand = expectOk(
    await as('marketing_manager').post('brands', {
      name: `Metrics brand ${uniq()}`,
      timezone: 'Africa/Cairo',
    }),
    201,
  );
  expectOk(
    await as('marketing_manager').post(`brands/${brand.id}/members`, {
      membershipId: w.fx.orgA.memberships.publisher.id,
    }),
    201,
  );
  const start = expectOk(
    await owner.post('social/accounts/connect', {
      provider: 'mock',
      loginHint: `${opts.hint ?? 'm-'}${uniq()}`,
    }),
    201,
  );
  const loc = new URL(
    (await fetch(start.authorizationUrl, { redirect: 'manual' })).headers.get('location') ?? '',
  );
  const acct = expectOk(
    await owner.post('social/accounts/callback', {
      code: loc.searchParams.get('code'),
      state: loc.searchParams.get('state'),
    }),
  );
  expectOk(
    await owner.patch(`social/accounts/${acct.id}`, {
      expectedVersion: acct.version,
      brandId: brand.id,
    }),
  );
  const created = expectOk(
    await owner.post('content/posts', {
      brandId: brand.id,
      title: `Post ${uniq()}`,
      caption: 'Measure me',
      variants: [{ socialAccountId: acct.id }],
    }),
    201,
  ) as PostDetailDto;
  const sub = expectOk(await owner.post(`content/posts/${created.id}/submit`, {})) as PostDetailDto;
  const requests = expectOk(await owner.get(`content/posts/${created.id}/approvals`)) as {
    items: { requestId: string }[];
  };
  for (const role of ['team_lead', 'marketing_manager'] as const) {
    expectOk(
      await as(role).post(`approvals/requests/${requests.items[0]!.requestId}/decisions`, {
        decision: 'approve',
        resourceRevision: sub.revision,
      }),
    );
  }
  const post = expectOk(
    await as('marketing_manager').get(`content/posts/${created.id}`),
  ) as PostDetailDto;
  const s = expectOk(
    await as('publisher').post(`publishing/posts/${post.id}/schedules`, {
      versionId: post.approvedVersionId,
      expectedRevision: post.revision,
      localTime: '2030-06-01T10:00',
    }),
    201,
  ) as ScheduleDto;
  const jobId = s.jobs[0]!.id;
  if (opts.run === false) return { accountId: acct.id, jobId, providerPostId: '' };
  await w.inOrg(
    A(),
    (tx) =>
      tx.$executeRaw`UPDATE publishing_jobs SET run_at = now() - interval '1 second' WHERE id = ${jobId}::uuid`,
  );
  expect(await runner.runJob(A(), jobId)).toBe(true);
  const d = expectOk(await as('publisher').get(`publishing/jobs/${jobId}`)) as JobDetailDto;
  expect(d.status).toBe('published');
  return { accountId: acct.id, jobId, providerPostId: d.providerPostId! };
}

const readings = async (accountId: string) =>
  (
    expectOk(await as('owner').get(`social/metrics?accountId=${accountId}`)) as {
      items: { providerPostId: string; metric: string; value: number }[];
    }
  ).items;
const pullRow = (accountId: string) =>
  w.inOrg(A(), (tx) =>
    tx.socialMetricPull.findFirstOrThrow({ where: { socialAccountId: accountId } }),
  );

describe('Metrics ingestion', () => {
  it('stores real provider values for a published post and serves them through the API', async () => {
    mock.setMetricValues({ impressions: 4321, likes: 77 });
    const { accountId, providerPostId } = await published();
    const r = await puller.pullAccount(A(), accountId);
    expect(r).toEqual({ status: 'ok', stored: 2 });
    const items = await readings(accountId);
    expect(items.find((i) => i.metric === 'impressions')).toMatchObject({
      providerPostId,
      value: 4321,
    });
    expect(items.find((i) => i.metric === 'likes')?.value).toBe(77);
    expect((await pullRow(accountId)).lastStatus).toBe('ok');
  });

  it('is idempotent per fetch window: a repeat pull stores nothing new', async () => {
    const { accountId } = await published();
    const at = new Date(Date.now() + 60_000);
    const p = new MetricsPuller({
      db: w.workerDb,
      logger: quiet,
      config: loadPublishingConfig(process.env)!,
      now: () => at,
    });
    expect((await p.pullAccount(A(), accountId)).stored).toBeGreaterThan(0);
    expect((await p.pullAccount(A(), accountId)).stored).toBe(0);
    const count = await w.inOrg(A(), (tx) =>
      tx.socialMetric.count({ where: { socialAccountId: accountId } }),
    );
    expect(count).toBe(2);
  });

  it('a post published without a provider id (metrics_link_pending) gets no readings', async () => {
    const { accountId, jobId } = await published({ run: false });
    // Fixture only: the state a lookup that cannot match the media id leaves behind (published, no provider id,
    // metrics_link_pending). The mock adapter always returns the post id, so only Instagram and Threads (text-matching
    // lookups) produce it for real; it is written in one update from the scheduled state so no trigger is bypassed.
    await w.inOrg(
      A(),
      (tx) =>
        tx.$executeRaw`UPDATE publishing_jobs SET status = 'published', provider_post_id = NULL, last_error_code = 'metrics_link_pending', published_at = now(), finished_at = now() WHERE id = ${jobId}::uuid`,
    );
    const r = await puller.pullAccount(A(), accountId);
    expect(r.stored).toBe(0);
    expect(await readings(accountId)).toEqual([]);
  });

  it('a capability that is not verified is skipped and the provider is never called', async () => {
    // connected through the real OAuth flow as a mock account whose metrics capability is not verified
    const { accountId } = await published({ hint: 'unverified-metrics-' });
    const before = mock.state().metricsRequests;
    const r = await puller.pullAccount(A(), accountId);
    expect(r).toEqual({ status: 'skipped_capability', stored: 0 });
    expect(mock.state().metricsRequests).toBe(before);
    expect(await readings(accountId)).toEqual([]);
  });

  it('a provider rate limit defers the next pull and later scans leave the account alone', async () => {
    const { accountId } = await published();
    mock.scriptMetrics(['rate_limit']);
    const r = await puller.pullAccount(A(), accountId);
    expect(r.status).toBe('rate_limited');
    const row = await pullRow(accountId);
    expect(row.lastStatus).toBe('rate_limited');
    expect(row.nextPullAt.getTime()).toBeGreaterThan(Date.now() + 60_000);
    const due = await w.workerDb.$queryRaw<{ social_account_id: string }[]>`
      SELECT social_account_id::text FROM plan_metrics_due(30, 300, 100)`;
    expect(due.map((d) => d.social_account_id)).not.toContain(accountId);
  });

  it('readings are tenant isolated and append-only for the worker', async () => {
    const { accountId } = await published();
    await puller.pullAccount(A(), accountId);
    const asWorker = <T>(org: string, fn: (tx: Tx) => Promise<T>): Promise<T> =>
      w.workerDb.$transaction(async (tx) => {
        await setTenantContext(tx, { orgId: org });
        return fn(tx);
      });
    expect(await asWorker(w.fx.orgB.id, (tx) => tx.socialMetric.count())).toBe(0);
    expect(await asWorker(A(), (tx) => tx.socialMetric.count())).toBeGreaterThan(0);
    await expect(
      asWorker(A(), (tx) => tx.$executeRaw`UPDATE social_metrics SET value = 1`),
    ).rejects.toThrow();
    await expect(
      asWorker(A(), (tx) => tx.$executeRaw`DELETE FROM social_metrics`),
    ).rejects.toThrow();
  });
});
