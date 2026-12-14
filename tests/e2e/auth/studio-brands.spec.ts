import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { ready, seedPrefs, expectNoSeriousA11yViolations } from '../shell/helpers';
import { pickDate } from '../ui-controls';

/**
 * Studio brands and campaigns (task 3.1) against the REAL stack: Keycloak sign-in, web server actions, the API
 * (RLS, permissions) and Postgres. Org A has Owner A (owner) and Member A (employee, no Studio access).
 */
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const MARK = Date.now().toString(36);
const BRAND = `Acme ${MARK}`;
const CAMPAIGN = `Launch ${MARK}`;

test.describe.configure({ mode: 'serial' });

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

test('owner creates a brand and a campaign through the UI', async ({ browser }) => {
  const { context, page } = await session(browser, OWNER);

  await page.goto('/studio/brands');
  await ready(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Brands' })).toBeVisible();
  await page.getByRole('button', { name: 'New brand' }).first().click();
  const brandDialog = page.getByRole('dialog');
  await brandDialog.getByLabel(/^Name/).fill(BRAND);
  await brandDialog.getByLabel(/^Time zone/).fill('Africa/Cairo');
  await brandDialog.getByRole('button', { name: 'Create' }).click();
  const card = page.getByTestId('brand-card').filter({ hasText: BRAND });
  await expect(card).toBeVisible();
  await expect(card).toContainText('Africa/Cairo');
  await expect(card).toContainText('1 member');

  await page.goto('/studio/campaigns');
  await ready(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Campaigns' })).toBeVisible();
  await page.getByRole('button', { name: 'New campaign' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^Name/).fill(CAMPAIGN);
  await pickDate(dialog.getByLabel(/^Start date/), '2027-02-01');
  await pickDate(dialog.getByLabel(/^End date/), '2027-03-01');
  await dialog.getByLabel(/^Budget/).fill('1500.5');
  await dialog.getByLabel(/^Currency/).fill('usd');
  await dialog.getByLabel('Instagram').check({ force: true });
  await dialog.getByRole('button', { name: 'Create' }).click();
  const row = page.getByTestId('campaign-card').filter({ hasText: CAMPAIGN });
  await expect(row).toBeVisible();
  await expect(row).toContainText('1500.50 USD');
  await expect(row).toContainText('Instagram');
  await context.close();
});

test('a member without Studio access sees no data and no way in', async ({ browser }) => {
  const { context, page } = await session(browser, MEMBER);
  await page.goto('/studio/brands');
  await ready(page);
  await expect(page.getByTestId('brand-card')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New brand' })).toHaveCount(0);
  await context.close();
});

test.describe('Accessibility, RTL and mobile', () => {
  test('English: both pages and the dialog are axe clean', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    for (const path of ['/studio/brands', '/studio/campaigns']) {
      await page.goto(path);
      await ready(page);
      await expectNoSeriousA11yViolations(page);
    }
    await page.getByRole('button', { name: 'New campaign' }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expectNoSeriousA11yViolations(page);
    await context.close();
  });

  test('Arabic is right-to-left, translated and axe clean', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER, { locale: 'ar' });
    await page.goto('/studio/brands');
    await ready(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('العلامات التجارية');
    await expectNoSeriousA11yViolations(page);
    await page.goto('/studio/campaigns');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('الحملات');
    await expectNoSeriousA11yViolations(page);
    await context.close();
  });

  test('a phone viewport has no horizontal overflow', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER, { mobile: true });
    for (const path of ['/studio/brands', '/studio/campaigns']) {
      await page.goto(path);
      await ready(page);
      await noOverflow(page);
    }
    await context.close();
  });
});
