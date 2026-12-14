/* eslint-disable @typescript-eslint/no-explicit-any */
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { execFileSync } from 'node:child_process';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';
import { pickDateTime } from '../ui-controls';

/**
 * Studio calendar and queue (task 3.7b) end to end against the REAL stack: Keycloak sign-in, the web server
 * actions, the 3.6 publishing API, the real worker publishing to the compose mock provider (TEST MODE), Postgres.
 *
 * Arrange (API, as the real users): a brand in a daylight-saving zone (Europe/Berlin), mock-provider accounts
 * connected through the real OAuth flow, posts approved through the 3.3 content approval flow (author, then QA lead,
 * then marketing manager). Act: only through the UI. Assert: what the page shows AND what the API/worker did.
 * Time travel is the same as the 3.6 acceptance suite: a job's `run_at` is moved into the past in SQL.
 */
const ISSUER = process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/plan';
const API = process.env.API_URL ?? 'http://localhost:4000';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const MOCK = `http://localhost:${process.env.MOCK_SOCIAL_PORT ?? '4900'}`;
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const PASSWORD = 'Passw0rd!';
const WEB_CLIENT = 'plan-web';
const WEB_CLIENT_SECRET = process.env.OIDC_CLIENT_SECRET ?? 'plan-web-dev-secret';
const OWNER = 'ownerA@orga.test';
// dedicated seeded users (packages/database/src/seed-data.ts, Keycloak realm): Team Lead, Marketing Manager, Publisher
const QA_LEAD = 'qaA@orga.test';
const MARKETING = 'marketingA@orga.test';
const PUBLISHER = 'publisherA@orga.test';
const MARK = Date.now().toString(36);

test.describe.configure({ mode: 'serial' });

// ---- helpers ----------------------------------------------------------------------------------------------------

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
function psql(statement: string): string {
  return execFileSync(
    'docker',
    [
      'exec',
      POSTGRES_CONTAINER,
      'psql',
      '-U',
      'postgres',
      '-d',
      'plan',
      '-At',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      statement,
    ],
    { stdio: 'pipe' },
  )
    .toString()
    .trim();
}
async function json<T = any>(res: Response): Promise<T> {
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`HTTP ${res.status} ${res.url}: ${text.slice(0, 300)}`);
  }
}

async function accessToken(username: string): Promise<string> {
  const res = await fetch(`${ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: WEB_CLIENT,
      client_secret: WEB_CLIENT_SECRET,
      username,
      password: PASSWORD,
      scope: 'openid email profile',
    }),
  });
  const body = await json<{ access_token?: string; error_description?: string }>(res);
  expect(
    body.access_token,
    `token for ${username}: ${body.error_description ?? res.status}`,
  ).toBeTruthy();
  return body.access_token as string;
}

interface Api {
  get(path: string): Promise<{ status: number; body: any }>;
  post(path: string, body?: unknown): Promise<{ status: number; body: any }>;
  patch(path: string, body?: unknown): Promise<{ status: number; body: any }>;
}
async function apiAs(username: string, orgId: string): Promise<Api> {
  const token = await accessToken(username);
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${API}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        'x-org-id': orgId,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  };
  return {
    get: (p) => call('GET', p),
    post: (p, b) => call('POST', p, b),
    patch: (p, b) => call('PATCH', p, b),
  };
}
const ok = (r: { status: number; body: any }, status = 200) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};

const mock = {
  script: (outcomes: string[]) =>
    fetch(`${MOCK}/__control/script`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outcomes }),
    }),
  reset: () => fetch(`${MOCK}/__control/reset`, { method: 'POST' }),
  metrics: (values: { impressions: number; likes: number }) =>
    fetch(`${MOCK}/__control/metrics`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(values),
    }),
};

// ---- fixtures ---------------------------------------------------------------------------------------------------

let owner: Api;
let brandId = '';
let accountId = '';
let seq = 0;

async function connectAccount(): Promise<string> {
  const start = ok(
    await owner.post('/social/accounts/connect', {
      provider: 'mock',
      loginHint: `e2e-${MARK}-${++seq}`,
    }),
    201,
  );
  expect(start.testMode).toBe(true);
  const redirect = await fetch(start.authorizationUrl, { redirect: 'manual' });
  const loc = new URL(redirect.headers.get('location') ?? '');
  const acct = ok(
    await owner.post('/social/accounts/callback', {
      code: loc.searchParams.get('code'),
      state: loc.searchParams.get('state'),
    }),
  );
  ok(await owner.patch(`/social/accounts/${acct.id}`, { expectedVersion: acct.version, brandId }));
  return acct.id as string;
}

interface ApprovedPost {
  id: string;
  title: string;
  versionId: string;
  revision: number;
}
/** A post authored by the owner and approved by QA then marketing, as the content approval flow requires. */
async function approvedPost(label: string, accounts = [accountId]): Promise<ApprovedPost> {
  const title = `Pub ${MARK} ${label}`;
  const created = ok(
    await owner.post('/content/posts', {
      brandId,
      title,
      caption: `Caption for ${label}`,
      variants: accounts.map((socialAccountId) => ({ socialAccountId })),
    }),
    201,
  );
  return approve(created.id, title);
}
/** Submits the post and has QA then marketing approve it. */
async function approve(postId: string, title: string): Promise<ApprovedPost> {
  const created = { id: postId };
  const submitted = ok(await owner.post(`/content/posts/${created.id}/submit`, {}));
  const requests = ok(await owner.get(`/content/posts/${created.id}/approvals`));
  const requestId = requests.items[0].requestId as string;
  for (const as of [qa, marketing]) {
    ok(
      await as.post(`/approvals/requests/${requestId}/decisions`, {
        decision: 'approve',
        resourceRevision: submitted.revision,
      }),
    );
  }
  const post = ok(await owner.get(`/content/posts/${created.id}`));
  expect(post.status).toBe('approved');
  return { id: post.id, title, versionId: post.approvedVersionId, revision: post.revision };
}

let qa: Api;
let marketing: Api;
let publisher: Api;
let publisherMembershipId = '';

/** Schedules through the API (a future time) and returns the job id. */
async function scheduledJob(post: ApprovedPost, localTime = '2030-06-01T10:00'): Promise<string> {
  const s = ok(
    await publisher.post(`/publishing/posts/${post.id}/schedules`, {
      versionId: post.versionId,
      expectedRevision: post.revision,
      localTime,
    }),
    201,
  );
  return s.jobs[0].id as string;
}
// a job already published by the worker (it can pick up a due retry first) is final: leave it alone
const makeDue = (jobId: string) =>
  psql(`
    UPDATE publishing_jobs SET run_at = now() - interval '1 second' WHERE id = ${q(jobId)} AND status <> 'published';
    UPDATE social_publish_attempts SET retry_after = now() - interval '1 second'
     WHERE idempotency_key LIKE ${q(`pj:${jobId}:%`)} AND status = 'retryable'`);
const sends = async (jobId: string) => {
  const state = (await (await fetch(`${MOCK}/__control/state`)).json()) as {
    creations: Record<string, number>;
  };
  return Object.entries(state.creations)
    .filter(([k]) => k.startsWith(`pj:${jobId}:`))
    .reduce((n, [, c]) => n + c, 0);
};
const jobOf = async (id: string) => ok(await owner.get(`/publishing/jobs/${id}`));
// the manual "not published" resolution is recorded in the job history as a move to retry_wait (the status itself is
// transient: the resend is due at once and the worker may already have run it)
const resolvedForResend = async (id: string) =>
  (
    (await jobOf(id)).events as { kind: string; toStatus: string | null; code: string | null }[]
  ).some(
    (e) =>
      e.kind === 'resolved' &&
      e.toStatus === 'retry_wait' &&
      e.code === 'manually_resolved_not_published',
  );
const statusOf = async (id: string) => (await jobOf(id)).status as string;

test.beforeAll(async () => {
  const orgId = psql(
    `SELECT m.organization_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(OWNER)}) LIMIT 1`,
  );
  owner = await apiAs(OWNER, orgId);
  qa = await apiAs(QA_LEAD, orgId);
  marketing = await apiAs(MARKETING, orgId);
  publisher = await apiAs(PUBLISHER, orgId);
  await mock.reset();
  const brand = ok(
    await owner.post('/brands', { name: `Pub brand ${MARK}`, timezone: 'Europe/Berlin' }),
    201,
  );
  brandId = brand.id;
  const members = ok(await owner.get('/members?limit=100'));
  publisherMembershipId = members.items.find(
    (m: any) => String(m.email).toLowerCase() === PUBLISHER.toLowerCase(),
  ).id;
  ok(await owner.post(`/brands/${brandId}/members`, { membershipId: publisherMembershipId }), 201);
  accountId = await connectAccount();
});

let publisherSuspended = false;

test.afterAll(async () => {
  // a failure between suspend and reactivate must not leave the seeded publisher suspended for later specs
  if (publisherSuspended) {
    ok(await owner.post(`/members/${publisherMembershipId}/reactivate`, {}), 200);
    publisherSuspended = false;
  }
  try {
    await mock.reset();
  } catch {
    /* stack already down */
  }
});

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await ready(page);
  await page.getByRole('button', { name: /Continue with SSO/ }).click();
  await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill(email);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(/\/dashboard$/);
}
async function session(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await signIn(page, OWNER);
  return { context, page };
}
const rowOf = (page: Page, title: string) =>
  page.getByTestId('queue-row').filter({ hasText: title });

// ---- calendar: schedule, daylight saving, reschedule, cancel ----------------------------------------------------

test('calendar: schedule across a skipped hour, reschedule into a repeated hour, then cancel', async ({
  browser,
}) => {
  const post = await approvedPost('calendar');
  const { context, page } = await session(browser);

  // spring forward in Berlin: 2030-03-31 02:00 -> 03:00, so 02:30 does not exist
  await page.goto('/studio/calendar?view=week&date=2030-03-31');
  await ready(page);
  await page.getByRole('button', { name: 'Schedule a post' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: /^Post/ }).click();
  await page.getByRole('option', { name: post.title }).click();
  await pickDateTime(dialog.getByLabel(/^Local time/), '2030-03-31T02:30');
  await dialog.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(dialog.getByTestId('time-nonexistent')).toContainText(
    'does not exist in Europe/Berlin',
  );
  await dialog.getByRole('button', { name: 'Use 2030-03-31 03:00' }).click();
  await dialog.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(dialog).toBeHidden();
  const chip = page.getByTestId('calendar-chip').filter({ hasText: post.title });
  await expect(chip).toContainText('03:00');
  await expect(chip).toContainText('Europe/Berlin (UTC+02:00)');

  // the API agrees: the stored instant is 01:00 UTC and one job per account exists
  const schedules = ok(
    await owner.get(
      '/publishing/schedules?from=2030-03-30T00:00:00.000Z&to=2030-04-01T00:00:00.000Z',
    ),
  );
  const stored = schedules.items.find((s: any) => s.postId === post.id);
  expect(stored).toMatchObject({
    scheduledAt: '2030-03-31T01:00:00.000Z',
    localTime: '2030-03-31T03:00',
    timeZone: 'Europe/Berlin',
    testMode: true,
  });
  expect(stored.jobs).toHaveLength(1);

  // fall back: 2030-10-27 03:00 -> 02:00, so 02:30 happens twice; the person chooses
  await chip.click();
  const detail = page.getByRole('dialog');
  await pickDateTime(detail.getByLabel(/^Local time/), '2030-10-27T02:30');
  await detail.getByRole('button', { name: 'Reschedule', exact: true }).click();
  await expect(detail.getByTestId('time-ambiguous')).toContainText('happens twice');
  await expect(detail.getByRole('button', { name: 'Reschedule', exact: true })).toBeDisabled();
  await detail.getByLabel('The later one (UTC+01:00)').check();
  await detail.getByRole('button', { name: 'Reschedule', exact: true }).click();
  await expect(detail).toBeHidden();
  await page.goto('/studio/calendar?view=week&date=2030-10-27');
  await ready(page);
  const moved = page.getByTestId('calendar-chip').filter({ hasText: post.title });
  await expect(moved).toContainText('02:30');
  await expect(moved).toContainText('UTC+01:00');
  const after = ok(await owner.get(`/publishing/schedules/${stored.id}`));
  expect(after).toMatchObject({ scheduledAt: '2030-10-27T01:30:00.000Z', utcOffset: '+01:00' });

  // cancel: nothing is left on the calendar and the job is cancelled
  await moved.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel schedule' }).click();
  await expect(page.getByTestId('calendar-chip').filter({ hasText: post.title })).toHaveCount(0);
  expect((await jobOf(stored.jobs[0].id)).status).toBe('cancelled');

  // the status filter (with the brand filter) finds the cancelled schedule again, server side
  await page.getByRole('combobox', { name: 'Filter by status' }).click();
  await page.getByRole('option', { name: 'Cancelled' }).click();
  await expect(page).toHaveURL(/status=cancelled/);
  await expect(page.getByTestId('calendar-chip').filter({ hasText: post.title })).toHaveCount(1);
  await expect(page.getByTestId('calendar-chip').filter({ hasText: post.title })).toContainText(
    'Cancelled',
  );
  await page.getByRole('combobox', { name: 'Filter by brand' }).click();
  await page.getByRole('option', { name: `Pub brand ${MARK}` }).click();
  await expect(page).toHaveURL(/status=cancelled/);
  await expect(page).toHaveURL(new RegExp(`brand=${brandId}`));
  await expect(page.getByTestId('calendar-chip').filter({ hasText: post.title })).toHaveCount(1);
  await page.getByRole('combobox', { name: 'Filter by status' }).click();
  await page.getByRole('option', { name: 'Scheduled' }).click();
  await expect(page.getByTestId('calendar-chip').filter({ hasText: post.title })).toHaveCount(0);
  await context.close();
});

// ---- queue: retry, 409 reconcile first, lookup, resolve ---------------------------------------------------------

test('queue: a failed job is retried from the UI and the worker publishes it', async ({
  browser,
}) => {
  const post = await approvedPost('retry');
  const jobId = await scheduledJob(post);
  await mock.script(['invalid']);
  makeDue(jobId);
  await expect.poll(() => statusOf(jobId)).toBe('failed');

  const { context, page } = await session(browser);
  await page.goto('/studio/queue?status=failed');
  await ready(page);
  const row = rowOf(page, post.title);
  await expect(row).toContainText('Failed');
  await expect(row).toContainText('invalid_content');
  await expect(row).toContainText('TEST MODE');
  await expect(page.getByTestId('test-mode-banner')).toBeVisible();
  await row.getByRole('button', { name: 'Retry' }).click();
  await expect.poll(() => statusOf(jobId)).toBe('published');
  await page.goto('/studio/queue');
  await ready(page);
  await expect(rowOf(page, post.title)).toContainText('Published');
  await context.close();
});

test('queue: an uncertain send resolved as not published, a failed recheck, then Retry reuses the key and publishes once', async ({
  browser,
}) => {
  const post = await approvedPost('uncertain-recheck');
  const jobId = await scheduledJob(post);
  await mock.script(['uncertain_lost']);
  makeDue(jobId);
  await expect.poll(() => statusOf(jobId)).toBe('reconciliation_required');
  // the scheduler is suspended through the real API (the seeded org-scope grant cannot be revoked there) BEFORE the
  // resolution, so the worker's recheck of the resent job (which can run right after Save) finds no active member
  // who may publish and refuses the resend
  ok(await owner.post(`/members/${publisherMembershipId}/suspend`, {}), 200);
  publisherSuspended = true; // afterAll reactivates the seeded publisher if this test stops midway

  const { context, page } = await session(browser);
  await page.goto('/studio/queue?status=reconciliation_required');
  await ready(page);
  await rowOf(page, post.title).getByRole('button', { name: 'Resolve' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('It was not published').check();
  await dialog.getByLabel(/^Note/).fill('nothing on the account');
  await dialog.getByRole('button', { name: 'Save resolution' }).click();
  await expect(dialog).toBeHidden();

  makeDue(jobId);
  await expect.poll(() => statusOf(jobId)).toBe('failed');
  expect((await jobOf(jobId)).lastErrorCode).toBe('scheduler_not_authorized');
  // the lost send never reached the provider and the refused recheck sent nothing
  expect(await sends(jobId)).toBe(0);

  // the member is reactivated through the API, then the person retries from the queue
  ok(await owner.post(`/members/${publisherMembershipId}/reactivate`, {}), 200);
  publisherSuspended = false;
  await page.goto('/studio/queue?status=failed');
  await ready(page);
  const row = rowOf(page, post.title);
  await expect(row).toContainText('scheduler_not_authorized');
  await row.getByRole('button', { name: 'Retry' }).click();
  await expect.poll(() => statusOf(jobId)).toBe('published');
  // the same idempotency key was reused: the provider holds exactly one post for this job
  expect(await sends(jobId)).toBe(1);
  await context.close();
});

test('queue: resolving an uncertain send as published records the provider id', async ({
  browser,
}) => {
  const post = await approvedPost('resolve-published');
  const jobId = await scheduledJob(post);
  await mock.script(['uncertain_applied']);
  makeDue(jobId);
  await expect.poll(() => statusOf(jobId)).toBe('reconciliation_required');

  const { context, page } = await session(browser);
  await page.goto('/studio/queue?status=reconciliation_required');
  await ready(page);
  await rowOf(page, post.title).getByRole('button', { name: 'Resolve' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('It was published').check();
  const save = dialog.getByRole('button', { name: 'Save resolution' });
  await expect(save).toBeDisabled();
  await dialog.getByLabel(/^Provider post id/).fill(`checked-${MARK}`);
  await dialog.getByLabel(/^Link to the post/).fill('https://mock.invalid/p/checked');
  await save.click();
  await expect(dialog).toBeHidden();
  const d = await jobOf(jobId);
  expect(d).toMatchObject({ status: 'published', providerPostId: `checked-${MARK}` });
  await expect(rowOf(page, post.title)).toHaveCount(0); // it left the reconciliation filter
  await context.close();
});

test('queue: resolving as not published resends under the same key and the worker publishes once', async ({
  browser,
}) => {
  const post = await approvedPost('resolve-not-published');
  const jobId = await scheduledJob(post);
  await mock.script(['uncertain_lost']);
  makeDue(jobId);
  await expect.poll(() => statusOf(jobId)).toBe('reconciliation_required');

  const { context, page } = await session(browser);
  await page.goto('/studio/queue?status=reconciliation_required');
  await ready(page);
  await rowOf(page, post.title).getByRole('button', { name: 'Resolve' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('It was not published').check();
  await dialog.getByLabel(/^Note/).fill('nothing on the account');
  await dialog.getByRole('button', { name: 'Save resolution' }).click();
  await expect(dialog).toBeHidden();
  makeDue(jobId);
  await expect.poll(() => statusOf(jobId)).toBe('published');
  expect(await resolvedForResend(jobId)).toBe(true);
  expect(await sends(jobId)).toBe(1);
  await context.close();
});

test('queue: a pending job can be cancelled, its history is readable and the 409 of a stale action is shown', async ({
  browser,
}) => {
  const post = await approvedPost('cancel-job');
  const jobId = await scheduledJob(post);
  const { context, page } = await session(browser);
  await page.goto('/studio/queue?status=scheduled');
  await ready(page);
  const row = rowOf(page, post.title);
  await row.getByRole('button', { name: 'History' }).click();
  await expect(page.getByTestId('job-events')).toContainText('Scheduled');
  await page
    .getByRole('dialog')
    .locator('button.btn:not(.btn-icon)')
    .filter({ hasText: 'Close' })
    .click();
  // somebody else cancels first: this tab's Cancel is stale and the page says so
  const cur = await jobOf(jobId);
  ok(await owner.post(`/publishing/jobs/${jobId}/cancel`, { expectedVersion: cur.version }));
  await row.getByRole('button', { name: 'Cancel', exact: true }).click();
  // cancelling asks first; declining leaves the job alone
  const confirmDialog = page.getByRole('dialog');
  await expect(confirmDialog).toContainText(`Cancel the job for "${post.title}"?`);
  await confirmDialog.getByRole('button', { name: 'Keep it' }).click();
  await expect(confirmDialog).toBeHidden();
  await row.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel job' }).click();
  await expect(
    page.getByText(/Someone else changed this|changed state in the meantime/).first(),
  ).toBeVisible();
  expect(await statusOf(jobId)).toBe('cancelled');
  await context.close();
});

// ---- analytics: real provider readings pulled by the worker -----------------------------------------------------

test('analytics: after a mock publish the worker pulls the provider readings and the page shows them', async ({
  browser,
}) => {
  await mock.metrics({ impressions: 4321, likes: 87 });
  const post = await approvedPost('analytics');
  const jobId = await scheduledJob(post);
  makeDue(jobId);
  await expect.poll(() => statusOf(jobId)).toBe('published');

  const { context, page } = await session(browser);
  const row = page.getByTestId('analytics-row').filter({ hasText: post.title });
  // the metrics job runs on its own schedule; reload until the stored readings reach the page
  await expect(async () => {
    await page.goto(`/studio/analytics?groupBy=content&brand=${brandId}`);
    await ready(page);
    await expect(row).toContainText('impressions: 4,321', { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await expect(row).toContainText('likes: 87');

  // the same readings grouped by platform, brand and account (more than the old 200-job cap cannot hide any)
  for (const [group, label] of [
    ['platform', 'mock'],
    ['brand', `Pub brand ${MARK}`],
    ['account', 'Mock'],
  ] as const) {
    await page.goto(`/studio/analytics?groupBy=${group}&brand=${brandId}`);
    await ready(page);
    const grouped = page.getByTestId('analytics-row').filter({ hasText: label }).first();
    await expect(grouped).toContainText('impressions');
  }
  await page.goto(`/studio/analytics?groupBy=campaign&brand=${brandId}`);
  await ready(page);
  await expect(page.getByTestId('analytics-row').first()).toContainText('No campaign');
  const api = ok(await owner.get(`/social/metrics?accountId=${accountId}`));
  expect(api.items.find((i: any) => i.metric === 'impressions' && i.value === 4321)).toBeTruthy();
  await context.close();
});

// ---- the failure alert's link opens that job -------------------------------------------------------------------

test('queue: the failure alert link (?job=) shows that job highlighted even when the filter or page would hide it', async ({
  browser,
}) => {
  const post = await approvedPost('alert-link');
  const jobId = await scheduledJob(post);
  await mock.script(['invalid']);
  makeDue(jobId);
  await expect.poll(() => statusOf(jobId)).toBe('failed');

  const { context, page } = await session(browser);
  // exactly the link the worker puts in the alert
  await page.goto(`/studio/queue?job=${jobId}`);
  await ready(page);
  const focused = page.locator('[data-testid="queue-row"][data-focused="true"]');
  await expect(focused).toHaveCount(1);
  await expect(focused).toContainText(post.title);
  await expect(focused).toContainText('invalid_content');
  await expect(focused).toBeInViewport();
  // a filter that excludes it (as a later page would): the linked job is still fetched and shown first
  await page.goto(`/studio/queue?status=scheduled&job=${jobId}`);
  await ready(page);
  await expect(page.getByTestId('queue-row').first()).toHaveAttribute('data-focused', 'true');
  await expect(page.getByTestId('queue-row').first()).toContainText(post.title);
  await expect(focused.getByRole('button', { name: 'Retry' })).toBeVisible();
  await expectNoSeriousA11yViolations(page);
  await context.close();
});

// ---- a new revision after a partial publish never posts twice where it is live ---------------------------------

test('partial publish: the fixed revision skips the account that already published, the editor marks it, reposting needs a confirmation', async ({
  browser,
}) => {
  const second = await connectAccount();
  const post = await approvedPost('partial', [accountId, second]);
  const s = ok(
    await publisher.post(`/publishing/posts/${post.id}/schedules`, {
      versionId: post.versionId,
      expectedRevision: post.revision,
      localTime: '2030-06-02T10:00',
    }),
    201,
  );
  const jobOn = (account: string) =>
    (s.jobs as { id: string; socialAccountId: string }[]).find(
      (j) => j.socialAccountId === account,
    )!.id;
  // the first account publishes, the second fails: the post settles as failed
  await mock.script(['success']);
  makeDue(jobOn(accountId));
  await expect.poll(() => statusOf(jobOn(accountId))).toBe('published');
  await mock.script(['invalid']);
  makeDue(jobOn(second));
  await expect.poll(() => statusOf(jobOn(second))).toBe('failed');
  await expect
    .poll(async () => ok(await owner.get(`/content/posts/${post.id}`)).status)
    .toBe('failed');

  // the author fixes the caption (new revision) and it is approved again
  const current = ok(await owner.get(`/content/posts/${post.id}`));
  ok(
    await owner.patch(`/content/posts/${post.id}`, {
      expectedVersion: current.version,
      caption: 'Fixed caption',
    }),
  );
  const fixed = await approve(post.id, post.title);
  expect(fixed.revision).toBe(post.revision + 1);

  const { context, page } = await session(browser);
  // the editor marks the account the post is already live on
  await page.goto(`/studio/content/${post.id}`);
  await ready(page);
  await expect(page.getByTestId('target-published')).toHaveCount(1);
  await expect(page.getByTestId('target-published')).toHaveText('Already published');

  // the schedule dialog leaves it out by default and asks for a confirmation to include it
  await page.goto('/studio/calendar?view=week&date=2030-06-03');
  await ready(page);
  await page.getByRole('button', { name: 'Schedule a post' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: /^Post/ }).click();
  await page.getByRole('option', { name: post.title }).click();
  const live = dialog.getByRole('checkbox', { name: /\(already published\)$/ });
  await expect(live).toHaveCount(1);
  await expect(live).not.toBeChecked();
  // the @plan/ui checkbox draws its box over the input: click the label, as a person does
  await dialog.getByText(/\(already published\)$/).click();
  await expect(live).toBeChecked();
  await expect(dialog.getByTestId('republish-confirm')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Schedule', exact: true })).toBeDisabled();
  await dialog.getByText(/\(already published\)$/).click();
  await expect(live).not.toBeChecked();
  await expect(dialog.getByTestId('republish-confirm')).toHaveCount(0);
  await pickDateTime(dialog.getByLabel(/^Local time/), '2030-06-03T10:00');
  await dialog.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(dialog).toBeHidden();

  // only the account that missed out got a job for the new revision
  const jobs = ok(await owner.get(`/publishing/jobs?postId=${post.id}&limit=50`));
  const fresh = jobs.items.filter((j: any) => j.revision === fixed.revision);
  expect(fresh.map((j: any) => j.socialAccountId)).toEqual([second]);
  // the API refuses naming the live account without the explicit confirmation
  const refused = await publisher.post(`/publishing/posts/${post.id}/schedules`, {
    versionId: fixed.versionId,
    expectedRevision: fixed.revision,
    localTime: '2030-06-04T10:00',
    accountIds: [accountId],
  });
  expect(refused.status).toBe(409);
  expect(refused.body.error.code).toBe('PUBLISHING_ALREADY_PUBLISHED');
  await context.close();
});
