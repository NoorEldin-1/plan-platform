import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { settleAnimations } from '../axe-settle';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';
import { choose } from '../ui-controls';

/**
 * Content approvals (task 3.3) against the REAL stack: Keycloak sign-in, web server actions, the API (RLS, the
 * approval engine, the content hooks) and Postgres.
 *
 * Seed (SQL, as the other auth specs do): the Studio editor is task 3.7, so a brand with a connected account and a
 * post that was submitted for review (a frozen version with its real content hash) are inserted directly. The
 * brand routes its content through a one-step template whose approver is Member A, so the specs do not depend on
 * the team lead / marketing roles other specs hand out. The approval request itself is opened through the UI by
 * Owner A, who froze the version: the content hook binds it to that exact version.
 */
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const MARK = `e2e${Date.now().toString(36)}`;
const TEMPLATE_KEY = `content-${MARK}`;
const TEMPLATE_NAME = `E2E content route ${MARK}`;
const ROLE_KEY = `content-reviewer-${MARK}`;
const TITLE = `Spring launch ${MARK}`;

const ids = {
  brand: randomUUID(),
  account: randomUUID(),
  post: randomUUID(),
  version: randomUUID(),
  template: randomUUID(),
  role: randomUUID(),
};
let requestId = '';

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

/** Same canonical form as the API (sorted keys), so the hash below is the one the API recomputes. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const o = value as Record<string, unknown>;
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

const ARABIC_COPY = 'إطلاق الربيع: خصم ٢٠٪ على كل المنتجات هذا الأسبوع';
const snapshot = {
  schema: 1,
  postId: ids.post,
  brandId: ids.brand,
  revision: 1,
  title: TITLE,
  brief: 'Seasonal campaign',
  caption: 'Spring is here: 20% off everything this week.',
  variants: [
    {
      socialAccountId: ids.account,
      provider: 'mock',
      accountType: 'test',
      accountName: 'Acme Instagram',
      copy: 'Spring is here: 20% off everything this week.\n#spring',
      media: [
        {
          assetId: randomUUID(),
          assetVersionId: randomUUID(),
          versionNo: 3,
          fileId: randomUUID(),
          fileName: 'spring-hero.png',
          mimeType: 'image/png',
          sizeBytes: 204800,
          sha256: createHash('sha256').update('spring-hero').digest('hex'),
          kind: 'image',
        },
      ],
    },
    {
      socialAccountId: randomUUID(),
      provider: 'mock',
      accountType: 'test',
      accountName: 'Acme Arabic',
      copy: ARABIC_COPY,
      media: [],
    },
  ],
};
const CONTENT_HASH = createHash('sha256').update(canonicalJson(snapshot)).digest('hex');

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
      VALUES (${q(ids.brand)}, ${org}, ${q(`Acme ${MARK}`)}, 'Africa/Cairo', ${owner});
    INSERT INTO social_accounts (id, organization_id, provider, account_type, provider_account_id, display_name, test_mode, brand_id, connected_by_membership_id)
      VALUES (${q(ids.account)}, ${org}, 'mock', 'test', ${q(`acct-${MARK}`)}, 'Acme Instagram', true, ${q(ids.brand)}, ${owner});
    INSERT INTO content_posts (id, organization_id, brand_id, title, brief, caption, status, owner_membership_id, created_by_membership_id, revision)
      VALUES (${q(ids.post)}, ${org}, ${q(ids.brand)}, ${q(TITLE)}, 'Seasonal campaign', ${q(snapshot.caption)}, 'in_production', ${owner}, ${owner}, 1);
    INSERT INTO content_versions (id, organization_id, post_id, version_no, revision, snapshot, content_hash, frozen_by_membership_id)
      VALUES (${q(ids.version)}, ${org}, ${q(ids.post)}, 1, 1, ${q(JSON.stringify(snapshot))}::jsonb, ${q(CONTENT_HASH)}, ${owner});
    UPDATE content_posts SET status = 'in_review', current_version_id = ${q(ids.version)} WHERE id = ${q(ids.post)};
    INSERT INTO approval_templates (id, organization_id, key, name, resource_type, latest_version)
      VALUES (${q(ids.template)}, ${org}, ${q(TEMPLATE_KEY)}, ${q(TEMPLATE_NAME)}, 'content_post', 1);
    INSERT INTO approval_template_versions (organization_id, template_id, version, definition)
      VALUES (${org}, ${q(ids.template)}, 1, replace(${q(JSON.stringify(definition))}, '__MEMBER__', ${member}::text)::jsonb);
    INSERT INTO content_approval_settings (organization_id, brand_id, template_key, updated_by_membership_id)
      VALUES (${org}, ${q(ids.brand)}, ${q(TEMPLATE_KEY)}, ${owner});`);
}

/** A role that can only read and decide approvals, for Member A during this spec (removed again at the end). */
function grantReviewer(): void {
  const org = orgOf(MEMBER);
  psql(`
    INSERT INTO roles (id, organization_id, key, name, is_system)
      VALUES (${q(ids.role)}, ${org}, ${q(ROLE_KEY)}, 'E2E content reviewer', false);
    INSERT INTO role_permissions (organization_id, role_id, permission_id)
      SELECT ${org}, ${q(ids.role)}, p.id FROM permissions p WHERE p.key IN ('approval.read', 'approval.decide');
    INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type)
      VALUES (${org}, ${membership(MEMBER)}, ${q(ids.role)}, 'organization');`);
}
function revokeReviewer(): void {
  psql(`
    DELETE FROM membership_role_grants WHERE role_id = ${q(ids.role)};
    DELETE FROM role_permissions WHERE role_id = ${q(ids.role)};
    DELETE FROM roles WHERE id = ${q(ids.role)};`);
}

test.afterAll(() => {
  try {
    revokeReviewer();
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

const previewUrl = (): string => `/approvals/content/${requestId}`;

async function axe(page: Page): Promise<void> {
  await settleAnimations(page);
  await expectNoSeriousA11yViolations(page);
}

test.describe('Content approval preview with a real Keycloak session', () => {
  test('the author submits the frozen version; the request is bound to it and the author cannot decide', async ({
    browser,
  }) => {
    seed();
    const { context, page } = await session(browser, OWNER);
    await page.goto('/approvals/mine');
    await ready(page);
    await page.getByTestId('new-request').click();
    const dialog = page.getByRole('dialog');
    await choose(dialog.getByTestId('submit-template'), {
      label: `${TEMPLATE_NAME} (content_post)`,
    });
    await dialog.getByTestId('submit-resource-id').fill(ids.post);
    await dialog.getByTestId('submit-revision').fill('1');
    await dialog.getByTestId('submit-data').fill('{}');
    await dialog.getByRole('button', { name: 'Submit', exact: true }).click();
    await Promise.race([
      page.waitForURL(/\/approvals\/requests\/[0-9a-f-]{36}$/),
      dialog
        .getByRole('alert')
        .waitFor()
        .then(async () => {
          throw new Error(`submit refused: ${await dialog.getByRole('alert').innerText()}`);
        }),
    ]);
    requestId = page.url().split('/').pop()!;
    await ready(page);

    // the request carries the exact version and fingerprint it was bound to
    await expect(page.getByTestId('submitted-data')).toContainText(ids.version);
    await expect(page.getByTestId('submitted-data')).toContainText(CONTENT_HASH);
    await page.getByTestId('open-content-preview').click();
    await expect(page).toHaveURL(new RegExp(`${previewUrl()}$`));
    await ready(page);

    await expect(page.getByTestId('content-title')).toHaveText(TITLE);
    await expect(page.getByTestId('content-version')).toHaveText('Version 1');
    await expect(page.getByTestId('verified-badge')).toBeVisible();
    await expect(page.getByTestId('content-hash')).toHaveText(CONTENT_HASH.slice(0, 16));
    await expect(page.getByTestId('frozen-variant')).toHaveCount(2);
    await expect(page.getByTestId('variant-copy').first()).toContainText('20% off everything');
    await expect(page.getByTestId('variant-copy').nth(1)).toHaveText(ARABIC_COPY);
    await expect(page.getByTestId('frozen-media')).toContainText('spring-hero.png');
    await expect(page.getByTestId('frozen-media')).toContainText('asset version 3');
    await expect(page.getByTestId('stale-banner')).toHaveCount(0);
    // separation of duties: whoever froze and submitted the version cannot decide it
    await expect(page.getByTestId('decision-panel')).toHaveCount(0);
    await expect(page.getByTestId('decision-panel-off')).toBeVisible();
    await axe(page);
    await context.close();
  });

  test('the approver finds it in the inbox with its description and opens the exact version', async ({
    browser,
  }) => {
    grantReviewer();
    const { context, page } = await session(browser, MEMBER);
    await page.goto('/approvals/inbox');
    await ready(page);
    const item = page.getByTestId('inbox-item').filter({ hasText: TITLE });
    await expect(item).toBeVisible();
    await expect(item.getByTestId('inbox-content-kind')).toHaveText('Content');
    await expect(item).toContainText(`Acme ${MARK} · version 1 · 2 channels`);
    await axe(page);

    await item.getByTestId('inbox-open').click();
    await expect(page).toHaveURL(new RegExp(`${previewUrl()}$`));
    await ready(page);
    await expect(page.getByTestId('content-title')).toHaveText(TITLE);
    await expect(page.getByTestId('frozen-variant')).toHaveCount(2);
    await expect(page.getByTestId('decision-panel')).toBeVisible();
    await axe(page);
    await context.close();
  });

  test('Arabic is right-to-left, translated and axe clean', async ({ browser }) => {
    const { context, page } = await session(browser, MEMBER, { locale: 'ar' });
    await page.goto('/approvals/inbox');
    await ready(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByTestId('inbox-content-kind')).toHaveText('محتوى');
    await axe(page);
    await page.goto(previewUrl());
    await ready(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByTestId('content-version')).toHaveText('الإصدار 1');
    await expect(page.getByTestId('variant-copy').nth(1)).toHaveText(ARABIC_COPY);
    await expect(page.getByTestId('variant-copy').nth(1)).toHaveAttribute('dir', 'auto');
    await axe(page);
    await context.close();
  });

  test('a phone viewport has no horizontal overflow and stays accessible', async ({ browser }) => {
    const { context, page } = await session(browser, MEMBER, { mobile: true });
    for (const path of ['/approvals/inbox', previewUrl()]) {
      await page.goto(path);
      await ready(page);
      await noOverflow(page);
    }
    await expect(page.getByTestId('decision-panel')).toBeVisible();
    await axe(page);
    await context.close();
  });

  test('approving the version approves exactly that version of the post', async ({ browser }) => {
    const { context, page } = await session(browser, MEMBER);
    await page.goto(previewUrl());
    await ready(page);
    await page.getByTestId('decision-submit').click();
    await expect(page.getByTestId('request-status')).toHaveText('Approved');
    await expect(page.getByTestId('decision-panel-off')).toBeVisible();

    // the post moved to approved and is bound to the frozen version
    const row = psql(
      `SELECT status || '|' || (approved_version_id = ${q(ids.version)})::text || '|' || (current_version_id = ${q(ids.version)})::text FROM content_posts WHERE id = ${q(ids.post)}`,
    );
    expect(row).toBe('approved|true|true');
    await axe(page);
    await context.close();

    // the author still sees what was approved, byte for byte
    const owner = await session(browser, OWNER);
    await owner.page.goto(previewUrl());
    await ready(owner.page);
    await expect(owner.page.getByTestId('request-status')).toHaveText('Approved');
    await expect(owner.page.getByTestId('content-hash')).toHaveText(CONTENT_HASH.slice(0, 16));
    await expect(owner.page.getByTestId('verified-badge')).toBeVisible();
    await owner.context.close();
  });

  test('someone with no part in the request gets a not-found page, not the content', async ({
    browser,
  }) => {
    revokeReviewer();
    const { context, page } = await session(browser, MEMBER);
    const res = await page.goto(previewUrl());
    await page.waitForLoadState('domcontentloaded');
    expect(res?.status()).toBeLessThan(500);
    await expect(page.getByTestId('content-title')).toHaveCount(0);
    await expect(page.getByText(TITLE)).toHaveCount(0);
    await context.close();
  });
});
