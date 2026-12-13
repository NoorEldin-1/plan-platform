import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { settleAnimations } from '../axe-settle';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';

/**
 * Studio ideas, media library and the post editor (task 3.7c) against the REAL stack: Keycloak sign-in, web server
 * actions, the API (RLS, permissions, the approval engine, the file scan worker) and Postgres.
 *
 * Seed (SQL, as the other auth specs do): a brand with two connected accounts, one of which recorded a
 * `target_selection_required` failure, and a one-step approval route whose approver is Member A. Everything else
 * (idea, asset upload, post, submission) is done through the UI.
 */
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const MARK = `e2e${Date.now().toString(36)}`;
const BRAND = `Studio C ${MARK}`;
const IDEA = `Spring idea ${MARK}`;
const ASSET = `Hero ${MARK}`;
const TEMPLATE_KEY = `content-c-${MARK}`;
const ROLE_KEY = `content-c-reviewer-${MARK}`;

const ids = {
  brand: randomUUID(),
  page: randomUUID(),
  multi: randomUUID(),
  template: randomUUID(),
  role: randomUUID(),
};

const PNG = (fill: number): Buffer =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, fill),
  ]);

test.describe.configure({ mode: 'serial' });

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
    INSERT INTO social_accounts (id, organization_id, provider, account_type, provider_account_id, display_name, test_mode, brand_id, connected_by_membership_id, last_error_code)
      VALUES (${q(ids.multi)}, ${org}, 'mock', 'test', ${q(`multi-${MARK}`)}, 'E2E Multi', true, ${q(ids.brand)}, ${owner}, 'target_selection_required');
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
    const card = page.getByTestId('ideas-open').getByTestId('idea-card').filter({ hasText: IDEA });
    await expect(card).toBeVisible();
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

    // the target picker: a grant that needs a target selection is explained and cannot be chosen
    const multi = page.getByLabel(/E2E Multi/);
    await expect(multi).toBeDisabled();
    await expect(page.getByTestId('target-selection-required')).toContainText(
      'more than one page, location or board',
    );
    await page.getByLabel(/E2E Page/).check();
    const variant = page.getByTestId('variant-card');
    await expect(variant).toHaveCount(1);
    await expect(variant).toContainText('E2E Page');
    await variant.getByLabel('Copy for this channel').fill('Spring is here (page copy)');
    await variant.getByRole('button', { name: 'Save channel copy' }).click();
    await expect(variant.getByLabel('Copy for this channel')).toHaveValue(
      'Spring is here (page copy)',
    );

    // attach the clean media from the library
    await page.getByRole('button', { name: 'Attach media' }).click();
    const picker = page.getByTestId('media-picker');
    await picker
      .getByRole('listitem')
      .filter({ hasText: ASSET })
      .getByRole('button', { name: 'Attach' })
      .click();
    await expect(page.getByTestId('post-media')).toContainText(ASSET);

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
