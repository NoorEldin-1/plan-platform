import { expect } from '@playwright/test';
import { test } from '../fixtures';
import { ready } from '../shell/helpers';

/**
 * Task 4.10: the small E2E subset of the CI `prod-like` job. Runs only in the `prod-like` Playwright project, which
 * exists only when E2E_PROD_LIKE_BASE_URL is set (infrastructure/prod/ci/prod-like.sh): the production images behind
 * nginx with a self-signed CA (trusted by the browser and by Node), the production Keycloak realm, a fresh database.
 * Nothing is mocked and the browser never ignores certificate errors.
 */
const AUTH_ORIGIN = process.env.E2E_PROD_LIKE_AUTH_URL ?? '';
// Keycloak administration is reachable only on the loopback listener (never through the public identity host).
const ADMIN_ORIGIN = process.env.E2E_PROD_LIKE_KC_ADMIN_URL ?? '';
const ADMIN_USER = process.env.E2E_PROD_LIKE_KC_ADMIN ?? '';
const ADMIN_PASSWORD = process.env.E2E_PROD_LIKE_KC_ADMIN_PASSWORD ?? '';
const EMAIL = `prodlike-${Date.now()}@example.com`;
const PASSWORD = 'Prod-like-Sign1n-Check!';

/**
 * Creates one verified user in the production realm through the Keycloak admin API on the loopback administration
 * listener (no demo users exist in the production realm).
 */
async function createRealmUser(): Promise<void> {
  const token = await fetch(`${ADMIN_ORIGIN}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'admin-cli',
      username: ADMIN_USER,
      password: ADMIN_PASSWORD,
    }),
  });
  expect(token.status, 'keycloak admin login').toBe(200);
  const headers = {
    authorization: `Bearer ${(await token.json()).access_token}`,
    'content-type': 'application/json',
  };
  const created = await fetch(`${ADMIN_ORIGIN}/admin/realms/plan/users`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      username: EMAIL,
      email: EMAIL,
      firstName: 'Prod',
      lastName: 'Like',
      enabled: true,
      emailVerified: true,
      requiredActions: [],
      credentials: [{ type: 'password', value: PASSWORD, temporary: false }],
    }),
  });
  expect(created.status, 'user created').toBe(201);
  // Default required actions (VERIFY_EMAIL) may be attached on creation: clear them for this verified user.
  const id = created.headers.get('location')!.split('/').pop()!;
  const cleared = await fetch(`${ADMIN_ORIGIN}/admin/realms/plan/users/${id}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ requiredActions: [], emailVerified: true }),
  });
  expect(cleared.status).toBe(204);
}

test.describe('production stack behind nginx', () => {
  test('pages are served over https with the transport security headers', async ({ page }) => {
    const res = await page.goto('/login');
    expect(res?.status()).toBe(200);
    expect(new URL(page.url()).protocol).toBe('https:');
    const headers = res!.headers();
    expect(headers['strict-transport-security']).toContain('max-age=31536000');
    expect(headers['x-powered-by']).toBeUndefined();
    await ready(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to Plane');
  });

  test('production is invitation-only: no "Create an account" link, and the sign-up entries fall back to /login', async ({
    page,
  }) => {
    await page.goto('/login');
    await ready(page);
    await expect(page.getByRole('link', { name: 'Forgot password?' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Create an account' })).toHaveCount(0);
    for (const entry of ['/signup', '/auth/login?step=register']) {
      await page.goto(entry);
      await expect(page, entry).toHaveURL(/\/login$/);
    }
  });

  test('internal endpoints are not reachable through the proxy', async ({ request }) => {
    for (const path of ['/metrics', '/api/v1/metrics', '/ready', '/components']) {
      expect((await request.get(path)).status(), path).toBe(404);
    }
    expect((await request.get('/api/v1/me')).status()).toBe(401);
  });

  test('identity administration is not reachable through the public identity host', async ({
    request,
  }) => {
    for (const path of [
      '/admin/',
      '/admin/master/console/',
      '/admin/realms/plan/users',
      '/realms/master/protocol/openid-connect/token',
    ]) {
      expect((await request.get(`${AUTH_ORIGIN}${path}`)).status(), path).toBe(404);
    }
  });

  test('sign-in runs the real OIDC code flow against the production realm over https', async ({
    page,
    context,
    baseURL,
  }) => {
    await createRealmUser();
    await page.goto('/login');
    await ready(page);
    await page.getByRole('button', { name: /Continue with SSO/ }).click();
    await page.waitForURL((url) => url.origin === AUTH_ORIGIN);
    await page.locator('#username').fill(EMAIL);
    await page.locator('#password').fill(PASSWORD);
    await page.locator('#kc-login').click();
    // Back on the app AFTER the callback (the callback response is the one that sets the session cookie).
    await page.waitForURL(
      (url) => url.origin === new URL(baseURL!).origin && !url.pathname.startsWith('/auth/'),
    );
    expect(page.url()).not.toContain('error=');
    const session = (await context.cookies()).find((c) => c.name.startsWith('__Host-plan-session'));
    expect(session, 'secure host-only session cookie').toBeDefined();
    expect(session!.secure).toBe(true);
    expect(session!.httpOnly).toBe(true);
  });
});
