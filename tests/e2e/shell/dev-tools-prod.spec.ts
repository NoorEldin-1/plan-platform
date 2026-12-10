import { expect, test } from '@playwright/test';
import { ready, seedPrefs } from './helpers';

/**
 * Runs only against a PRODUCTION build made WITHOUT NEXT_PUBLIC_ENABLE_DEV_TOOLS (see the dev-tools gate in
 * apps/web/src/lib/dev-tools.ts):
 *   pnpm --filter @plan/web build && pnpm --filter @plan/web start --port 3101
 *   E2E_PROD_BASE_URL=http://localhost:3101 pnpm exec playwright test tests/e2e/shell/dev-tools-prod.spec.ts
 */
const PROD = process.env.E2E_PROD_BASE_URL;

test.describe('production build without dev tools', () => {
  test.skip(!PROD, 'set E2E_PROD_BASE_URL to a production server started without NEXT_PUBLIC_ENABLE_DEV_TOOLS');
  test.use({ baseURL: PROD });

  test('/components is a real 404', async ({ page }) => {
    const res = await page.goto('/components');
    expect(res?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Design system' })).toHaveCount(0);
  });

  test('the mock session is unusable: shell routes send you to /login, even with a role cookie', async ({ page, context, baseURL }) => {
    await seedPrefs(context, baseURL!, { role: 'owner' });
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login$/);
    await page.goto('/select-organization');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('login renders without the state-preview switcher', async ({ page }) => {
    await page.goto('/login');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to PLAN');
    await expect(page.getByLabel('Preview state')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Invalid session' })).toHaveCount(0);
  });

  test('no design-system or role-preview markup anywhere in the served HTML', async ({ request }) => {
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
