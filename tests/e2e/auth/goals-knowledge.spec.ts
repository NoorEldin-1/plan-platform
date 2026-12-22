import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { settleAnimations } from '../axe-settle';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';
import { choose, pickDate } from '../ui-controls';

/**
 * Goals / OKRs and the knowledge base (task 3.13) against the REAL stack: Keycloak sign-in, web server actions, the
 * API (RLS, permission filters, full-text search) and Postgres. Fixtures are inserted with SQL like the other auth
 * specs; creating, checking in, reviewing and searching go through the real UI and API.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const OTHER_ORG_OWNER = 'ownerB@orgb.test';
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const WORD = `zephyr${MARK.toLowerCase()}`;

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
const membershipOf = (email: string): string =>
  psql(
    `SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(email)}) LIMIT 1`,
  );
const richBody = (text: string): string =>
  JSON.stringify({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  });

let objectiveId = '';
let publishedId = '';
let draftId = '';
const OBJECTIVE = `Okr fixture ${MARK}`;
const PUBLISHED = `Brand guide ${MARK}`;
const DRAFT = `Draft playbook ${MARK}`;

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
  options: { locale?: 'en' | 'ar'; theme?: 'light' | 'dark'; mobile?: boolean } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(
    options.mobile ? { viewport: { width: 375, height: 800 }, hasTouch: true } : {},
  );
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await signIn(page, email);
  await seedPrefs(context, BASE, {
    locale: options.locale ?? 'en',
    theme: options.theme ?? 'light',
  });
  return { context, page };
}

const noOverflow = async (page: Page): Promise<void> => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
};

const open = async (page: Page, path: string): Promise<void> => {
  await page.goto(path);
  await ready(page);
};

test.beforeAll(() => {
  const owner = membershipOf(OWNER);
  const org = `(SELECT organization_id FROM memberships WHERE id = ${q(owner)})`;
  objectiveId = psql(`
    INSERT INTO objectives (organization_id, title, owner_membership_id, period_start, period_end, status, created_by_membership_id)
    SELECT ${org}, ${q(OBJECTIVE)}, ${q(owner)}, '2026-10-01', '2027-03-31', 'active', ${q(owner)}
    RETURNING id`).split('\n')[0]!;
  psql(`
    INSERT INTO key_results (organization_id, objective_id, title, start_value, target_value, current_value, owner_membership_id)
    SELECT ${org}, ${q(objectiveId)}::uuid, 'Qualified leads ${MARK}', 0, 100, 10, ${q(owner)}`);
  psql(`
    INSERT INTO key_results (organization_id, objective_id, title, start_value, target_value, current_value, owner_membership_id)
    SELECT ${org}, ${q(objectiveId)}::uuid, 'Owner-only result ${MARK}', 0, 10, 0, ${q(owner)}`);
  publishedId = psql(`
    INSERT INTO knowledge_documents (organization_id, kind, title, body, body_text, status, author_membership_id, published_at)
    SELECT ${org}, 'document', ${q(PUBLISHED)}, ${q(richBody(`Typography and ${WORD} colors`))}::jsonb, ${q(`Typography and ${WORD} colors`)}, 'published', ${q(owner)}, now()
    RETURNING id`).split('\n')[0]!;
  draftId = psql(`
    INSERT INTO knowledge_documents (organization_id, kind, title, body, body_text, status, author_membership_id)
    SELECT ${org}, 'article', ${q(DRAFT)}, ${q(richBody(`Internal ${WORD} plan`))}::jsonb, ${q(`Internal ${WORD} plan`)}, 'draft', ${q(owner)}
    RETURNING id`).split('\n')[0]!;
});

test.describe('Goals', () => {
  test('owner creates an objective, adds a key result and activates it', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await expect(page.locator('a[data-nav="goals"]')).toBeVisible();
    await open(page, '/goals');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Goals');
    await expect(page.getByTestId('objective-row').filter({ hasText: OBJECTIVE })).toBeVisible();

    const title = `Created in UI ${MARK}`;
    await page.getByTestId('new-objective').click();
    await page.locator('#gl-title').fill(title);
    await pickDate(page.locator('#gl-start'), '2027-01-01');
    await pickDate(page.locator('#gl-end'), '2027-03-31');
    await page.getByRole('button', { name: 'Create goal' }).click();
    await expect(page).toHaveURL(/\/goals\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
    // Cannot activate without a key result.
    await expect(page.getByTestId('activate')).toBeDisabled();

    await page.locator('#kr-title').fill('Signed contracts');
    await page.locator('#kr-target').fill('20');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(
      page.getByTestId('key-result').filter({ hasText: 'Signed contracts' }),
    ).toBeVisible();
    await page.getByTestId('activate').click();
    await expect(page.getByText('Active').first()).toBeVisible();
    await context.close();
  });

  test('a key result owner checks in and progress is recomputed', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, `/goals/${objectiveId}`);
    await expect(page.getByTestId('key-result')).toHaveCount(2);
    const row = page.getByTestId('key-result').filter({ hasText: `Qualified leads ${MARK}` });
    await row.getByLabel('Current value').fill('40');
    await choose(row.getByLabel('Confidence'), 'at_risk');
    await row.getByLabel('Note').fill('Campaign started');
    await row.getByRole('button', { name: 'Check in', exact: true }).click();
    await expect(page.getByText('Check-in recorded')).toBeVisible();
    await expect
      .poll(() =>
        psql(
          `SELECT current_value::int FROM key_results WHERE title = ${q(`Qualified leads ${MARK}`)}`,
        ),
      )
      .toBe('40');
    await page.reload();
    await ready(page);
    await expect(row).toContainText('40%');
    await expect(row).toContainText('At risk');
    await context.close();
  });

  test('an employee has no goal access by default: no nav item, no data', async ({ browser }) => {
    const { context, page } = await session(browser, MEMBER);
    await expect(page.locator('a[data-nav="goals"]')).toHaveCount(0);
    await open(page, '/goals');
    await expect(page.getByTestId('objective-row')).toHaveCount(0);
    await expect(page.getByText(OBJECTIVE)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /access/i }).first()).toBeVisible();
    await context.close();
  });

  test('another organization cannot open the objective', async ({ browser }) => {
    const { context, page } = await session(browser, OTHER_ORG_OWNER);
    await open(page, `/goals/${objectiveId}`);
    await expect(page.getByRole('heading', { name: 'Page not found' }).first()).toBeAttached();
    await expect(page.getByText(OBJECTIVE)).toHaveCount(0);
    await open(page, '/goals');
    await expect(page.getByText(OBJECTIVE)).toHaveCount(0);
    await context.close();
  });
});

test.describe('Knowledge and files', () => {
  test('owner searches and sees drafts; a member without knowledge access sees nothing', async ({
    browser,
  }) => {
    const owner = await session(browser, OWNER);
    await open(owner.page, `/knowledge?q=${WORD}`);
    await expect(owner.page.getByTestId('search-hit')).toHaveCount(2);
    await owner.context.close();

    // An employee holds no knowledge permission by default: no nav item, no data, and record URLs are refused.
    const member = await session(browser, MEMBER);
    await expect(member.page.locator('a[data-nav="knowledge"]')).toHaveCount(0);
    await open(member.page, `/knowledge?q=${WORD}`);
    await expect(member.page.getByTestId('search-hit')).toHaveCount(0);
    await expect(member.page.getByText(PUBLISHED)).toHaveCount(0);
    await expect(member.page.getByRole('heading', { name: /access/i }).first()).toBeVisible();
    await open(member.page, `/knowledge/${draftId}`);
    await expect(member.page.getByText(DRAFT)).toHaveCount(0);
    await open(member.page, `/knowledge/${publishedId}`);
    await expect(member.page.getByTestId('document-body')).toHaveCount(0);
    await member.context.close();

    const other = await session(browser, OTHER_ORG_OWNER);
    await open(other.page, `/knowledge?q=${WORD}`);
    await expect(other.page.getByTestId('search-hit')).toHaveCount(0);
    await open(other.page, `/knowledge/${publishedId}`);
    await expect(
      other.page.getByRole('heading', { name: 'Page not found' }).first(),
    ).toBeAttached();
    await other.context.close();
  });

  test('owner writes an article and submits it; the author cannot approve it', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, '/knowledge');
    await page.locator('#kb-doc-title').fill(`Article ${MARK}`);
    await choose(page.locator('#kb-doc-kind'), 'article');
    await page.locator('#kb-doc-body').fill('First paragraph.\n\nSecond paragraph.');
    await page.getByRole('button', { name: 'Create', exact: true }).first().click();
    await expect(page).toHaveURL(/\/knowledge\/[0-9a-f-]{36}$/);
    await expect(page.getByText('Draft').first()).toBeVisible();
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(page.getByText('In review').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve and publish' })).toHaveCount(0);
    await context.close();
  });

  test('files page lists attachments of readable documents (empty state here)', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, '/files');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Files');
    await context.close();
  });
});

const PAGES = (): string[] => [
  '/goals',
  `/goals/${objectiveId}`,
  '/knowledge',
  `/knowledge/${publishedId}`,
  '/files',
];

test.describe('Accessibility, RTL and mobile', () => {
  test('English desktop, light and dark: axe clean', async ({ browser }) => {
    for (const theme of ['light', 'dark'] as const) {
      const { context, page } = await session(browser, OWNER, { theme });
      for (const path of PAGES()) {
        await open(page, path);
        await settleAnimations(page);
        await expectNoSeriousA11yViolations(page);
      }
      await context.close();
    }
  });

  test('Arabic is right-to-left, translated and axe clean', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER, { locale: 'ar' });
    await open(page, '/goals');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('الأهداف');
    await open(page, '/knowledge');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('المعرفة');
    await open(page, '/files');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('الملفات');
    for (const path of PAGES()) {
      await open(page, path);
      await settleAnimations(page);
      await expectNoSeriousA11yViolations(page);
    }
    await context.close();
  });

  test('mobile: no horizontal overflow in English and Arabic, axe clean', async ({ browser }) => {
    for (const locale of ['en', 'ar'] as const) {
      const { context, page } = await session(browser, OWNER, { locale, mobile: true });
      for (const path of PAGES()) {
        await open(page, path);
        await settleAnimations(page);
        await noOverflow(page);
        await expectNoSeriousA11yViolations(page);
      }
      await context.close();
    }
  });
});
