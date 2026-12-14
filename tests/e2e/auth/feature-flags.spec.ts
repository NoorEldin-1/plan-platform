import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { settleAnimations } from '../axe-settle';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';

/**
 * Tenant feature flags (task 4.6a) against the REAL stack: an owner signs in, the flag override is written to
 * Postgres with SQL (the admin screen is task 4.6b), and the flagged sidebar entry (`/ai`) hides and shows again.
 * The API answers 404 FEATURE_DISABLED for the feature itself; this spec covers the navigation the session shapes.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';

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

const orgId = (): string =>
  psql(
    `SELECT m.organization_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower('${OWNER}') LIMIT 1`,
  );
const setFlag = (key: string, enabled: boolean): void => {
  psql(
    `INSERT INTO tenant_feature_flags (organization_id, key, enabled) VALUES ('${orgId()}', '${key}', ${enabled}) ON CONFLICT (organization_id, key) DO UPDATE SET enabled = EXCLUDED.enabled`,
  );
};
const clearFlag = (key: string): void => {
  psql(`DELETE FROM tenant_feature_flags WHERE organization_id = '${orgId()}' AND key = '${key}'`);
};

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await ready(page);
  await page.getByRole('button', { name: /Continue with SSO/ }).click();
  await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill(OWNER);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function session(
  browser: Browser,
  options: { locale?: 'en' | 'ar'; mobile?: boolean } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(
    options.mobile ? { viewport: { width: 375, height: 800 }, hasTouch: true } : {},
  );
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await signIn(page);
  await seedPrefs(context, BASE, { locale: options.locale ?? 'en', theme: 'light' });
  return { context, page };
}

test.afterEach(() => {
  clearFlag('ai');
  clearFlag('automation');
});

/**
 * The web server keeps flag answers for up to FEATURE_FLAGS_CACHE_TTL_MS (default 3 s), so after a direct database
 * edit the page is reloaded until it reflects the change (bounded, not a retry of a failing assertion).
 */
async function expectNavCount(page: Page, nav: string, count: number): Promise<void> {
  await expect
    .poll(
      async () => {
        await page.reload();
        await ready(page);
        return page.locator(`nav.sidebar [data-nav="${nav}"]`).count();
      },
      { timeout: 20_000 },
    )
    .toBe(count);
}

test('a flagged navigation entry hides when the flag is off and returns when it is cleared', async ({
  browser,
}) => {
  const { context, page } = await session(browser);
  try {
    await page.goto('/dashboard');
    await ready(page);
    await expect(page.locator('nav.sidebar [data-nav="automation"]')).toBeVisible();
    // The AI screen is not built yet: its entry stays out of the sidebar whatever the flag says.
    await expect(page.locator('nav.sidebar [data-nav="ai"]')).toHaveCount(0);

    setFlag('automation', false);
    await expectNavCount(page, 'automation', 0);
    // Only the switched-off feature disappears.
    await expect(page.locator('nav.sidebar [data-nav="projects"]')).toBeVisible();

    clearFlag('automation');
    await expectNavCount(page, 'automation', 1);
  } finally {
    await context.close();
  }
});

test('the flagged page itself is a 404 by URL while the flag is off', async ({ browser }) => {
  const { context, page } = await session(browser);
  try {
    await page.goto('/ai');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1, name: /not found/i })).toHaveCount(0);

    setFlag('ai', false);
    await expect
      .poll(
        async () => {
          await page.goto('/ai');
          await ready(page);
          return page.getByRole('heading', { name: /not found/i }).count();
        },
        { timeout: 20_000 },
      )
      .toBeGreaterThan(0);
    // Another flagged area (automation) is unaffected.
    await page.goto('/automation');
    await ready(page);
    await expect(page.getByRole('heading', { name: /not found/i })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('Arabic on a phone: the entry is hidden too and the page stays accessible', async ({
  browser,
}) => {
  setFlag('ai', false);
  const { context, page } = await session(browser, { locale: 'ar', mobile: true });
  try {
    await page.goto('/dashboard');
    await ready(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expectNavCount(page, 'ai', 0);
    await expect(page.locator('nav.sidebar [data-nav="projects"]')).toBeVisible();
    await settleAnimations(page);
    await expectNoSeriousA11yViolations(page);
  } finally {
    await context.close();
  }
});
