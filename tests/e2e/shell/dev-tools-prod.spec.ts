import { expect } from '@playwright/test';
import { test } from '../fixtures';
import { ready, seedPrefs } from './helpers';

/**
 * Runs only in the `prod-no-devtools` Playwright project, against a PRODUCTION build made WITHOUT
 * NEXT_PUBLIC_ENABLE_DEV_TOOLS (see the dev-tools gate in apps/web/src/lib/dev-tools.ts). The project exists only
 * when E2E_PROD_BASE_URL is set (`node scripts/e2e-stack.mjs` does all of it), so it is never "skipped".
 */
test.describe('production build without dev tools', () => {
  test('/components is a real 404', async ({ page }) => {
    const res = await page.goto('/components');
    expect(res?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Design system' })).toHaveCount(0);
  });

  test('the mock session is unusable: shell routes send you to /login, even with a role cookie', async ({
    page,
    context,
    baseURL,
  }) => {
    await seedPrefs(context, baseURL!, { role: 'owner' });
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login$/);
    await page.goto('/select-organization');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('login renders without the state-preview switcher', async ({ page }) => {
    await page.goto('/login');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to Plane');
    await expect(page.getByLabel('Preview state')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Invalid session' })).toHaveCount(0);
  });

  test('no design-system or role-preview markup anywhere in the served HTML', async ({
    request,
  }) => {
    for (const path of ['/login', '/dashboard', '/components']) {
      const html = await (await request.get(path)).text();
      expect(html, path).not.toContain('role-switch');
      expect(html, path).not.toContain('href="/components"');
    }
  });

  test('/health still responds', async ({ request }) => {
    expect((await request.get('/health')).status()).toBe(200);
  });
});
