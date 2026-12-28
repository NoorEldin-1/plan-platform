/* eslint-disable @typescript-eslint/no-explicit-any */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { settleAnimations } from '../axe-settle';
import { pickDateTime } from '../ui-controls';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';

/**
 * Phase 3 gate: the social demo, end to end through the UI against the REAL stack (Keycloak sign-in, web server
 * actions, the content approval engine, the 3.6 publishing API, the real worker publishing to the compose mock
 * provider, Postgres).
 *
 *   create a post -> submit -> QA lead and marketing manager approve (the real approval steps) -> schedule on the
 *   calendar -> the worker publishes to the mock provider -> a failed attempt is recovered with Retry -> an uncertain
 *   attempt is looked up (inconclusive), then resolved by hand -> the provider holds exactly one post per account.
 *
 * TEST MODE: every account is a mock-provider test account and every screen of the demo must say so.
 *
 * Arrange (API, as the real users): a brand and three mock accounts connected through the real OAuth flow, each with
 * its own login, so the mock's per-account scripted outcomes are never consumed by another spec. The main path runs
 * in English on a desktop and in Arabic on a phone. The only time travel is moving a job's `run_at` into the past.
 */
const API = process.env.API_URL ?? 'http://localhost:4000';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const ISSUER = process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/plan';
const MOCK = `http://localhost:${process.env.MOCK_SOCIAL_PORT ?? '4900'}`;
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const PASSWORD = 'Passw0rd!';
const WEB_CLIENT = 'plan-web';
const WEB_CLIENT_SECRET = process.env.OIDC_CLIENT_SECRET ?? 'plan-web-dev-secret';
const OWNER = 'ownerA@orga.test';
const QA_LEAD = 'qaA@orga.test';
const MARKETING = 'marketingA@orga.test';
const PUBLISHER = 'publisherA@orga.test';
const MARK = Date.now().toString(36);
const BRAND = `Demo brand ${MARK}`;
const LOGIN = { ok: `demo${MARK}ok`, fail: `demo${MARK}fail`, unsure: `demo${MARK}unsure` };
const NAME = {
  ok: `Mock ${LOGIN.ok}`,
  fail: `Mock ${LOGIN.fail}`,
  unsure: `Mock ${LOGIN.unsure}`,
};

test.describe.configure({ mode: 'serial' });

// ---- messages: the demo is driven by the same strings the user reads ---------------------------------------------

type Locale = 'en' | 'ar';
const MESSAGES: Record<Locale, any> = {
  en: JSON.parse(readFileSync(join(process.cwd(), 'apps/web/messages/en.json'), 'utf8')),
  ar: JSON.parse(readFileSync(join(process.cwd(), 'apps/web/messages/ar.json'), 'utf8')),
};
const msg = (locale: Locale, path: string): string => {
  const v = path.split('.').reduce((o: any, k) => o?.[k], MESSAGES[locale]);
  if (typeof v !== 'string') throw new Error(`missing message ${locale}:${path}`);
  return v;
};
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const startsWith = (s: string) => new RegExp(`^${esc(s)}`);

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

async function accessToken(username: string): Promise<string> {
  // direct access grants are enabled once by scripts/e2e-stack.mjs; specs never toggle the Keycloak client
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
  const body = (await res.json()) as { access_token?: string; error_description?: string };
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

const control = (path: string, body: unknown) =>
  fetch(`${MOCK}/__control/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
/** Scripts the next publish outcomes of ONE provider account (other specs' accounts are not affected). */
const script = (account: string, outcomes: string[]) => control('script', { outcomes, account });
/** Provider-side posts created for a job across every key it used. */
const sends = async (jobId: string) => {
  const state = (await (await fetch(`${MOCK}/__control/state`)).json()) as {
    creations: Record<string, number>;
  };
  return Object.entries(state.creations)
    .filter(([k]) => k.startsWith(`pj:${jobId}:`))
    .reduce((n, [, c]) => n + c, 0);
};
const makeDue = (jobId: string) =>
  psql(`UPDATE publishing_jobs SET run_at = now() - interval '1 second' WHERE id = ${q(jobId)}`);

let owner: Api;
let brandId = '';
const accountIds: Record<keyof typeof LOGIN, string> = { ok: '', fail: '', unsure: '' };

const jobOf = async (id: string) => ok(await owner.get(`/publishing/jobs/${id}`));
const statusOf = async (id: string) => (await jobOf(id)).status as string;

async function connectAccount(login: string): Promise<string> {
  const start = ok(
    await owner.post('/social/accounts/connect', { provider: 'mock', loginHint: login }),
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

test.beforeAll(async () => {
  const orgId = psql(
    `SELECT m.organization_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(OWNER)}) LIMIT 1`,
  );
  owner = await apiAs(OWNER, orgId);
  brandId = ok(await owner.post('/brands', { name: BRAND, timezone: 'Africa/Cairo' }), 201).id;
  const members = ok(await owner.get('/members?limit=100'));
  const publisher = members.items.find(
    (m: any) => String(m.email).toLowerCase() === PUBLISHER.toLowerCase(),
  );
  ok(await owner.post(`/brands/${brandId}/members`, { membershipId: publisher.id }), 201);
  for (const k of Object.keys(LOGIN) as (keyof typeof LOGIN)[])
    accountIds[k] = await connectAccount(LOGIN[k]);
});

test.afterAll(async () => {
  try {
    for (const login of Object.values(LOGIN)) await script(login, []);
  } catch {
    /* stack already down */
  }
});

// ---- browser sessions ---------------------------------------------------------------------------------------------

interface Opts {
  locale: Locale;
  mobile: boolean;
}
async function session(
  browser: Browser,
  email: string,
  o: Opts,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(
    o.mobile ? { viewport: { width: 375, height: 800 }, hasTouch: true } : {},
  );
  // the Keycloak page is driven by its English labels; the requested language applies afterwards
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await page.goto('/login');
  await ready(page);
  await page.getByRole('button', { name: /Continue with SSO/ }).click();
  await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill(email);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await seedPrefs(context, BASE, { locale: o.locale });
  return { context, page };
}

/** Every demo screen: language and direction, no horizontal overflow on a phone, axe clean. */
async function checkScreen(page: Page, o: Opts): Promise<void> {
  await expect(page.locator('html')).toHaveAttribute('dir', o.locale === 'ar' ? 'rtl' : 'ltr');
  if (o.mobile) {
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  }
  await settleAnimations(page);
  await expectNoSeriousA11yViolations(page);
}

async function pick(page: Page, label: string, option: string): Promise<void> {
  await page
    .getByRole('dialog')
    .getByRole('combobox', { name: startsWith(label) })
    .click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

/**
 * The main path through the UI: create -> submit -> approve (QA lead, then marketing manager) -> schedule. Returns the
 * jobs of the schedule by account.
 */
async function mainPath(
  browser: Browser,
  o: Opts,
  title: string,
  targets: (keyof typeof LOGIN)[],
  localTime: string,
): Promise<{ postUrl: string; jobs: Record<string, string> }> {
  const m = (p: string) => msg(o.locale, p);
  const { context, page } = await session(browser, OWNER, o);

  // 1. create the post
  await page.goto('/studio/content');
  await ready(page);
  await page
    .getByRole('button', { name: m('studioContent.list.new') })
    .first()
    .click();
  const dialog = page.getByRole('dialog');
  await pick(page, m('studioContent.common.brand'), BRAND);
  await dialog.getByLabel(startsWith(m('studioContent.common.title'))).fill(title);
  await dialog.getByRole('button', { name: m('studioContent.common.create') }).click();
  await page.waitForURL(/\/studio\/content\/[0-9a-f-]{36}$/);
  const postUrl = new URL(page.url()).pathname;
  await ready(page);
  await expect(page.getByTestId('post-status')).toHaveText(m('studioContent.status.draft'));
  await page.getByLabel(m('studioContent.editor.caption')).fill(`Launch day ${MARK}`);
  const save = page.getByRole('button', { name: m('studioContent.common.save'), exact: true });
  await save.click();
  await expect(save).toBeDisabled();

  // the channels: every one is a test account and is labelled as such
  for (const [i, k] of targets.entries()) {
    const option = page.getByTestId('target-option').filter({ hasText: NAME[k] });
    await expect(option).toContainText(m('studioContent.editor.testMode'));
    // the checkbox is controlled by the saved post: it turns checked once the PATCH returns, so click and wait
    const box = option.getByRole('checkbox');
    await box.click();
    await expect(box).toBeChecked();
    await expect(page.getByTestId('variant-card')).toHaveCount(i + 1);
  }
  for (const card of await page.getByTestId('variant-card').all())
    await expect(card).toContainText(m('studioContent.editor.testMode'));
  await checkScreen(page, o);

  // 2. submit: the version freezes and the content approval route opens
  await page.getByRole('button', { name: m('studioContent.approval.submit') }).click();
  await expect(page.getByTestId('post-status')).toHaveText(m('studioContent.status.in_review'));
  await expect(page.getByTestId('approval-request')).toContainText(
    m('studioContent.approval.requestStatus.pending'),
  );

  // 3. the real approval steps: the QA lead, then the marketing manager, each from their own inbox
  for (const approver of [QA_LEAD, MARKETING]) {
    const a = await session(browser, approver, o);
    await a.page.goto('/approvals/inbox');
    await ready(a.page);
    await a.page
      .getByTestId('inbox-item')
      .filter({ hasText: title })
      .getByTestId('inbox-open')
      .click();
    await ready(a.page);
    await expect(a.page.getByTestId('decision-panel')).toBeVisible();
    await checkScreen(a.page, o);
    await a.page.getByTestId('decision-submit').click();
    await expect(a.page.getByTestId('decision-panel-off')).toBeVisible();
    if (approver === MARKETING)
      await expect(a.page.getByTestId('request-status')).toHaveText(m('approvals.status.approved'));
    await a.context.close();
  }
  await page.reload();
  await ready(page);
  await expect(page.getByTestId('post-status')).toHaveText(m('studioContent.status.approved'));

  // 4. schedule on the calendar, in the brand's zone
  const day = localTime.slice(0, 10);
  await page.goto(`/studio/calendar?view=week&date=${day}`);
  await ready(page);
  await page
    .getByRole('button', { name: m('studioPublishing.calendar.schedulePost') })
    .first()
    .click();
  const sched = page.getByRole('dialog');
  await sched
    .getByRole('combobox', { name: startsWith(m('studioPublishing.calendar.post')) })
    .click();
  await page.getByRole('option', { name: title }).click();
  await pickDateTime(
    sched.getByLabel(startsWith(m('studioPublishing.calendar.localTime'))),
    localTime,
  );
  await sched
    .getByRole('button', { name: m('studioPublishing.calendar.schedule'), exact: true })
    .click();
  await expect(sched).toBeHidden();
  const chip = page.getByTestId('calendar-chip').filter({ hasText: title });
  await expect(chip).toContainText(localTime.slice(11));
  await expect(chip).toContainText('Africa/Cairo');
  await expect(chip).toContainText(m('studioPublishing.common.testMode'));
  await checkScreen(page, o);
  await context.close();

  // the API agrees: one schedule, one job per chosen account, all in test mode
  const postId = postUrl.split('/').pop()!;
  const list = ok(
    await owner.get(`/publishing/schedules?from=${day}T00:00:00.000Z&to=${day}T23:59:59.999Z`),
  );
  const stored = list.items.find((s: any) => s.postId === postId);
  expect(stored).toMatchObject({ localTime, timeZone: 'Africa/Cairo', testMode: true });
  expect(stored.jobs).toHaveLength(targets.length);
  const jobs: Record<string, string> = {};
  for (const j of stored.jobs) {
    const k = targets.find((t) => accountIds[t] === j.socialAccountId);
    expect(k, `job for an unexpected account ${j.socialAccountId}`).toBeTruthy();
    jobs[k!] = j.id;
  }
  return { postUrl, jobs };
}

const rowOf = (page: Page, title: string, account: string) =>
  page.getByTestId('queue-row').filter({ hasText: title }).filter({ hasText: account });

// ---- the demo -----------------------------------------------------------------------------------------------------

// The English demo is one story told in two serial tests (the describe is serial, so the second only runs after the
// first passed and picks up its post and jobs): four Keycloak sign-ins, two approvals, the worker and the recovery do
// not fit one test's time budget, and every step and assertion is kept.
const EN: Opts = { locale: 'en', mobile: false };
const EN_TITLE = `Demo ${MARK} en`;
let enDemo: { postUrl: string; jobs: Record<string, string> } | undefined;

test('social demo (English, desktop): create, approve and schedule a post on three test accounts', async ({
  browser,
}) => {
  // Several sign-ins and approvals; as the first test of a shard it also meets a cold server.
  test.setTimeout(60_000);
  enDemo = await mainPath(browser, EN, EN_TITLE, ['ok', 'fail', 'unsure'], '2030-06-03T10:00');
});

test('social demo (English, desktop): publish, recover a failed and an uncertain send', async ({
  browser,
}) => {
  expect(enDemo, 'the English post was created, approved and scheduled').toBeTruthy();
  const o = EN;
  const m = (p: string) => msg(o.locale, p);
  const title = EN_TITLE;
  const { postUrl, jobs } = enDemo!;
  const [okJob, failJob, unsureJob] = [jobs.ok!, jobs.fail!, jobs.unsure!];

  // 5. the worker publishes: one account succeeds, one is refused, one send ends uncertain
  await script(LOGIN.ok, ['success']);
  await script(LOGIN.fail, ['invalid']);
  await script(LOGIN.unsure, ['uncertain_applied']);
  for (const id of [okJob, failJob, unsureJob]) makeDue(id);
  await expect.poll(() => statusOf(okJob)).toBe('published');
  await expect.poll(() => statusOf(failJob)).toBe('failed');
  await expect.poll(() => statusOf(unsureJob)).toBe('reconciliation_required');
  // the provider cannot answer lookups for this account any more, so the check stays inconclusive
  await control('revoke', { account: LOGIN.unsure });

  const { context, page } = await session(browser, OWNER, o);
  await page.goto('/studio/queue');
  await ready(page);
  await expect(page.getByTestId('test-mode-banner')).toContainText(
    m('studioPublishing.common.testModeBanner'),
  );
  const okRow = rowOf(page, title, NAME.ok);
  await expect(okRow).toContainText(m('studioPublishing.status.published'));
  await expect(okRow).toContainText(m('studioPublishing.common.testMode'));
  await checkScreen(page, o);

  // 6. the failed attempt: the reason is shown and Retry recovers it
  const failRow = rowOf(page, title, NAME.fail);
  await expect(failRow).toContainText(m('studioPublishing.status.failed'));
  await expect(failRow).toContainText('invalid_content');
  await expect(failRow).toContainText(m('studioPublishing.common.testMode'));
  await failRow.getByRole('button', { name: m('studioPublishing.queue.retry') }).click();
  await expect.poll(() => statusOf(failJob)).toBe('published');

  // 7. the uncertain attempt: retrying is not offered (it could post twice); look it up first
  await page.goto('/studio/queue?status=reconciliation_required');
  await ready(page);
  await expect(
    page.getByRole('note').filter({ hasText: 'Retrying could post twice' }),
  ).toBeVisible();
  const unsureRow = rowOf(page, title, NAME.unsure);
  await expect(unsureRow).toContainText(m('studioPublishing.common.testMode'));
  await expect(
    unsureRow.getByRole('button', { name: m('studioPublishing.queue.retry') }),
  ).toHaveCount(0);
  await unsureRow.getByRole('button', { name: m('studioPublishing.queue.lookup') }).click();
  await expect
    .poll(async () => ((await jobOf(unsureJob)).events as any[]).map((e) => e.kind))
    .toContain('lookup_inconclusive');
  expect(await statusOf(unsureJob)).toBe('reconciliation_required');
  await page.reload();
  await ready(page);
  await unsureRow.getByRole('button', { name: m('studioPublishing.queue.history') }).click();
  await expect(page.getByTestId('job-events')).toContainText(
    m('studioPublishing.events.lookup_inconclusive'),
  );
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('job-events')).toBeHidden();

  // a person checked the account: the post is there, so it is resolved as published with its id
  await unsureRow.getByRole('button', { name: m('studioPublishing.queue.resolve') }).click();
  const resolve = page.getByRole('dialog');
  await resolve.getByLabel(m('studioPublishing.queue.outcomePublished')).check();
  await resolve
    .getByLabel(startsWith(m('studioPublishing.queue.providerPostId')))
    .fill(`seen-${MARK}`);
  await resolve
    .getByLabel(startsWith(m('studioPublishing.queue.note')))
    .fill('seen on the account');
  await checkScreen(page, o);
  await resolve.getByRole('button', { name: m('studioPublishing.queue.submitResolve') }).click();
  await expect(resolve).toBeHidden();
  expect(await jobOf(unsureJob)).toMatchObject({
    status: 'published',
    providerPostId: `seen-${MARK}`,
    testMode: true,
  });

  // 8. every account published, and the provider holds exactly one post per account
  await page.goto('/studio/queue');
  await ready(page);
  for (const name of [NAME.ok, NAME.fail, NAME.unsure])
    await expect(rowOf(page, title, name)).toContainText(m('studioPublishing.status.published'));
  for (const id of [okJob, failJob, unsureJob]) expect(await sends(id)).toBe(1);

  // the post itself shows it per channel
  await page.goto(postUrl);
  await ready(page);
  await expect(page.getByTestId('post-status')).toHaveText(m('studioContent.status.published'));
  const panel = page.getByTestId('publish-jobs');
  await expect(panel.locator('li')).toHaveCount(3);
  for (const li of await panel.locator('li').all())
    await expect(li).toContainText(m('studioContent.publishing.status.published'));
  await checkScreen(page, o);
  await context.close();
});

test('social demo main path (Arabic, phone): create, approve, schedule and publish in test mode', async ({
  browser,
}) => {
  // Four sign-ins and the whole path in one test.
  test.setTimeout(60_000);
  const o: Opts = { locale: 'ar', mobile: true };
  const m = (p: string) => msg(o.locale, p);
  const title = `Demo ${MARK} ar`;
  const { postUrl, jobs } = await mainPath(browser, o, title, ['ok'], '2030-06-04T10:00');
  await script(LOGIN.ok, ['success']);
  makeDue(jobs.ok!);
  await expect.poll(() => statusOf(jobs.ok!)).toBe('published');
  expect(await sends(jobs.ok!)).toBe(1);

  const { context, page } = await session(browser, OWNER, o);
  await page.goto('/studio/queue');
  await ready(page);
  await expect(page.getByTestId('test-mode-banner')).toContainText(
    m('studioPublishing.common.testModeBanner'),
  );
  const row = rowOf(page, title, NAME.ok);
  await expect(row).toContainText(m('studioPublishing.status.published'));
  await expect(row).toContainText(m('studioPublishing.common.testMode'));
  await checkScreen(page, o);
  await page.goto(postUrl);
  await ready(page);
  await expect(page.getByTestId('post-status')).toHaveText(m('studioContent.status.published'));
  await checkScreen(page, o);
  await context.close();
});
