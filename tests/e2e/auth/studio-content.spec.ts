import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { settleAnimations } from '../axe-settle';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';

/**
 * Studio ideas, media library and the post editor (task 3.7c) against the REAL stack: Keycloak sign-in, web server
 * actions, the API (RLS, permissions, the approval engine, the file scan worker) and Postgres.
 *
 * Seed (SQL, as the other auth specs do): a brand with connected accounts and a one-step approval route whose approver is Member A. Everything else
 * (idea, asset upload, post, submission) is done through the UI.
 */
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const PASSWORD = 'Passw0rd!';
const ISSUER = process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/plan';
const KEYCLOAK = new URL(ISSUER).origin;
const API = process.env.API_URL ?? 'http://localhost:4000';
const MOCK = `http://localhost:${process.env.MOCK_SOCIAL_PORT ?? '4900'}`;
const WEB_CLIENT = 'plan-web';
const WEB_CLIENT_SECRET = process.env.OIDC_CLIENT_SECRET ?? 'plan-web-dev-secret';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const MARK = `e2e${Date.now().toString(36)}`;
const BRAND = `Studio C ${MARK}`;
const IDEA = `Spring idea ${MARK}`;
const QUICK_IDEA = `Quick idea ${MARK}`;
const ASSET = `Hero ${MARK}`;
const DOC_ASSET = `Invoice ${MARK}`;
const CAMPAIGN = `Spring push ${MARK}`;
const TEMPLATE_KEY = `content-c-${MARK}`;
const ROLE_KEY = `content-c-reviewer-${MARK}`;

const ids = {
  brand: randomUUID(),
  page: randomUUID(),
  template: randomUUID(),
  role: randomUUID(),
};

/** The standard antivirus test string, assembled at runtime (workstation antivirus must not flag this source). */
const EICAR = [
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}',
  '$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!',
  '$H+H*',
].join('');

const PNG = (fill: number): Buffer =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, fill),
  ]);

test.describe.configure({ mode: 'serial' });

// ---- real publishing path: API + worker + mock provider (no DB writes fake the signal) ----------------------------

interface Reply {
  status: number;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}
const okBody = (r: Reply, status = 200) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};
async function jsonOf(res: Response) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${res.status} ${res.url}: ${text.slice(0, 300)}`);
  }
}
async function kcAdminToken(): Promise<string> {
  const res = await fetch(`${KEYCLOAK}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'admin-cli',
      username: process.env.KEYCLOAK_ADMIN ?? 'admin',
      password: process.env.KEYCLOAK_ADMIN_PASSWORD ?? 'admin',
    }),
  });
  expect(res.ok, `Keycloak admin login failed (HTTP ${res.status})`).toBe(true);
  return (await jsonOf(res)).access_token as string;
}
const kcAdmin = (path: string, token: string, init: RequestInit = {}) =>
  fetch(`${KEYCLOAK}/admin/realms/plan${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  });
async function userToken(username: string): Promise<string> {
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
  const body = await jsonOf(res);
  expect(
    body.access_token,
    `token for ${username}: ${body.error_description ?? res.status}`,
  ).toBeTruthy();
  return body.access_token as string;
}
async function apiAs(username: string, orgId: string) {
  const token = await userToken(username);
  const call = async (method: string, path: string, body?: unknown): Promise<Reply> => {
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
    get: (p: string) => call('GET', p),
    post: (p: string, b?: unknown) => call('POST', p, b),
    patch: (p: string, b?: unknown) => call('PATCH', p, b),
  };
}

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
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const membership = (email: string) =>
  `(SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(email)}))`;
const orgOf = (email: string) =>
  `(SELECT m.organization_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(email)}))`;

function seed(): void {
  const owner = membership(OWNER);
  const member = membership(MEMBER);
  const org = orgOf(OWNER);
  const definition = {
    exceptionOwner: { type: 'role', roleKey: 'owner' },
    separationOfDuties: true,
    steps: [
      {
        key: 'review',
        name: 'E2E review',
        rule: { mode: 'any' },
        approvers: [{ type: 'person', membershipId: '__MEMBER__' }],
      },
    ],
  };
  psql(`
    INSERT INTO brands (id, organization_id, name, timezone, created_by_membership_id)
      VALUES (${q(ids.brand)}, ${org}, ${q(BRAND)}, 'Africa/Cairo', ${owner});
    INSERT INTO social_accounts (id, organization_id, provider, account_type, provider_account_id, display_name, test_mode, brand_id, connected_by_membership_id)
      VALUES (${q(ids.page)}, ${org}, 'mock', 'test', ${q(`page-${MARK}`)}, 'E2E Page', true, ${q(ids.brand)}, ${owner});
    INSERT INTO content_posts (organization_id, brand_id, title, caption, status, owner_membership_id, created_by_membership_id)
      SELECT ${org}, ${q(ids.brand)}, 'Pager post ' || n, 'filler', 'draft', ${owner}, ${owner} FROM generate_series(1, 25) AS n;
    INSERT INTO approval_templates (id, organization_id, key, name, resource_type, latest_version)
      VALUES (${q(ids.template)}, ${org}, ${q(TEMPLATE_KEY)}, ${q(`E2E content route ${MARK}`)}, 'content_post', 1);
    INSERT INTO approval_template_versions (organization_id, template_id, version, definition)
      VALUES (${org}, ${q(ids.template)}, 1, replace(${q(JSON.stringify(definition))}, '__MEMBER__', ${member}::text)::jsonb);
    INSERT INTO content_approval_settings (organization_id, brand_id, template_key, updated_by_membership_id)
      VALUES (${org}, ${q(ids.brand)}, ${q(TEMPLATE_KEY)}, ${owner});
    INSERT INTO roles (id, organization_id, key, name, is_system)
      VALUES (${q(ids.role)}, ${org}, ${q(ROLE_KEY)}, 'E2E content reviewer', false);
    INSERT INTO role_permissions (organization_id, role_id, permission_id)
      SELECT ${org}, ${q(ids.role)}, p.id FROM permissions p WHERE p.key IN ('approval.read', 'approval.decide');
    INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type)
      VALUES (${org}, ${member}, ${q(ids.role)}, 'organization');`);
}

test.afterAll(() => {
  try {
    psql(`
      DELETE FROM membership_role_grants WHERE role_id = ${q(ids.role)};
      DELETE FROM role_permissions WHERE role_id = ${q(ids.role)};
      DELETE FROM roles WHERE id = ${q(ids.role)};`);
  } catch {
    /* the stack is already down */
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

async function session(
  browser: Browser,
  email: string,
  options: { locale?: 'en' | 'ar'; mobile?: boolean } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(
    options.mobile ? { viewport: { width: 375, height: 800 }, hasTouch: true } : {},
  );
  // the sign-in page is driven by its English labels; the requested language applies afterwards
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

async function axe(page: Page): Promise<void> {
  await settleAnimations(page);
  await expectNoSeriousA11yViolations(page);
}

/** Picks a brand in the open dialog's brand selector. */
async function pickBrand(page: Page, name: string): Promise<void> {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: /^Brand/ }).click();
  await page.getByRole('option', { name, exact: true }).click();
}

let postUrl = '';

test.describe('Studio content with a real Keycloak session', () => {
  test('owner uploads media; it is scanned, then previewed', async ({ browser }) => {
    seed();
    const { context, page } = await session(browser, OWNER);
    await page.goto('/studio/media');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Media library' })).toBeVisible();
    await page.getByRole('button', { name: 'New asset' }).first().click();
    const dialog = page.getByRole('dialog');
    await pickBrand(page, BRAND);
    await dialog.getByLabel(/^Name/).fill(ASSET);
    await dialog.getByRole('button', { name: 'Create' }).click();

    // the new asset opens: upload its first version through the shared flow
    const upload = page.getByTestId('media-upload');
    await expect(upload).toBeVisible();
    await upload
      .locator('input[type="file"]')
      .setInputFiles({ name: 'hero.png', mimeType: 'image/png', buffer: PNG(7) });
    await expect(page.getByTestId('upload-status').first()).toHaveText('Clean', {
      timeout: 120_000,
    });
    const versions = page.getByTestId('asset-versions');
    await expect(versions).toContainText('hero.png');
    await expect(versions.getByTestId('file-state').first()).toHaveText('Clean');
    await versions.getByRole('button', { name: 'Preview' }).click();
    await expect(page.getByTestId('media-preview').getByRole('img')).toBeVisible();
    await axe(page);
    await page.keyboard.press('Escape');

    const card = page.getByTestId('asset-card').filter({ hasText: ASSET });
    await expect(card).toBeVisible();
    await expect(card).toContainText('1 version');
    await expect(card.getByTestId('file-state')).toHaveText('Clean');

    // a document that carries a threat is quarantined and can neither be previewed nor attached
    await page.getByRole('button', { name: 'New asset' }).first().click();
    const second = page.getByRole('dialog');
    await pickBrand(page, BRAND);
    await second.getByLabel(/^Name/).fill(DOC_ASSET);
    await second.getByRole('combobox', { name: /^Kind/ }).click();
    await page.getByRole('option', { name: 'Document', exact: true }).click();
    await second.getByRole('button', { name: 'Create' }).click();
    await page
      .getByTestId('media-upload')
      .locator('input[type="file"]')
      .setInputFiles({
        name: 'invoice.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from(EICAR, 'latin1'),
      });
    await expect(page.getByTestId('upload-status').first()).toHaveText(
      'Threat detected — the file was quarantined',
      { timeout: 120_000 },
    );
    await page.reload();
    await ready(page);
    await page
      .getByTestId('asset-card')
      .filter({ hasText: DOC_ASSET })
      .getByRole('button', { name: 'Open' })
      .click();
    const bad = page.getByTestId('asset-versions');
    await expect(bad.getByTestId('file-state').first()).toHaveText('Quarantined');
    await expect(bad.getByRole('button', { name: 'Preview' })).toHaveCount(0);
    await axe(page);
    await context.close();
  });

  test('a campaign of the brand can be created for the filters below', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await page.goto('/studio/campaigns');
    await ready(page);
    await page.getByRole('button', { name: 'New campaign' }).first().click();
    const dialog = page.getByRole('dialog');
    await pickBrand(page, BRAND);
    await dialog.getByLabel(/^Name/).fill(CAMPAIGN);
    await dialog.getByLabel(/^Start date/).fill('2027-02-01');
    await dialog.getByLabel(/^End date/).fill('2027-03-01');
    await dialog.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByTestId('campaign-card').filter({ hasText: CAMPAIGN })).toBeVisible();
    await context.close();
  });

  test('an idea becomes a post that goes through the approval route', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await page.goto('/studio/ideas');
    await ready(page);
    await page.getByRole('button', { name: 'New idea' }).first().click();
    const dialog = page.getByRole('dialog');
    await pickBrand(page, BRAND);
    await dialog.getByLabel(/^Title/).fill(IDEA);
    await dialog.getByLabel(/^Description/).fill('Seasonal push');
    await dialog.getByRole('button', { name: 'Create' }).click();
    const card = page
      .getByTestId('ideas-unscheduled')
      .getByTestId('idea-card')
      .filter({ hasText: IDEA });
    await expect(card).toBeVisible();

    // quick add, then plan it into a week of the month
    await page.getByLabel('Quick add an idea').fill(QUICK_IDEA);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const quick = page.getByTestId('idea-card').filter({ hasText: QUICK_IDEA });
    await expect(quick).toBeVisible();
    await quick.getByRole('combobox', { name: /^Move/ }).click();
    await page.getByRole('option', { name: 'Week 2 (8-14)' }).click();
    await expect(
      page.getByTestId('ideas-w2').getByTestId('idea-card').filter({ hasText: QUICK_IDEA }),
    ).toBeVisible();
    await expect(page.getByTestId('plan-month')).toBeVisible();
    await page.getByRole('button', { name: 'Next month' }).click();
    await expect(page.getByTestId('ideas-w2').getByTestId('idea-card')).toHaveCount(0);
    await page.getByRole('button', { name: 'Previous month' }).click();
    await expect(page.getByTestId('idea-card').filter({ hasText: QUICK_IDEA })).toBeVisible();
    await axe(page);

    await card.getByRole('button', { name: 'Convert to post' }).click();
    await page.waitForURL(/\/studio\/content\/[0-9a-f-]{36}$/);
    postUrl = new URL(page.url()).pathname;
    await ready(page);
    await expect(page.getByTestId('post-status')).toHaveText('Draft');

    // write the post
    await page.getByLabel('Caption').fill('Spring is here: 20% off everything.');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();

    // our own save is not a concurrent change: once the refreshed post has landed (the editor is free again) no
    // conflict banner shows
    await expect(page.getByRole('checkbox', { name: /E2E Page/ })).toBeEnabled();
    await expect(page.getByTestId('conflict-banner')).toHaveCount(0);

    // the target picker: choose the brand's account
    await page.getByLabel(/E2E Page/).click();
    await expect(page.getByLabel(/E2E Page/)).toBeChecked();
    const variant = page.getByTestId('variant-card');
    await expect(variant).toHaveCount(1);
    await expect(variant).toContainText('E2E Page');
    await variant.getByLabel('Copy for this channel').fill('Spring is here (page copy)');
    await variant.getByRole('button', { name: 'Save channel copy' }).click();
    await expect(variant.getByLabel('Copy for this channel')).toHaveValue(
      'Spring is here (page copy)',
    );

    // dropping a channel that holds its own copy asks first; cancelling keeps it
    await page.getByLabel(/E2E Page/).click();
    const drop = page.getByRole('dialog');
    await expect(drop).toContainText('Remove E2E Page?');
    await drop.getByRole('button', { name: 'Cancel' }).click();
    await expect(drop).toHaveCount(0);
    await expect(variant).toHaveCount(1);
    await expect(page.getByRole('checkbox', { name: /E2E Page/ })).toBeChecked();

    // the channel preview counts characters against the channel limit
    await expect(variant.getByTestId('preview-count')).toContainText('of 5,000 characters');

    // due date and campaign are part of the post
    await page.getByLabel(/^Due/).fill('2027-03-01T10:00');
    await page.getByRole('combobox', { name: /^Campaign/ }).click();
    await page.getByRole('option', { name: CAMPAIGN }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    await page.reload();
    await ready(page);
    await expect(page.getByLabel(/^Due/)).toHaveValue('2027-03-01T10:00');

    // attach the clean media from the library
    await page.getByRole('button', { name: 'Attach media' }).click();
    const picker = page.getByTestId('media-picker');
    const asset = picker.getByTestId('picker-asset').filter({ hasText: ASSET });
    await asset.getByRole('button', { name: 'Versions' }).click();
    await asset.getByRole('button', { name: 'Attach version 1' }).click();
    await expect(page.getByTestId('post-media')).toContainText(ASSET);
    await expect(page.getByTestId('post-media')).toContainText('Version 1');

    // the channel can use its own media instead of the post media
    const channel = page.getByTestId('variant-card');
    await expect(channel).toContainText('Same as the post');
    await channel.getByRole('button', { name: 'Use own media' }).click();
    await expect(channel).toContainText('Own media');
    await channel.getByRole('button', { name: 'Use post media' }).click();
    await expect(channel).toContainText('Same as the post');

    await page.getByRole('button', { name: 'Check', exact: true }).click();
    await expect(page.getByTestId('variant-issues')).toContainText('test account');
    await axe(page);

    // submit: the post freezes and the approval route opens on the exact version
    await page.getByRole('button', { name: 'Submit for approval' }).click();
    await expect(page.getByTestId('post-status')).toHaveText('In review');
    await expect(page.getByTestId('readonly-banner')).toBeVisible();
    await expect(page.getByLabel('Caption')).toHaveAttribute('readonly', '');
    await expect(page.getByTestId('approval-steps')).toContainText('E2E review');
    await expect(page.getByTestId('approval-request')).toContainText('Pending');
    await expect(page.getByTestId('post-versions')).toContainText('Version 1');
    await expect(page.getByTestId('approval-history')).toContainText('Version 1');
    await axe(page);

    // the approver requests changes; resubmitting the same content is refused with a friendly message
    const approver = await session(browser, MEMBER);
    await approver.page.goto('/approvals/inbox');
    await ready(approver.page);
    await approver.page
      .getByTestId('inbox-item')
      .filter({ hasText: BRAND })
      .getByTestId('inbox-open')
      .click();
    await ready(approver.page);
    await approver.page.getByTestId('decision-request_changes').click();
    await approver.page.getByTestId('decision-reason').fill('Please change the caption');
    await approver.page.getByTestId('decision-submit').click();
    await expect(approver.page.getByTestId('request-status')).toHaveText('Changes requested');
    await approver.context.close();

    await page.reload();
    await ready(page);
    await expect(page.getByTestId('post-status')).toHaveText('Changes requested');
    await page.getByRole('button', { name: 'Resubmit for approval' }).click();
    await expect(
      page.getByText('This content was already reviewed. Change it before submitting it again.'),
    ).toBeVisible();
    await expect(page.getByTestId('post-status')).toHaveText('Changes requested');

    // after an edit the resubmission goes through as a new version
    await page.getByLabel('Caption').fill('Spring is here: 25% off everything.');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    // a material edit reopens the post for production, so it is a plain submission again
    await page.getByRole('button', { name: /submit for approval/i }).click();
    await expect(page.getByTestId('post-status')).toHaveText('In review');
    await expect(page.getByTestId('post-versions')).toContainText('Version 2');

    // the frozen versions can be opened and compared
    await page
      .getByTestId('version-row')
      .first()
      .getByRole('button', { name: 'Compare with previous' })
      .click();
    await expect(page.getByTestId('version-diff')).toContainText('Caption');
    await expect(page.getByTestId('version-diff')).toContainText('25% off');
    await page.keyboard.press('Escape');

    // withdraw: back to production, editable again
    await page.getByRole('button', { name: 'Withdraw submission' }).click();
    await expect(page.getByTestId('post-status')).toHaveText('In production');
    await expect(page.getByLabel('Caption')).not.toHaveAttribute('readonly', '');
    await expect(page.getByTestId('approval-history')).toContainText('Withdrawn');
    await context.close();
  });

  test('the post list filters, searches and links to the editor', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await page.goto('/studio/content');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Content' })).toBeVisible();
    const row = page.getByTestId('post-card').filter({ hasText: IDEA });
    await expect(row).toBeVisible();
    await expect(row).toContainText('1 channel');
    await expect(row.getByTestId('post-status')).toHaveText('In production');
    await axe(page);

    await page.goto('/studio/content?status=approved');
    await ready(page);
    await expect(page.getByTestId('post-card').filter({ hasText: IDEA })).toHaveCount(0);
    await page.goto(`/studio/content?q=${encodeURIComponent(IDEA)}`);
    await ready(page);
    await page.getByTestId('post-card').filter({ hasText: IDEA }).getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(`${postUrl}$`));
    await context.close();
  });

  test('the list pages from the server, and filters by brand and campaign', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await page.goto(`/studio/content?brandId=${ids.brand}`);
    await ready(page);
    // 25 seeded posts and the one made above: two pages of 20
    await expect(page.getByTestId('post-card')).toHaveCount(20);
    await expect(page.getByTestId('pager-status')).toHaveText('Page 1 of 2');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByTestId('pager-status')).toHaveText('Page 2 of 2');
    await expect(page.getByTestId('post-card')).toHaveCount(6);
    await expect(page).toHaveURL(/page=2/);
    await page.getByRole('button', { name: 'Previous' }).click();
    await expect(page.getByTestId('pager-status')).toHaveText('Page 1 of 2');

    // the campaign filter narrows the list to the post that was put in the campaign
    await page.getByRole('combobox', { name: 'Filter by campaign' }).click();
    await page.getByRole('option', { name: CAMPAIGN }).click();
    await expect(page.getByTestId('post-card')).toHaveCount(1);
    await expect(page.getByTestId('post-card')).toContainText(IDEA);
    await context.close();
  });

  test('a publish that needs a target selection shows the warning in the target picker', async ({
    browser,
  }) => {
    // Real path: the owner schedules an approved post through the API, the worker publishes it to the mock
    // provider, and the provider answers "target selection required". Only the schedule time is moved (as the
    // 3.6 acceptance suite does); nothing writes the failure.
    const adminToken = await kcAdminToken();
    const clients = (await jsonOf(
      await kcAdmin(`/clients?clientId=${WEB_CLIENT}`, adminToken),
    )) as {
      id: string;
    }[];
    const clientId = clients[0]!.id;
    const client = (await jsonOf(await kcAdmin(`/clients/${clientId}`, adminToken))) as Record<
      string,
      unknown
    >;
    const direct = client.directAccessGrantsEnabled as boolean;
    const set = (value: boolean) =>
      kcAdmin(`/clients/${clientId}`, adminToken, {
        method: 'PUT',
        body: JSON.stringify({ ...client, directAccessGrantsEnabled: value }),
      });
    expect((await set(true)).status).toBe(204);
    try {
      const orgId = psql(`SELECT ${orgOf(OWNER)}`);
      const owner = await apiAs(OWNER, orgId);
      const approver = await apiAs(MEMBER, orgId);

      const start = okBody(
        await owner.post('/social/accounts/connect', {
          provider: 'mock',
          loginHint: `ts-${MARK}`,
        }),
        201,
      );
      const redirect = await fetch(start.authorizationUrl, { redirect: 'manual' });
      const loc = new URL(redirect.headers.get('location') ?? '');
      const acct = okBody(
        await owner.post('/social/accounts/callback', {
          code: loc.searchParams.get('code'),
          state: loc.searchParams.get('state'),
        }),
      );
      okBody(
        await owner.patch(`/social/accounts/${acct.id}`, {
          expectedVersion: acct.version,
          brandId: ids.brand,
        }),
      );

      const title = `Target selection ${MARK}`;
      const created = okBody(
        await owner.post('/content/posts', {
          brandId: ids.brand,
          title,
          caption: 'Needs a Page',
          variants: [{ socialAccountId: acct.id }],
        }),
        201,
      );
      const submitted = okBody(await owner.post(`/content/posts/${created.id}/submit`, {}));
      const requests = okBody(await owner.get(`/content/posts/${created.id}/approvals`));
      okBody(
        await approver.post(`/approvals/requests/${requests.items[0].requestId}/decisions`, {
          decision: 'approve',
          resourceRevision: submitted.revision,
        }),
      );
      const approved = okBody(await owner.get(`/content/posts/${created.id}`));
      expect(approved.status).toBe('approved');
      const schedule = okBody(
        await owner.post(`/publishing/posts/${created.id}/schedules`, {
          versionId: approved.approvedVersionId,
          expectedRevision: approved.revision,
          localTime: '2030-06-01T10:00',
        }),
        201,
      );
      const jobId = schedule.jobs[0].id as string;
      await fetch(`${MOCK}/__control/script`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // scoped to this test's own provider account, so other publishing specs never consume it
        body: JSON.stringify({ outcomes: ['target_selection'], account: `ts-${MARK}` }),
      });
      psql(
        `UPDATE publishing_jobs SET run_at = now() - interval '1 second' WHERE id = ${q(jobId)}`,
      );
      await expect
        .poll(async () => okBody(await owner.get(`/publishing/jobs/${jobId}`)).status as string)
        .toBe('failed');

      const { context, page } = await session(browser, OWNER);
      await page.goto(`/studio/content/${created.id}`);
      await ready(page);
      const option = page
        .getByTestId('target-option')
        .filter({ has: page.getByRole('checkbox', { name: new RegExp(acct.displayName) }) });
      await expect(option.getByTestId('target-selection-required')).toBeVisible();
      await expect(page.getByTestId('publish-error').first()).toContainText(
        'cannot tell where to publish',
      );
      await axe(page);
      await context.close();
    } finally {
      await fetch(`${MOCK}/__control/script`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ outcomes: [], account: `ts-${MARK}` }),
      });
      await set(direct);
    }
  });

  test('a stale save keeps the unsaved edits and offers to keep or discard them', async ({
    browser,
  }) => {
    const first = await session(browser, OWNER);
    const second = await session(browser, OWNER);
    await first.page.goto(postUrl);
    await second.page.goto(postUrl);
    await ready(first.page);
    await ready(second.page);

    // tab 1 saves a new title: the post moves to a newer version under tab 2
    await first.page.getByLabel(/^Title/).fill(`${IDEA} (renamed)`);
    await first.page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(first.page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();

    // tab 2 still holds the old version: its save is refused with a friendly message, and its edit survives
    const caption = second.page.getByLabel('Caption');
    await caption.fill('My long unsaved caption');
    await second.page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(
      second.page.getByText(
        'Someone else changed this post. It was reloaded; review it and try again.',
      ),
    ).toBeVisible();
    await expect(second.page.getByTestId('conflict-banner')).toBeVisible();
    await expect(caption).toHaveValue('My long unsaved caption');
    await expect(second.page.getByLabel(/^Title/)).toHaveValue(IDEA);

    // keeping the edits applies them on top of the newer version
    await second.page.getByRole('button', { name: 'Keep my edits' }).click();
    await second.page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(second.page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    await second.page.reload();
    await ready(second.page);
    await expect(second.page.getByLabel('Caption')).toHaveValue('My long unsaved caption');
    await first.context.close();
    await second.context.close();
  });

  test('a member without Studio access sees no data and no way in', async ({ browser }) => {
    const { context, page } = await session(browser, MEMBER);
    for (const path of ['/studio/ideas', '/studio/media', '/studio/content']) {
      await page.goto(path);
      await ready(page);
      await expect(page.getByTestId('idea-card')).toHaveCount(0);
      await expect(page.getByTestId('asset-card')).toHaveCount(0);
      await expect(page.getByTestId('post-card')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^New / })).toHaveCount(0);
    }
    await page.goto(postUrl);
    await ready(page);
    await expect(page.getByTestId('approval-panel')).toHaveCount(0);
    await context.close();
  });
});

test.describe('Accessibility, RTL and mobile', () => {
  test('Arabic is right-to-left, translated and axe clean', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER, { locale: 'ar' });
    const titles: [string, string][] = [
      ['/studio/ideas', 'الأفكار'],
      ['/studio/media', 'مكتبة الوسائط'],
      ['/studio/content', 'المحتوى'],
      [postUrl, 'محرر المنشور'],
    ];
    for (const [path, title] of titles) {
      await page.goto(path);
      await ready(page);
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      if (path !== postUrl) await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
      await axe(page);
    }
    await context.close();
  });

  test('a phone viewport has no horizontal overflow', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER, { mobile: true });
    for (const path of ['/studio/ideas', '/studio/media', '/studio/content', postUrl]) {
      await page.goto(path);
      await ready(page);
      await noOverflow(page);
      await axe(page);
    }
    await context.close();
  });
});
