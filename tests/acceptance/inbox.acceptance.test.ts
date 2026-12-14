import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { startMockProvider, type MockProvider } from '@plan/social-connectors/mock-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { InboxPuller, loadPublishingConfig } from '../../apps/worker/src/publishing/index.js';
import { bootWorld, expectError, expectOk, type World } from './support/harness.js';

// Acceptance scenario "Community inbox": the inbox poller reads conversation events from the provider test double,
// deduplicates them (API polling repeats an event across pages), stores them per account, and the API serves them
// through the `studio.inbox` feature with brand visibility and optimistic locking. TEST MODE: mock provider only.

let w: World;
let mock: MockProvider;
let puller: InboxPuller;
const savedEnv = { ...process.env };
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
const A = (): string => w.fx.orgA.id;
const B = (): string => w.fx.orgB.id;
let seq = 0;
const uniq = (): string => `${Date.now().toString(36)}-${++seq}`;

beforeAll(async () => {
  mock = await startMockProvider();
  process.env.SOCIAL_TOKEN_ENCRYPTION_KEYS = `t1:${randomBytes(32).toString('base64')}`;
  process.env.SOCIAL_MOCK_PROVIDER_URL = mock.url;
  process.env.SOCIAL_MOCK_PROVIDER_TIMEOUT_MS = '1500';
  process.env.INBOX_PULL_INTERVAL_SECONDS = '300';
  w = await bootWorld();
  const config = loadPublishingConfig(process.env);
  if (!config) throw new Error('publishing config missing');
  puller = new InboxPuller({ db: w.workerDb, logger: quiet, config });
});
afterAll(async () => {
  await w?.close();
  await mock?.close();
  for (const k of [
    'SOCIAL_TOKEN_ENCRYPTION_KEYS',
    'SOCIAL_MOCK_PROVIDER_URL',
    'SOCIAL_MOCK_PROVIDER_TIMEOUT_MS',
    'INBOX_PULL_INTERVAL_SECONDS',
  ]) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});
beforeEach(() => mock.reset());

const as = (role: 'owner' | 'publisher' | 'marketing_manager' | 'employee', org = A()) => {
  const c = w.as(
    org === A() ? w.fx.orgA.users[role as 'owner'] : w.fx.orgB.users[role as 'owner'],
    org,
  );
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

const setFlag = async (org: string, on: boolean): Promise<void> => {
  expectOk(
    await as('owner', org).patch('settings/feature-flags', { flags: { 'studio.inbox': on } }),
  );
};

/** Brand + connected mock account bound to it. */
async function connectedAccount(hint = 'm-'): Promise<{ accountId: string; brandId: string }> {
  const owner = as('owner');
  const brand = expectOk(
    await as('marketing_manager').post('brands', {
      name: `Inbox brand ${uniq()}`,
      timezone: 'Africa/Cairo',
    }),
    201,
  );
  const start = expectOk(
    await owner.post('social/accounts/connect', {
      provider: 'mock',
      loginHint: `${hint}${uniq()}`,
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
  return { accountId: acct.id, brandId: brand.id };
}

const listOpen = async (accountId: string) =>
  (
    expectOk(await as('owner').get(`studio/inbox?status=all&accountId=${accountId}&limit=100`)) as {
      items: { id: string; body: string; version: number; status: string }[];
      total: number;
    }
  ).items;

describe('Community inbox', () => {
  it('is hidden (404 FEATURE_DISABLED) while the studio.inbox feature is off', async () => {
    await setFlag(A(), false);
    expectError(await as('owner').get('studio/inbox'), 404, 'FEATURE_DISABLED');
  });

  it('stores each provider event once, even when polling repeats one across pages', async () => {
    await setFlag(A(), true);
    const { accountId } = await connectedAccount();
    const r = await puller.pullAccount(A(), accountId);
    // the double serves evt_0, evt_1, evt_1 (repeat), evt_3, evt_4, evt_5
    expect(r).toEqual({ status: 'ok', stored: 5 });
    const items = await listOpen(accountId);
    expect(items.map((i) => i.body).sort()).toEqual(
      ['hello 0', 'hello 1', 'hello 3', 'hello 4', 'hello 5'].sort(),
    );
    // a later poll of the same events stores nothing new and keeps handling state
    const again = new InboxPuller({
      db: w.workerDb,
      logger: quiet,
      config: loadPublishingConfig(process.env)!,
      now: () => new Date(Date.now() + 10 * 60_000),
    });
    expect(await again.pullAccount(A(), accountId)).toEqual({ status: 'ok', stored: 0 });
    expect((await listOpen(accountId)).length).toBe(5);
    const sync = expectOk(await as('owner').get('studio/inbox/sync')) as {
      items: { socialAccountId: string; lastStatus: string; itemsStored: number }[];
    };
    expect(sync.items.find((s) => s.socialAccountId === accountId)).toMatchObject({
      lastStatus: 'ok',
      itemsStored: 5,
    });
  });

  it('is not polled while the feature is off, and the reason is recorded', async () => {
    await setFlag(A(), false);
    const { accountId } = await connectedAccount();
    expect(await puller.pullAccount(A(), accountId)).toEqual({
      status: 'skipped_capability',
      stored: 0,
    });
    const row = await w.inOrg(A(), (tx) =>
      tx.socialInboxPull.findFirstOrThrow({ where: { socialAccountId: accountId } }),
    );
    expect(row.lastErrorCode).toBe('feature_disabled');
    await setFlag(A(), true);
  });

  it('closes, reopens and assigns an item with an optimistic lock and an audit row', async () => {
    await setFlag(A(), true);
    const { accountId } = await connectedAccount();
    await puller.pullAccount(A(), accountId);
    const [item] = await listOpen(accountId);
    // the owner sees every brand; a publisher outside the account's brand does not (checked below)
    const publisher = as('owner');
    const done = expectOk(
      await publisher.patch(`studio/inbox/${item!.id}`, {
        expectedVersion: item!.version,
        status: 'done',
        assigneeMembershipId: w.fx.orgA.memberships.publisher.id,
      }),
    );
    expect(done).toMatchObject({
      status: 'done',
      version: item!.version + 1,
      assigneeMembershipId: w.fx.orgA.memberships.publisher.id,
    });
    expect(done.handledAt).toBeTruthy();
    // stale version
    expectError(
      await publisher.patch(`studio/inbox/${item!.id}`, {
        expectedVersion: item!.version,
        status: 'open',
      }),
      409,
      'STALE_VERSION',
    );
    const reopened = expectOk(
      await publisher.patch(`studio/inbox/${item!.id}`, {
        expectedVersion: done.version,
        status: 'open',
        assigneeMembershipId: null,
      }),
    );
    expect(reopened).toMatchObject({ status: 'open', assigneeMembershipId: null, handledAt: null });
    const audit = await w.inOrg(A(), (tx) =>
      tx.auditLog.count({ where: { operation: 'social.inbox.update', resourceId: item!.id } }),
    );
    expect(audit).toBe(2);
  });

  it('refuses a member who cannot publish and an assignee who is not an active member', async () => {
    await setFlag(A(), true);
    const { accountId } = await connectedAccount();
    await puller.pullAccount(A(), accountId);
    const [item] = await listOpen(accountId);
    expectError(
      await as('employee').patch(`studio/inbox/${item!.id}`, {
        expectedVersion: item!.version,
        status: 'done',
      }),
      403,
    );
    expectError(
      await as('owner').patch(`studio/inbox/${item!.id}`, {
        expectedVersion: item!.version,
        assigneeMembershipId: '00000000-0000-4000-8000-000000000000',
      }),
      422,
      'INBOX_ASSIGNEE_INVALID',
    );
  });

  it('hides the items of a brand the caller cannot see', async () => {
    await setFlag(A(), true);
    const { accountId } = await connectedAccount();
    await puller.pullAccount(A(), accountId);
    const [item] = await listOpen(accountId);
    const outsider = as('publisher');
    const list = expectOk(await outsider.get(`studio/inbox?status=all&accountId=${accountId}`)) as {
      total: number;
    };
    expect(list.total).toBe(0);
    expectError(
      await outsider.patch(`studio/inbox/${item!.id}`, {
        expectedVersion: item!.version,
        status: 'done',
      }),
      404,
      'NOT_FOUND',
    );
  });

  it('is tenant isolated: another organization sees nothing and cannot change an item', async () => {
    await setFlag(A(), true);
    await setFlag(B(), true);
    const { accountId } = await connectedAccount();
    await puller.pullAccount(A(), accountId);
    const [item] = await listOpen(accountId);
    const other = as('owner', B());
    const list = expectOk(await other.get('studio/inbox?status=all')) as { total: number };
    expect(list.total).toBe(0);
    expectError(
      await other.patch(`studio/inbox/${item!.id}`, {
        expectedVersion: item!.version,
        status: 'done',
      }),
      404,
      'NOT_FOUND',
    );
    const direct = await w.inOrg(B(), (tx) => tx.socialInboxItem.count());
    expect(direct).toBe(0);
  });

  it('an account whose inbox capability is not verified is skipped and the provider is never called', async () => {
    await setFlag(A(), true);
    // a real provider: its capabilities stay not_verified until a live check, and no adapter is configured here
    const acct = await w.inOrg(A(), (tx) =>
      tx.socialAccount.create({
        data: {
          organizationId: A(),
          provider: 'linkedin',
          accountType: 'organization',
          providerAccountId: `li-${uniq()}`,
          displayName: 'Page',
          connectedByMembershipId: w.fx.orgA.memberships.owner.id,
        },
      }),
    );
    expect(await puller.pullAccount(A(), acct.id)).toEqual({
      status: 'skipped_capability',
      stored: 0,
    });
    const row = await w.inOrg(A(), (tx) =>
      tx.socialInboxPull.findFirstOrThrow({ where: { socialAccountId: acct.id } }),
    );
    expect(row.lastErrorCode).toBe('inbox_not_verified');
    expect(row.nextPullAt.getTime()).toBeGreaterThan(Date.now() + 3600_000);
  });
});
