import { expect } from '@playwright/test';
import { test } from '../fixtures';
import { cookieValue, ready, seedPrefs } from './helpers';

test.describe('Dashboard', () => {
  test('renders the shell and the reference-style content', async ({ page }) => {
    await page.goto('/dashboard');
    await ready(page);
    await expect(page).toHaveTitle('Dashboard · Plane');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Welcome back, Roger');
    await expect(page.locator('header.topbar')).toBeVisible();
    await expect(page.locator('nav.sidebar')).toBeVisible();
    await expect(page.getByTestId('kpi-open')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Home', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  test('root redirects to the dashboard', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test('health route still works', async ({ request, baseURL }) => {
    const res = await request.get(`${baseURL}/health`);
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });
});

test.describe('Login placeholder', () => {
  test('shows the reference layout and validates the email', async ({ page }) => {
    await page.goto('/login');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to Plane');
    await expect(page.getByRole('button', { name: /Continue with SSO/ })).toBeVisible();
    await page.getByRole('button', { name: 'Continue with email' }).click();
    const email = page.getByLabel('Work email');
    await expect(email).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText('Enter a valid email address.')).toBeVisible();
    await email.fill('roger@nile.agency');
    await expect(email).not.toHaveAttribute('aria-invalid', 'true');
  });

  test('SSO shows the redirecting state, can be cancelled, then hands over to the identity provider', async ({
    page,
  }) => {
    await page.goto('/login');
    await ready(page);
    await page.getByRole('button', { name: /Continue with SSO/ }).click();
    await expect(page.getByRole('heading', { name: 'Redirecting to Keycloak…' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to Plane');
    // This page's job is the hand-over: the browser must ask the web app's /auth/login (which then redirects to the
    // identity provider). How fast the real Keycloak answers is not a property of this page and varies with the load
    // of this phase (parallel browsers on one machine), so it is not asserted here; arriving at Keycloak is asserted by
    // tests/e2e/auth/login.spec.ts, which runs alone against the real stack.
    const handOver = page.waitForRequest(
      (request) => new URL(request.url()).pathname === '/auth/login',
    );
    await page.getByRole('button', { name: /Continue with SSO/ }).click();
    await handOver;
  });

  test('preview states: invalid session and suspended membership banners', async ({ page }) => {
    await page.goto('/login');
    await ready(page);
    await page.getByRole('button', { name: 'Invalid session' }).click();
    await expect(page.locator('[role=alert]:not(#__next-route-announcer__)')).toContainText(
      'Your session is invalid or has expired',
    );
    await page.getByRole('button', { name: 'Suspended' }).click();
    await expect(page.locator('[role=alert]:not(#__next-route-announcer__)')).toContainText(
      'Your membership is suspended',
    );
  });
});

test.describe('Select organization', () => {
  test('lists organizations; suspended one is disabled with its reason', async ({ page }) => {
    await page.goto('/select-organization');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Choose an organization');
    await expect(page.locator('[data-org="org-a"]')).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('[data-org="org-x"]')).toBeDisabled();
    await expect(
      page.getByText('Your membership was suspended by an owner on Dec 2, 2026.'),
    ).toBeVisible();
    await expect(page.getByText('Only owners can create organizations.')).toBeVisible();
  });

  test('choosing an organization stores it and opens the dashboard', async ({ page, context }) => {
    await page.goto('/select-organization');
    await ready(page);
    await page.locator('[data-org="org-b"]').click();
    await expect(page).toHaveURL(/\/dashboard$/);
    expect(await cookieValue(context, 'plan-org')).toBe('org-b');
    await expect(page.locator('#org-switch')).toContainText('Atlas Retail Group');
  });

  test('owners can create organizations; state previews render', async ({
    page,
    context,
    baseURL,
  }) => {
    await seedPrefs(context, baseURL!, { role: 'owner' });
    await page.goto('/select-organization');
    await ready(page);
    await expect(page.getByRole('button', { name: 'Create organization' })).toBeVisible();
    await page.getByRole('button', { name: 'Loading', exact: true }).click();
    await expect(page.getByRole('status', { name: 'Loading' })).toBeVisible();
    await page.getByRole('button', { name: 'Empty' }).click();
    await expect(page.getByRole('heading', { name: 'Nothing here yet' })).toBeVisible();
    await page.getByRole('button', { name: 'Error' }).click();
    await expect(page.locator('[role=alert]:not(#__next-route-announcer__)')).toContainText(
      'Something went wrong',
    );
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.locator('[data-org="org-a"]')).toBeVisible();
    await page.getByRole('button', { name: 'No access' }).click();
    await expect(page.getByRole('heading', { name: "You don't have access" })).toBeVisible();
  });

  test('Arabic copy renders', async ({ page, context, baseURL }) => {
    await seedPrefs(context, baseURL!, { locale: 'ar' });
    await page.goto('/select-organization');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('اختر مؤسسة');
    await expect(page.getByText('وكالة النيل الرقمية').first()).toBeVisible();
  });
});

test.describe('Not found, placeholder, error states', () => {
  test('unknown URL shows the 404 state inside the shell', async ({ page }) => {
    const res = await page.goto('/no/such/page');
    expect(res?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Page not found' }).last()).toBeVisible();
    await expect(page.locator('nav.sidebar')).toBeVisible();
    await page.getByRole('link', { name: 'Go to dashboard' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test('former placeholder routes render their real page inside the shell', async ({ page }) => {
    // Every route of the app map is built now; /search was the last placeholder.
    await page.goto('/search');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Search');
    await expect(page.getByText('Coming soon')).toHaveCount(0);
    await expect(page.locator('nav.sidebar')).toBeVisible();
  });

  test('sidebar navigation moves between pages and highlights the active item', async ({
    page,
  }) => {
    await page.goto('/dashboard');
    await ready(page);
    await page.locator('a[data-nav="projects"]').click();
    await expect(page).toHaveURL(/\/projects$/);
    await expect(page.locator('a[data-nav="projects"]')).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('a[data-nav="home"]')).not.toHaveAttribute('aria-current', 'page');
  });
});
