import { execFileSync } from 'node:child_process';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { ready } from '../shell/helpers';

/**
 * Real Keycloak sign-in against the dev stack (nothing is mocked). Runs in the `auth` Playwright project, which only
 * exists when E2E_STACK=1; `node scripts/e2e-stack.mjs` starts everything and runs it (see that script for the
 * manual steps). The specs fail loudly when the stack is not up: they are never skipped.
 */
const ISSUER = process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/plan';
const API = process.env.API_URL ?? 'http://localhost:4000';
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const PASSWORD = 'Passw0rd!';

test.beforeAll(async () => {
  const [idp, api] = await Promise.all([
    fetch(`${ISSUER}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000) }),
    fetch(`${API}/health`, { signal: AbortSignal.timeout(5000) }),
  ]);
  expect(idp.ok, `Keycloak must be running at ${ISSUER}`).toBe(true);
  expect(api.ok, `the API must be running at ${API}`).toBe(true);
});
test.describe.configure({ mode: 'serial' });

/** Superuser SQL (bypasses RLS) through the dev compose container: arranges membership state only. */
function sql(statement: string): void {
  execFileSync(
    'docker',
    [
      'exec',
      POSTGRES_CONTAINER,
      'psql',
      '-U',
      'postgres',
      '-d',
      'plan',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      statement,
    ],
    {
      stdio: 'pipe',
    },
  );
}
const setMembershipStatus = (email: string, status: 'active' | 'suspended') =>
  sql(
    `UPDATE memberships SET status='${status}' WHERE user_id=(SELECT id FROM users WHERE email='${email}')`,
  );

async function keycloakLogin(page: Page, email: string): Promise<void> {
  await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill(email);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#kc-login').click();
}

async function signInFromLoginPage(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await ready(page); // the button's handler is attached on hydration; clicking earlier does nothing
  await page.getByRole('button', { name: /Continue with SSO/ }).click();
  await keycloakLogin(page, email);
}

async function sessionCookies(context: BrowserContext) {
  return (await context.cookies()).filter(
    (c) => c.name.startsWith('plan-session') || c.name.startsWith('__Host-plan-session'),
  );
}

test.afterAll(() => {
  try {
    setMembershipStatus('ownera@orga.test', 'active');
    setMembershipStatus('membera@orga.test', 'active');
  } catch {
    /* stack already down */
  }
});

test.describe('Keycloak sign-in (authorization code + PKCE)', () => {
  test('SSO button -> Keycloak -> session -> org picker -> dashboard -> logout', async ({
    page,
    context,
  }) => {
    // 1. Sign in at Keycloak.
    await signInFromLoginPage(page, 'ownerA@orga.test');
    await expect(page).toHaveURL(/localhost:3000\/dashboard$/);

    // 2. The shell shows the REAL user and organization (resolved through the API with the access token:
    //    this only works if the plan-web token carries aud=plan-api and sub = the seeded user UUID).
    await expect(page.locator('#org-switch')).toContainText('Org A');
    await page.locator('#me-menu').click();
    await expect(page.locator('#me-menu')).toContainText('Owner A');
    await expect(page.locator('#me-menu')).toContainText('Owner');
    await expect(page.locator('#role-switch')).toHaveCount(0); // role preview is a dev/mock tool
    await page.keyboard.press('Escape');

    // 3. Session cookie hygiene.
    const cookies = await sessionCookies(context);
    expect(cookies.length).toBeGreaterThan(0);
    for (const c of cookies) {
      expect(c.httpOnly).toBe(true);
      expect(c.sameSite).toBe('Lax');
      expect(c.path).toBe('/');
      expect(c.value).not.toMatch(/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}$/); // not a bare JWT
    }
    expect(await page.evaluate(() => document.cookie)).not.toContain('plan-session');

    // 4. Organization picker lists the real membership; choosing it stores the selection cookie.
    await page.goto('/select-organization');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Choose an organization');
    const orgButton = page.locator('[data-org]').first();
    await expect(orgButton).toContainText('Org A');
    await expect(orgButton).toContainText('Owner');
    await orgButton.click();
    await expect(page).toHaveURL(/\/dashboard$/);
    const orgCookie = (await context.cookies()).find((c) => c.name === 'plan-org');
    expect(orgCookie?.value).toMatch(/^[0-9a-f-]{36}$/);

    // 5. Logout: confirm dialog -> POST /auth/logout -> Keycloak end-session -> back to /login.
    await page.locator('#me-menu').click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await page
      .getByRole('dialog', { name: 'Sign out of Plane?' })
      .getByRole('button', { name: 'Sign out' })
      .click();
    await expect(page).toHaveURL(/localhost:3000\/login/);
    expect(await sessionCookies(context)).toHaveLength(0);
    expect((await context.cookies()).find((c) => c.name === 'plan-org')).toBeUndefined();

    // 6. The Keycloak SSO session is gone too: starting a login asks for credentials again.
    await page.goto('/auth/login');
    await expect(page.locator('#username')).toBeVisible();
  });

  test('suspension revokes access on the very next request', async ({ page }) => {
    await signInFromLoginPage(page, 'memberA@orga.test');
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.locator('#org-switch')).toContainText('Org A');

    setMembershipStatus('membera@orga.test', 'suspended');
    try {
      await page.goto('/dashboard');
      // Signed in, but no usable organization any more: the picker, with the organization disabled and the reason shown.
      await expect(page).toHaveURL(/\/select-organization$/);
      await expect(page.locator('[data-org]').first()).toBeDisabled();
      await expect(
        page.getByText('Your membership in this organization is suspended.'),
      ).toBeVisible();
    } finally {
      setMembershipStatus('membera@orga.test', 'active');
    }

    // Restored membership works again without signing in a second time.
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.locator('#org-switch')).toContainText('Org A');
    await page.context().clearCookies();
  });

  test('a user only sees their own organization', async ({ page }) => {
    await signInFromLoginPage(page, 'ownerB@orgb.test');
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.locator('#org-switch')).toContainText('Org B');
    await page.goto('/select-organization');
    await expect(page.locator('[data-org]')).toHaveCount(1);
    await expect(page.getByText('Org A')).toHaveCount(0);

    // An owner can open the create form; an empty name is refused in place (creation itself is covered by the API
    // integration test, so the shared stack keeps exactly one organization per user here).
    await page.getByRole('button', { name: 'Create organization' }).click();
    const form = page.getByTestId('create-org-form');
    await expect(form.getByLabel('Organization name')).toBeFocused();
    await form.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(form.getByText('Enter a name for the organization.')).toBeVisible();
    await form.getByRole('button', { name: 'Cancel' }).click();
    await expect(form).toHaveCount(0);
    await page.context().clearCookies();
  });

  test('a forged or foreign organization cookie cannot grant access', async ({ page, context }) => {
    await signInFromLoginPage(page, 'ownerA@orga.test');
    await expect(page).toHaveURL(/\/dashboard$/);
    // Point the (advisory) selection cookie at an organization the user does not belong to.
    const orgB = '00000000-0000-4000-8000-000000000b0b';
    await context.addCookies([{ name: 'plan-org', value: orgB, url: 'http://localhost:3000' }]);
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/dashboard$/); // falls back to the user's only organization
    await expect(page.locator('#org-switch')).toContainText('Org A');
    await page.context().clearCookies();
  });

  test('the API rejects unauthenticated calls and refuses the web session cookie as a credential', async ({
    page,
    request,
  }) => {
    expect((await request.get(`${API}/api/v1/me`)).status()).toBe(401);
    await signInFromLoginPage(page, 'ownerA@orga.test');
    const cookies = await page.context().cookies();
    const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    expect(
      (await request.get(`${API}/api/v1/me`, { headers: { cookie: cookieHeader } })).status(),
    ).toBe(401);
    await page.context().clearCookies();
  });

  test('a failed sign-in returns to /login with an explanation', async ({ page }) => {
    await page.goto('/auth/callback?code=forged&state=forged');
    await expect(page).toHaveURL(/\/login\?error=expired$/);
    await expect(page.locator('[role=alert]:not(#__next-route-announcer__)')).toContainText(
      'Your session is invalid or has expired',
    );
  });

  test('logout needs the CSRF token: a bare cross-site style POST is refused', async ({ page }) => {
    await signInFromLoginPage(page, 'ownerA@orga.test');
    await expect(page).toHaveURL(/\/dashboard$/);
    const status = await page.evaluate(async () => {
      const res = await fetch('/auth/logout', { method: 'POST', redirect: 'manual' });
      return res.status;
    });
    expect(status).toBe(403);
    await page.goto('/dashboard');
    await expect(page.locator('#org-switch')).toContainText('Org A'); // still signed in
    await page.context().clearCookies();
  });
});
