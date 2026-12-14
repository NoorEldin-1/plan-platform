import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { ready, seedPrefs, expectNoSeriousA11yViolations } from '../shell/helpers';

/**
 * Studio publishing screens (task 3.7b): calendar, queue, analytics and inbox against the REAL stack: Keycloak
 * sign-in, web server actions, the 3.6 publishing API and Postgres. Org A has Owner A (owner) and Member A
 * (employee, no Studio access).
 */
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';

const PAGES = [
  { path: '/studio/calendar', en: 'Calendar', ar: 'التقويم' },
  { path: '/studio/queue', en: 'Queue', ar: 'قائمة الانتظار' },
  { path: '/studio/analytics', en: 'Analytics', ar: 'التحليلات' },
  { path: '/studio/inbox', en: 'Inbox', ar: 'صندوق الوارد' },
] as const;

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
  // The sign-in page is driven by its English labels; the requested language applies afterwards.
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

test('owner reaches every publishing screen and moves between them', async ({ browser }) => {
  const { context, page } = await session(browser, OWNER);
  await page.goto('/studio/calendar');
  await ready(page);
  for (const p of PAGES) {
    await page
      .getByRole('navigation', { name: 'Studio sections' })
      .getByRole('link', { name: p.en, exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`${p.path}$`));
    await expect(page.getByRole('heading', { level: 1, name: p.en })).toBeVisible();
  }
  await context.close();
});

test('calendar switches between week and month and keeps the choice in the URL', async ({
  browser,
}) => {
  const { context, page } = await session(browser, OWNER);
  await page.goto('/studio/calendar?date=2026-12-14');
  await ready(page);
  await expect(page.getByTestId('calendar-grid').getByRole('listitem')).toHaveCount(7);
  await page.getByRole('button', { name: 'Month' }).click();
  await expect(page).toHaveURL(/view=month/);
  await expect(page.getByTestId('calendar-grid').getByRole('listitem')).toHaveCount(35);
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page).toHaveURL(/date=2027-01-14/);
  await context.close();
});

test('queue filters by state through the URL', async ({ browser }) => {
  const { context, page } = await session(browser, OWNER);
  await page.goto('/studio/queue?status=attention');
  await ready(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Queue' })).toBeVisible();
  // whatever the queue holds, nothing outside the attention states is listed
  for (const row of await page.getByTestId('queue-row').all()) {
    await expect(row).toHaveAttribute('data-status', /^(failed|reconciliation_required)$/);
  }
  await context.close();
});

test('inbox states every capability of each account as supported, unverified or unsupported', async ({
  browser,
}) => {
  const { context, page } = await session(browser, OWNER);
  await page.goto('/studio/inbox');
  await ready(page);
  for (const card of await page.getByTestId('inbox-account').all()) {
    for (const key of ['inbox-messages', 'inbox-comments']) {
      await expect(card.getByTestId(key)).toHaveAttribute(
        'data-state',
        /^(verified|not_verified|unsupported)$/,
      );
    }
  }
  await context.close();
});

test('a member without Studio access sees no publishing data and no actions', async ({
  browser,
}) => {
  const { context, page } = await session(browser, MEMBER);
  for (const p of PAGES) {
    await page.goto(p.path);
    await ready(page);
    await expect(page.getByTestId('calendar-chip')).toHaveCount(0);
    await expect(page.getByTestId('queue-row')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Schedule a post' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  }
  await context.close();
});

test.describe('Accessibility, RTL and mobile', () => {
  test('English: every screen is axe clean', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    for (const p of PAGES) {
      await page.goto(p.path);
      await ready(page);
      await expect(page.getByRole('heading', { level: 1, name: p.en })).toBeVisible();
      await expectNoSeriousA11yViolations(page);
    }
    await context.close();
  });

  test('Arabic is right-to-left, translated and axe clean', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER, { locale: 'ar' });
    for (const p of PAGES) {
      await page.goto(p.path);
      await ready(page);
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      await expect(page.getByRole('heading', { level: 1, name: p.ar })).toBeVisible();
      await expectNoSeriousA11yViolations(page);
    }
    await context.close();
  });

  test('a phone viewport has no horizontal overflow and stays axe clean', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER, { mobile: true });
    for (const p of PAGES) {
      await page.goto(p.path);
      await ready(page);
      await noOverflow(page);
      await expectNoSeriousA11yViolations(page);
    }
    await context.close();
  });
});
