/* eslint-disable @typescript-eslint/no-explicit-any */
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { membershipOf, psql, q } from '../journey-helpers';
import { ready, seedPrefs, expectNoSeriousA11yViolations } from '../shell/helpers';
import { pickDate } from '../ui-controls';

/**
 * Studio part A (task 3.7a) against the REAL stack: dashboard, brands (members, accounts, paging), campaign detail,
 * social accounts through the compose mock provider (connect -> OAuth -> callback page -> listed with capability
 * states -> assign to a brand -> unassign -> disconnect -> connect again), partial-permission users, EN/AR/mobile.
 */
const MOCK_PORT = process.env.MOCK_SOCIAL_PORT ?? '4900';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const ISSUER = process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/plan';
const API = process.env.API_URL ?? 'http://localhost:4000';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const READER = 'studioReaderA@orga.test';
const CREATOR = 'studioCreatorA@orga.test';
const MARK = Date.now().toString(36);
const BRAND = `Hub ${MARK}`;
const CAMPAIGN = `Camp ${MARK}`;
const PAGED = `Pg${MARK}`;
const BRANDS_URL = `/studio/brands?q=${encodeURIComponent(BRAND)}`;
const CAMPAIGNS_URL = `/studio/campaigns?q=${encodeURIComponent(CAMPAIGN)}`;
const orgOf = (email: string) =>
  `(SELECT m.organization_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(email)}))`;

test.describe.configure({ mode: 'serial' });

const STUDIO_SECTIONS = [
  { path: '/studio/dashboard', en: 'Overview', ar: 'نظرة عامة' },
  { path: '/studio/brands', en: 'Brands', ar: 'العلامات التجارية' },
  { path: '/studio/campaigns', en: 'Campaigns', ar: 'الحملات' },
  { path: '/studio/accounts', en: 'Accounts', ar: 'الحسابات' },
  { path: '/studio/ideas', en: 'Ideas', ar: 'الأفكار' },
  { path: '/studio/media', en: 'Media', ar: 'الوسائط' },
  { path: '/studio/content', en: 'Content', ar: 'المحتوى' },
  { path: '/studio/calendar', en: 'Calendar', ar: 'التقويم' },
  { path: '/studio/queue', en: 'Queue', ar: 'قائمة الانتظار' },
  { path: '/studio/analytics', en: 'Analytics', ar: 'التحليلات' },
  { path: '/studio/inbox', en: 'Inbox', ar: 'صندوق الوارد' },
  { path: '/studio/competitors', en: 'Competitors', ar: 'المنافسون' },
] as const;
const NO_ACCESS = { en: "You don't have access", ar: 'ليس لديك صلاحية' } as const;

// ---- the real API, acting as a seeded user (the web client's password grant is enabled once by the E2E stack setup) ----

interface ApiResult<T = any> {
  status: number;
  body: T;
}
interface Api {
  get<T = any>(path: string): Promise<ApiResult<T>>;
  post<T = any>(path: string, body?: unknown): Promise<ApiResult<T>>;
  delete<T = any>(path: string): Promise<ApiResult<T>>;
}

async function apiAs(email: string): Promise<Api> {
  const res = await fetch(`${ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'plan-web',
      client_secret: process.env.OIDC_CLIENT_SECRET ?? 'plan-web-dev-secret',
      username: email,
      password: PASSWORD,
      scope: 'openid email profile',
    }),
  });
  const tokens = (await res.json()) as { access_token?: string; error_description?: string };
  expect(tokens.access_token, `token for ${email}: ${tokens.error_description}`).toBeTruthy();
  const org = psql(
    `SELECT m.organization_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(email)}) LIMIT 1`,
  );
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${API}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${tokens.access_token}`,
        accept: 'application/json',
        'x-org-id': org,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : undefined };
  };
  return {
    get: (p) => call('GET', p),
    post: (p, b) => call('POST', p, b),
    delete: (p) => call('DELETE', p),
  };
}

// Custom roles are created and granted through the real roles API (the catalog sync makes every key available).
const granted: { email: string; roleId: string; grantId: string }[] = [];
async function grantRole(email: string, name: string, permissions: string[]): Promise<void> {
  const owner = await apiAs(OWNER);
  const role = await owner.post('/roles', { name, permissions });
  expect(role.status, JSON.stringify(role.body)).toBe(201);
  const grant = await owner.post(`/memberships/${membershipOf(email)}/grants`, {
    roleId: role.body.id,
    scopeType: 'organization',
  });
  expect(grant.status, JSON.stringify(grant.body)).toBe(201);
  granted.push({ email, roleId: role.body.id, grantId: grant.body.id });
}
async function revokeRoles(): Promise<void> {
  const owner = await apiAs(OWNER);
  for (const g of granted.splice(0)) {
    await owner.delete(`/memberships/${membershipOf(g.email)}/grants/${g.grantId}`);
    await owner.delete(`/roles/${g.roleId}`);
  }
}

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

async function session(
  browser: Browser,
  email: string,
  options: { locale?: 'en' | 'ar'; mobile?: boolean } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(
    options.mobile ? { viewport: { width: 375, height: 800 }, hasTouch: true } : {},
  );
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await signIn(page, email);
  await seedPrefs(context, BASE, { locale: options.locale ?? 'en' });
  return { context, page };
}

const noOverflow = async (page: Page): Promise<void> => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
};

test.beforeAll(async () => {
  await grantRole(READER, `E2E studio reader ${MARK}`, ['social.read']);
  await grantRole(CREATOR, `E2E studio creator ${MARK}`, [
    'social.read',
    'social.create_content',
    'approval.read',
    'approval.decide',
  ]);
  // 14 brands for the paging test (page size 12), inserted directly: the UI path is covered by the first test
  psql(`
    INSERT INTO brands (organization_id, name, timezone, created_by_membership_id)
      SELECT ${orgOf(OWNER)}, ${q(PAGED)} || '-' || lpad(n::text, 2, '0'), 'UTC', ${q(membershipOf(OWNER))}
      FROM generate_series(1, 14) AS n;`);
});
test.afterAll(async () => {
  try {
    await revokeRoles();
  } catch {
    /* best effort: the next run starts from a fresh stack */
  }
});

test('owner creates a brand and a campaign, then opens the dashboard', async ({ browser }) => {
  const { context, page } = await session(browser, OWNER);
  await page.goto(BRANDS_URL);
  await ready(page);
  await page.getByRole('button', { name: 'New brand' }).first().click();
  const brandDialog = page.getByRole('dialog');
  await brandDialog.getByLabel(/^Name/).fill(BRAND);
  await brandDialog.getByLabel(/^Time zone/).fill('Africa/Cairo');
  await brandDialog.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('link', { name: BRAND })).toBeVisible();

  await page.goto(CAMPAIGNS_URL);
  await ready(page);
  await page.getByRole('button', { name: 'New campaign' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: /Brand/ }).click();
  await page.getByRole('option', { name: BRAND, exact: true }).click();
  await dialog.getByLabel(/^Name/).fill(CAMPAIGN);
  await pickDate(dialog.getByLabel(/^Start date/), '2027-02-01');
  await pickDate(dialog.getByLabel(/^End date/), '2027-03-01');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('link', { name: CAMPAIGN })).toBeVisible();

  // the publishing dashboard shows every section and the reference's sub-navigation
  await page.goto('/studio/dashboard');
  await ready(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Studio' })).toBeVisible();
  for (const id of ['kpi-brands', 'kpi-campaigns', 'kpi-review', 'kpi-published'])
    await expect(page.getByTestId(id)).toBeVisible();
  await expect(page.getByTestId('pipe-draft')).toBeVisible();
  await expect(page.getByTestId('upcoming')).toContainText('Nothing scheduled');
  await expect(page.getByTestId('section-unavailable')).toHaveCount(0);
  // one sub-navigation offers every Studio section
  await expect(page.getByTestId('studio-nav').getByRole('link')).toHaveCount(
    STUDIO_SECTIONS.length,
  );
  await context.close();
});

test('brand lists page with a cursor: 12 per page, then the rest', async ({ browser }) => {
  const { context, page } = await session(browser, OWNER);
  await page.goto(`/studio/brands?q=${PAGED}`);
  await ready(page);
  await expect(page.getByTestId('brand-card')).toHaveCount(12);
  await page.getByRole('link', { name: 'Next' }).click();
  await expect(page).toHaveURL(/cursor=/);
  await expect(page.getByTestId('brand-card')).toHaveCount(2);
  await expect(page.getByRole('link', { name: 'Next' })).toHaveCount(0);
  await page.getByRole('link', { name: 'First page' }).click();
  await expect(page.getByTestId('brand-card')).toHaveCount(12);
  await expectNoSeriousA11yViolations(page);
  await context.close();
});

test('connect through the test provider: OAuth, callback page, listed with capability states', async ({
  browser,
}) => {
  const { context, page } = await session(browser, OWNER);
  await page.goto('/studio/accounts');
  await ready(page);
  await expect(page.getByTestId('test-mode-banner')).toContainText('TEST MODE');
  await expect(
    page.getByTestId('provider-card').filter({ hasText: 'Test provider' }),
  ).toContainText('Ready to connect');
  // providers without credentials in this deployment cannot be connected
  await expect(page.getByRole('button', { name: 'Connect Facebook' })).toBeDisabled();
  // the matrix shows readiness even before any account exists: real providers are not verified
  await expect(
    page.getByTestId('matrix-facebook').first().locator('[data-state="not_verified"]').first(),
  ).toBeVisible();
  await expect(
    page.getByTestId('matrix-mock').locator('[data-state="verified"]').first(),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Connect Test provider' }).click();
  await page.waitForURL(/\/studio\/accounts\/callback/);
  await expect(page.getByRole('status').filter({ hasText: 'is connected' })).toContainText(
    'Mock acct-default',
  );
  // the single-use values are gone from the address bar
  expect(page.url()).not.toMatch(/code=|state=/);
  await expectNoSeriousA11yViolations(page);
  await page.getByRole('link', { name: 'Back to accounts' }).click();

  const card = page.getByTestId('account-card').filter({ hasText: 'Mock acct-default' });
  await expect(card).toBeVisible();
  await expect(card.getByTestId('test-mode')).toHaveText('TEST MODE');
  await expect(card).toContainText('Connected');
  await expect(card.getByTestId('cap-publish')).toHaveAttribute('data-state', 'verified');
  await expect(card.getByTestId('cap-connect')).toContainText('Connect');
  await context.close();
});

test('the callback page explains a refused or incomplete callback', async ({ browser }) => {
  const { context, page } = await session(browser, OWNER);
  await page.goto('/studio/accounts/callback');
  await ready(page);
  await expect(page.getByTestId('oauth-callback').getByRole('alert')).toContainText(
    'needs the answer of the provider',
  );
  await page.goto(`/studio/accounts/callback?state=${'x'.repeat(32)}&code=abc`);
  await expect(page.getByTestId('oauth-callback').getByRole('alert')).toContainText(
    'invalid or expired',
  );
  await expectNoSeriousA11yViolations(page);
  await context.close();
});

test('members and accounts of a brand: add, assign, archived rules, remove, unassign', async ({
  browser,
}) => {
  const { context, page } = await session(browser, OWNER);
  await page.goto(BRANDS_URL);
  await ready(page);
  await page.getByRole('link', { name: BRAND }).click();
  const members = page.getByTestId('brand-members');
  const accounts = page.getByTestId('brand-accounts');
  await expect(members).toContainText('Owner A');

  // members: add Studio Reader A, who can then see the brand
  await members.getByRole('combobox', { name: 'Choose a member' }).click();
  await page.getByRole('option', { name: 'Studio Reader A' }).click();
  await members.getByRole('button', { name: 'Add member' }).click();
  await expect(
    members.getByTestId('brand-member').filter({ hasText: 'Studio Reader A' }),
  ).toBeVisible();

  // accounts: assign the connected test account (account -> brand is social_accounts.brand_id)
  await accounts.getByRole('combobox', { name: 'Choose an account' }).click();
  await page.getByRole('option', { name: /Mock acct-default/ }).click();
  await accounts.getByRole('button', { name: 'Assign account' }).click();
  const assigned = accounts.getByTestId('brand-account').filter({ hasText: 'Mock acct-default' });
  await expect(assigned).toBeVisible();
  await expect(assigned).toContainText('Test provider');

  // an archived brand is read-only: the same controls that were present are gone, and the note is shown
  await expect(members.getByRole('button', { name: /^Remove / })).toHaveCount(2);
  await page.getByRole('button', { name: 'Archive' }).click();
  await expect(page.getByTestId('brand-archived')).toBeVisible();
  await expect(members.getByTestId('brand-member')).toHaveCount(2);
  await expect(members.getByRole('button', { name: /^Remove / })).toHaveCount(0);
  await expect(accounts.getByRole('button', { name: /^Unassign / })).toHaveCount(0);
  await expect(accounts.getByRole('button', { name: 'Assign account' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByTestId('brand-archived')).toHaveCount(0);

  // the accounts page now shows the brand of the account
  await page.goto('/studio/accounts');
  await ready(page);
  await expect(
    page.getByTestId('account-card').filter({ hasText: 'Mock acct-default' }),
  ).toContainText(BRAND);

  // campaign detail: the brand link, dates and no archived banner while the brand is active
  await page.goto(CAMPAIGNS_URL);
  await page.getByRole('link', { name: CAMPAIGN }).click();
  await expect(page.getByTestId('campaign-detail')).toContainText(BRAND);
  await expect(page.getByTestId('campaign-detail')).toContainText('2027-02-01');
  await expect(page.getByTestId('campaign-brand-archived')).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);

  // archive the brand: its campaign is marked in the list and on its page
  await page.goto(BRANDS_URL);
  await page.getByRole('link', { name: BRAND }).click();
  await page.getByRole('button', { name: 'Archive' }).click();
  await expect(page.getByTestId('brand-archived')).toBeVisible();
  await page.goto(CAMPAIGNS_URL);
  await expect(page.getByTestId('campaign-card').filter({ hasText: CAMPAIGN })).toContainText(
    'Brand archived',
  );
  await page.getByRole('link', { name: CAMPAIGN }).click();
  await expect(page.getByTestId('campaign-brand-archived')).toBeVisible();
  await page.goto(`${BRANDS_URL}&status=archived`);
  await page.getByRole('link', { name: BRAND }).click();
  await page.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByTestId('brand-archived')).toHaveCount(0);

  // removal and unassignment
  await members.getByRole('button', { name: 'Remove Studio Reader A' }).click();
  await expect(members.getByTestId('brand-member')).toHaveCount(1);
  await accounts.getByRole('button', { name: 'Unassign Mock acct-default' }).click();
  await expect(accounts.getByTestId('brand-account')).toHaveCount(0);
  await expect(accounts).toContainText('No accounts are assigned');
  await context.close();
});

test('disconnect needs a confirmation, and the account can be connected again', async ({
  browser,
}) => {
  const { context, page } = await session(browser, OWNER);
  await page.goto('/studio/accounts');
  await ready(page);
  const card = page.getByTestId('account-card').filter({ hasText: 'Mock acct-default' });
  await card.getByRole('button', { name: 'Disconnect' }).click();
  await card.getByRole('button', { name: 'Cancel' }).click();
  await expect(card).toContainText('Connected');
  await card.getByRole('button', { name: 'Disconnect' }).click();
  await card.getByRole('button', { name: 'Confirm disconnect' }).click();
  await expect(card).toContainText('Disconnected');
  await expect(card.getByRole('button', { name: 'Disconnect' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Connect Test provider' }).click();
  await page.waitForURL(/\/studio\/accounts\/callback/);
  await expect(page.getByRole('status').filter({ hasText: 'is connected' })).toBeVisible();
  await page.getByRole('link', { name: 'Back to accounts' }).click();
  await expect(
    page.getByTestId('account-card').filter({ hasText: 'Mock acct-default' }).first(),
  ).toContainText('Connected');
  await context.close();
});

test('a revoked grant is found by the connection check and Reconnect restores it', async ({
  browser,
  request,
}) => {
  const { context, page } = await session(browser, OWNER);
  await page.goto('/studio/accounts');
  await ready(page);
  const connected = page
    .getByTestId('account-card')
    .filter({ hasText: 'Mock acct-default' })
    .filter({ hasText: 'Connected' });
  // the provider withdraws the grant; the check goes through the real refresh path
  const revoke = await request.post(`http://localhost:${MOCK_PORT}/__control/revoke`, {
    data: { account: 'acct-default' },
  });
  expect(revoke.ok()).toBe(true);
  await connected.first().getByRole('button', { name: 'Check connection' }).click();
  // Scoped to this account: other specs share the organization and may leave their own mock account revoked.
  const needs = page
    .getByTestId('account-card')
    .filter({ hasText: 'Mock acct-default' })
    .filter({ hasText: 'Reconnect needed' });
  await expect(needs).toHaveCount(1);
  await expect(needs.getByRole('button', { name: 'Check connection' })).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);
  await needs.getByRole('button', { name: 'Reconnect Mock acct-default', exact: true }).click();
  await page.waitForURL(/\/studio\/accounts\/callback/);
  await expect(page.getByRole('status').filter({ hasText: 'is connected' })).toBeVisible();
  await page.getByRole('link', { name: 'Back to accounts' }).click();
  await expect(
    page
      .getByTestId('account-card')
      .filter({ hasText: 'Mock acct-default' })
      .filter({ hasText: 'Reconnect needed' }),
  ).toHaveCount(0);
  await context.close();
});

test('the dashboard lists the soonest scheduled job (scheduled through the API on an approved version) and the failures needing action', async ({
  browser,
}) => {
  const org = orgOf(OWNER);
  const owner = q(membershipOf(OWNER));
  const creator = q(membershipOf(CREATOR));
  const brandId = psql(
    `SELECT id FROM brands WHERE organization_id = ${org} AND name = ${q(BRAND)}`,
  );
  const accountId = psql(`SELECT id FROM social_accounts
    WHERE organization_id = ${org} AND display_name = 'Mock acct-default' AND status = 'connected'
    ORDER BY connected_at DESC LIMIT 1`);
  const ownerApi = await apiAs(OWNER);

  // the brand routes its content through a one-step template whose approver is the creator user (route configuration)
  const templateKey = `e2e-studio-${MARK}`;
  const definition = {
    exceptionOwner: { type: 'role', roleKey: 'owner' },
    separationOfDuties: true,
    steps: [
      {
        key: 'review',
        name: 'E2E review',
        rule: { mode: 'any' },
        approvers: [{ type: 'person', membershipId: '__CREATOR__' }],
      },
    ],
  };
  psql(`
    INSERT INTO approval_templates (organization_id, key, name, resource_type, latest_version)
      VALUES (${org}, ${q(templateKey)}, ${q(`E2E studio ${MARK}`)}, 'content_post', 1);
    INSERT INTO approval_template_versions (organization_id, template_id, version, definition)
      SELECT ${org}, t.id, 1, replace(${q(JSON.stringify(definition))}, '__CREATOR__', ${creator}::text)::jsonb
      FROM approval_templates t WHERE t.organization_id = ${org} AND t.key = ${q(templateKey)};
    INSERT INTO content_approval_settings (organization_id, brand_id, template_key, updated_by_membership_id)
      VALUES (${org}, ${q(brandId)}, ${q(templateKey)}, ${owner})
      ON CONFLICT (organization_id, brand_id) DO UPDATE SET template_key = EXCLUDED.template_key;`);
  // the account must belong to the brand (assignment is also covered above; this keeps the test independent)
  if (
    psql(`SELECT coalesce(brand_id::text, '') FROM social_accounts WHERE id = ${q(accountId)}`) !==
    brandId
  ) {
    const assigned = await ownerApi.post(`/brands/${brandId}/accounts`, {
      socialAccountId: accountId,
    });
    expect(assigned.status, JSON.stringify(assigned.body)).toBeLessThan(300);
  }

  // author, submit, approve (by the designated approver) and schedule through the real APIs
  const creatorApi = await apiAs(CREATOR);
  async function scheduleApproved(title: string, daysAhead: number): Promise<string> {
    const created = await ownerApi.post('/content/posts', {
      brandId,
      title,
      caption: 'Hello from the studio E2E',
      variants: [{ socialAccountId: accountId }],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const postId = created.body.id as string;
    const submitted = await ownerApi.post(`/content/posts/${postId}/submit`, {});
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    const requests = await ownerApi.get(`/content/posts/${postId}/approvals`);
    expect(requests.status).toBe(200);
    const decided = await creatorApi.post(
      `/approvals/requests/${requests.body.items[0].requestId}/decisions`,
      { decision: 'approve', resourceRevision: submitted.body.revision },
    );
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    const approved = (await ownerApi.get(`/content/posts/${postId}`)).body;
    expect(approved.status).toBe('approved');
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(Date.now() + daysAhead * 864e5));
    const part = (t: string) => parts.find((x) => x.type === t)!.value;
    const scheduled = await ownerApi.post(`/publishing/posts/${postId}/schedules`, {
      versionId: approved.approvedVersionId,
      expectedRevision: approved.revision,
      localTime: `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`,
    });
    expect(scheduled.status, JSON.stringify(scheduled.body)).toBe(201);
    return scheduled.body.jobs[0].id as string;
  }
  await scheduleApproved(`Sched ${MARK}`, 2);

  // A failed and an uncertain send need a worker run against a failing provider, which this stack does not do on
  // demand: two more real approved, scheduled posts, whose jobs are then settled the way the runner settles them
  // (the codes it writes; the post, version, schedule and hash are the real ones).
  const failedJob = await scheduleApproved(`Failed ${MARK}`, 3);
  const uncertainJob = await scheduleApproved(`Uncertain ${MARK}`, 4);
  psql(`
    UPDATE publishing_jobs SET status = 'failed', run_at = NULL, attempt_count = 1, finished_at = now(),
      last_error_code = 'revoked', last_error_message = 'The grant was revoked at the provider'
      WHERE id = ${q(failedJob)};
    UPDATE publishing_jobs SET status = 'reconciliation_required', run_at = NULL, attempt_count = 1,
      last_error_code = 'uncertain_result', last_error_message = 'The send may or may not have happened'
      WHERE id = ${q(uncertainJob)};`);
  const attention = await ownerApi.get('/publishing/jobs?attention=true&limit=1');
  expect(attention.body.total).toBeGreaterThanOrEqual(2);

  const { context, page } = await session(browser, OWNER);
  await page.goto('/studio/dashboard');
  await ready(page);
  const upcoming = page.getByTestId('upcoming-job').filter({ hasText: `Sched ${MARK}` });
  await expect(upcoming).toContainText('Test provider');
  await expect(upcoming.getByText('TEST MODE')).toBeVisible();
  const failed = page.getByTestId('failure-row').filter({ hasText: `Failed ${MARK}` });
  await expect(failed).toContainText('The grant was revoked at the provider');
  await expect(failed).toContainText('Failed');
  await expect(failed.getByRole('link', { name: 'Reconnect the account' })).toHaveAttribute(
    'href',
    '/studio/accounts',
  );
  const uncertain = page.getByTestId('failure-row').filter({ hasText: `Uncertain ${MARK}` });
  await expect(uncertain).toContainText('Needs reconciliation');
  await expect(uncertain.getByRole('link')).toHaveCount(0);
  await expect(page.getByTestId('failures-empty')).toHaveCount(0);
  // the tile shows exactly what the publishing API counts as needing attention
  await expect(page.getByTestId('kpi-attention').locator('p.h1')).toHaveText(
    String(attention.body.total),
  );
  await expectNoSeriousA11yViolations(page);
  await context.close();
});

// Every Studio page is reached by clicking: the sidebar opens the project library; from the publishing dashboard (the
// one direct URL) the sub-navigation opens every section, the dashboard links into the publishing pages and the
// content list into the editor.
for (const locale of ['en', 'ar'] as const) {
  test(`every Studio page is reached by clicking from the sidebar (${locale})`, async ({
    browser,
  }) => {
    // the library opens on a project
    psql(`
      INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status,
        visibility, created_by_membership_id)
      SELECT organization_id, ${q(`S${locale}${MARK.slice(-3)}`.toUpperCase())}, 'Studio files', id, '2026-12-01',
        '2027-06-30', 'active', 'org', id
        FROM memberships WHERE id = ${q(membershipOf(OWNER))}`);
    const { context, page } = await session(browser, OWNER, { locale });
    await page.goto('/dashboard');
    await ready(page);
    // the sidebar opens the content plan, the media library is its own tab; the publishing pages keep their navigation
    await page.locator('[data-nav="studio"]').click();
    await expect(page).toHaveURL(/\/studio\/plan$/);
    await ready(page);
    await expect(page.getByTestId('content-plan')).toBeVisible();
    await expect(page.getByTestId('studio-nav')).toHaveCount(0);
    await page
      .getByRole('link', { name: { en: 'Project files', ar: 'ملفات المشاريع' }[locale] })
      .click();
    await expect(page).toHaveURL(/\/studio\?tab=files$/);
    await ready(page);
    await expect(page.getByTestId('studio-project')).toBeVisible();
    await expect(page.getByTestId('file-library')).toBeVisible();
    await expect(page.getByTestId('studio-nav')).toHaveCount(0);
    await page.goto('/studio/dashboard');
    await ready(page);
    const nav = page.getByTestId('studio-nav');
    await expect(nav.getByRole('link')).toHaveCount(STUDIO_SECTIONS.length);
    const link = (s: (typeof STUDIO_SECTIONS)[number]) =>
      nav.getByRole('link', { name: s[locale], exact: true });
    for (const s of STUDIO_SECTIONS) {
      await link(s).click();
      await expect(page).toHaveURL(new RegExp(`${s.path}$`));
      await expect(link(s)).toHaveAttribute('aria-current', 'page');
      await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.getByRole('heading', { name: NO_ACCESS[locale] })).toHaveCount(0);
    }

    // the content list opens the editor; Content stays the current section there
    const content = STUDIO_SECTIONS.find((s) => s.path === '/studio/content')!;
    await link(content).click();
    await expect(page).toHaveURL(/\/studio\/content$/);
    await page.getByTestId('post-card').first().getByRole('link').first().click();
    await expect(page).toHaveURL(/\/studio\/content\/[0-9a-f-]{36}$/);
    await expect(link(content)).toHaveAttribute('aria-current', 'page');

    // the dashboard links into the publishing pages
    await link(STUDIO_SECTIONS[0]).click();
    await expect(page).toHaveURL(/\/studio\/dashboard$/);
    await page.getByTestId('kpi-attention').getByRole('link').click();
    await expect(page).toHaveURL(/\/studio\/queue\?status=attention$/);
    await expectNoSeriousA11yViolations(page);
    await context.close();
  });
}

test('partial permissions: a reader sees data but no controls; no access sees nothing', async ({
  browser,
}) => {
  const reader = await session(browser, READER);
  // member of the brand (added above and removed again): re-add through SQL so the reader can open it
  psql(`
    INSERT INTO brand_members (organization_id, brand_id, membership_id, added_by_membership_id)
      SELECT b.organization_id, b.id, ${q(membershipOf(READER))}, ${q(membershipOf(OWNER))} FROM brands b
      WHERE b.name = ${q(BRAND)} AND b.organization_id = ${orgOf(READER)};`);
  await reader.page.goto('/studio/accounts');
  await ready(reader.page);
  await expect(reader.page.getByTestId('provider-card').first()).toBeVisible();
  await expect(reader.page.getByTestId('account-card').first()).toBeVisible();
  await expect(reader.page.getByRole('button', { name: /^Connect / })).toHaveCount(0);
  await expect(reader.page.getByRole('button', { name: 'Disconnect' })).toHaveCount(0);
  await expect(reader.page.getByRole('button', { name: 'Check connection' })).toHaveCount(0);
  await expect(reader.page.getByRole('button', { name: 'Reconnect' })).toHaveCount(0);
  await reader.page.goto(BRANDS_URL);
  await ready(reader.page);
  await expect(reader.page.getByRole('button', { name: 'New brand' })).toHaveCount(0);
  await reader.page.getByRole('link', { name: BRAND }).click();
  await expect(reader.page.getByTestId('brand-members')).toBeVisible();
  await expect(reader.page.getByRole('button', { name: /^Remove / })).toHaveCount(0);
  await expect(reader.page.getByRole('button', { name: 'Archive' })).toHaveCount(0);
  await expect(reader.page.getByRole('button', { name: 'Add member' })).toHaveCount(0);
  await expectNoSeriousA11yViolations(reader.page);
  await reader.page.goto(CAMPAIGNS_URL);
  await ready(reader.page);
  await expect(reader.page.getByRole('button', { name: 'New campaign' })).toHaveCount(0);
  await reader.context.close();

  // can create content but may not manage brands or connect accounts
  const creator = await session(browser, CREATOR);
  await creator.page.goto('/studio/accounts');
  await ready(creator.page);
  await expect(creator.page.getByRole('button', { name: /^Connect / })).toHaveCount(0);
  await expect(creator.page.getByRole('button', { name: 'Check connection' })).toHaveCount(0);
  await creator.page.goto(BRANDS_URL);
  await ready(creator.page);
  await expect(creator.page.getByRole('button', { name: 'New brand' })).toHaveCount(0);
  await creator.context.close();

  // no Studio permission at all: the page says so and offers no navigation
  const none = await session(browser, MEMBER);
  for (const path of ['/studio/dashboard', '/studio/accounts', '/studio/brands']) {
    await none.page.goto(path);
    await ready(none.page);
    await expect(none.page.getByRole('heading', { name: "You don't have access" })).toBeVisible();
    await expect(none.page.getByTestId('studio-nav')).toHaveCount(0);
    await expect(none.page.getByTestId('provider-card')).toHaveCount(0);
    await expect(none.page.getByTestId('brand-card')).toHaveCount(0);
  }
  await none.context.close();
});

test.describe('Accessibility, RTL and mobile', () => {
  const listPaths = [
    '/studio/dashboard',
    '/studio/brands',
    '/studio/campaigns',
    '/studio/accounts',
  ];

  async function detailPaths(page: Page): Promise<string[]> {
    await page.goto(BRANDS_URL);
    await page.getByRole('link', { name: BRAND }).click();
    await expect(page.getByTestId('brand-members')).toBeVisible();
    const brand = new URL(page.url()).pathname;
    await page.goto(CAMPAIGNS_URL);
    await page.getByRole('link', { name: CAMPAIGN }).click();
    await expect(page.getByTestId('campaign-detail')).toBeVisible();
    return [brand, new URL(page.url()).pathname, '/studio/accounts/callback'];
  }

  test('English pages, details and the callback are axe clean', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    const details = await detailPaths(page);
    for (const path of [...listPaths, ...details]) {
      await page.goto(path);
      await ready(page);
      await expectNoSeriousA11yViolations(page);
    }
    await page.goto(CAMPAIGNS_URL);
    await page.getByRole('button', { name: 'New campaign' }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expectNoSeriousA11yViolations(page);
    await context.close();
  });

  test('Arabic is right-to-left, translated and axe clean on every page', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER, { locale: 'ar' });
    await page.goto('/studio/dashboard');
    await ready(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('الاستوديو');
    const details = await detailPaths(page);
    for (const path of [...listPaths, ...details]) {
      await page.goto(path);
      await ready(page);
      await expectNoSeriousA11yViolations(page);
    }
    await page.goto('/studio/accounts');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('الحسابات الاجتماعية');
    await expect(page.getByTestId('test-mode-banner')).toContainText('وضع تجريبي');
    await context.close();
  });

  test('a phone viewport has no horizontal overflow, details included', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER, { mobile: true });
    const details = await detailPaths(page);
    for (const path of [...listPaths, ...details]) {
      await page.goto(path);
      await ready(page);
      await noOverflow(page);
    }
    await context.close();
  });
});
