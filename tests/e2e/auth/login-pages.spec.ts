import { execFileSync } from 'node:child_process';
import { expect, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { ready } from '../shell/helpers';

/**
 * The themed Keycloak pages reached from the web /login, against the REAL dev stack (nothing mocked):
 *  - "Forgot password?" (`/auth/login?step=reset`): a normal authorization request that the theme forwards to Keycloak's
 *    reset form; the e-mailed link ends in a password change, a signed-in session and the app (not a session-expired
 *    error on /auth/callback);
 *  - sign-up (`/signup`, dev/CI only: the dev realm allows self-registration and the e2e stack sets
 *    AUTH_REGISTRATION_ENABLED; production is invitation-only, covered by the prod-like spec).
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const ISSUER = process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/plan';
const KEYCLOAK = new URL(ISSUER).origin;
const MAILPIT = `http://localhost:${process.env.MAILPIT_UI_PORT ?? '8025'}`;
const PASSWORD = 'Passw0rd!';
const NEW_PASSWORD = 'N3w-Passw0rd!-Reset';
const RESET_USER = `reset-user-${Date.now()}@orga.test`;
const SIGNUP_USER = `signup-user-${Date.now()}@orga.test`;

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

async function keycloakAdmin(): Promise<Record<string, string>> {
  const res = await fetch(`${KEYCLOAK}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'admin-cli',
      username: process.env.KEYCLOAK_ADMIN ?? 'admin',
      password: process.env.KEYCLOAK_ADMIN_PASSWORD ?? 'admin',
    }),
  });
  expect(res.ok, `keycloak admin login ${res.status}`).toBe(true);
  return {
    authorization: `Bearer ${((await res.json()) as { access_token: string }).access_token}`,
    'content-type': 'application/json',
  };
}

/** A verified realm user with a password who is also an owner of organization A (so signing in lands in the app). */
async function seedResetUser(headers: Record<string, string>): Promise<void> {
  const res = await fetch(`${KEYCLOAK}/admin/realms/plan/partialImport`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ifResourceExists: 'OVERWRITE',
      users: [
        {
          username: RESET_USER,
          email: RESET_USER,
          emailVerified: true,
          enabled: true,
          firstName: 'Reset',
          lastName: 'User',
          credentials: [{ type: 'password', value: PASSWORD, temporary: false }],
        },
      ],
    }),
  });
  expect(res.ok, `partialImport ${res.status} ${await res.text()}`).toBe(true);
  const org = psql(
    `SELECT m.organization_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower('ownerA@orga.test') LIMIT 1`,
  );
  const userId = psql(
    `INSERT INTO users (id, oidc_issuer, oidc_subject, email, display_name) VALUES (gen_random_uuid(), '${ISSUER}', 'pending', '${RESET_USER}', 'Reset User') RETURNING id`,
  ).split('\n')[0] as string;
  psql(`UPDATE users SET oidc_subject = id::text WHERE id = '${userId}'`);
  const membership = psql(
    `INSERT INTO memberships (organization_id, user_id) VALUES ('${org}', '${userId}') RETURNING id`,
  ).split('\n')[0] as string;
  psql(
    `INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type) SELECT '${org}', '${membership}', r.id, 'organization' FROM roles r WHERE r.organization_id = '${org}' AND r.key = 'owner'`,
  );
}

async function clickForgotPassword(page: Page): Promise<void> {
  await page.goto('/login');
  await ready(page);
  await page.getByRole('link', { name: 'Forgot password?' }).click();
}

test.describe('forgot password', () => {
  test('the web link lands on the themed reset form, and "Back to sign in" keeps the sign-in alive', async ({
    page,
  }) => {
    await clickForgotPassword(page);
    await expect(page.locator('#kc-reset-password-form')).toBeVisible();
    await expect(page).toHaveURL(/\/realms\/plan\//);
    expect(page.url()).not.toContain('plan%3Areset');

    // Same authentication session: going back to the sign-in form and signing in still ends in the app.
    await expect(page.locator('#username')).toHaveValue(''); // the marker is not shown as an e-mail address
    await page.locator('#kc-back-to-login').click();
    await expect(page.locator('#kc-form-login')).toBeVisible();
    await expect(page.locator('#username')).toHaveValue('');
    await page.locator('#username').fill('ownerA@orga.test');
    await page.locator('#password').fill(PASSWORD);
    await page.locator('#kc-login').click();
    await expect(page).toHaveURL(/localhost:3000\/(dashboard|select-organization)/);
    await page.context().clearCookies();
  });

  test('resetting through the e-mailed link signs the user in and returns to the app', async ({
    page,
  }) => {
    const headers = await keycloakAdmin();
    // The realm sends mail through the compose network's Mailpit (the dev realm has no SMTP server of its own).
    const smtp = await fetch(`${KEYCLOAK}/admin/realms/plan`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        smtpServer: { host: 'mailpit', port: '1025', from: 'no-reply@plan.local' },
      }),
    });
    expect(smtp.ok, `smtp config ${smtp.status}`).toBe(true);
    await seedResetUser(headers);

    await clickForgotPassword(page);
    await page.locator('#username').fill(RESET_USER);
    await page.locator('#kc-reset-submit').click();

    let text = '';
    const deadline = Date.now() + 30_000;
    while (!text && Date.now() < deadline) {
      const found = (await (
        await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${RESET_USER}`)}`)
      ).json()) as { messages?: { ID: string }[] };
      const id = found.messages?.[0]?.ID;
      if (id)
        text = ((await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json()) as { Text: string })
          .Text;
      else await new Promise((r) => setTimeout(r, 500));
    }
    const link = text.match(/https?:\/\/\S+action-token\S*/)?.[0];
    expect(link, `no reset link for ${RESET_USER} in Mailpit`).toBeTruthy();

    await page.goto(link!.replace(/[)>.,]+$/, ''));
    const next = page.locator('#password-new');
    if (!(await next.isVisible().catch(() => false))) {
      // Keycloak may ask to confirm the action first.
      await page.locator('#kc-info-message a').first().click();
    }
    await page.locator('#password-new').fill(NEW_PASSWORD);
    await page.locator('#password-confirm').fill(NEW_PASSWORD);
    await page.locator('#kc-update-submit').click();

    // The flow cookie and state of the first request are still valid: signed in, in the app, no error page.
    await expect(page).toHaveURL(/localhost:3000\/(dashboard|select-organization)/);
    expect(page.url()).not.toContain('error=');
    await page.context().clearCookies();
  });
});

test.describe('registration (dev/CI only)', () => {
  test('the web /login offers "Create an account", which opens the themed sign-up form', async ({
    page,
  }) => {
    await page.goto('/login');
    await ready(page);
    await page.getByRole('link', { name: 'Create an account' }).click();
    await expect(page.locator('#kc-register-form')).toBeVisible();
    await expect(page).toHaveURL(/\/protocol\/openid-connect\/registrations/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/account/i);
    expect(page.url()).not.toContain('plan%3Areset');

    // The same form through /signup, with mismatching passwords: a themed inline error, still on the form.
    await page.goto('/signup');
    await page.locator('#email').fill(SIGNUP_USER);
    await page.locator('#firstName').fill('Sign');
    await page.locator('#lastName').fill('Up');
    await page.locator('#password').fill(NEW_PASSWORD);
    await page.locator('#password-confirm').fill(`${NEW_PASSWORD}x`);
    await page.locator('#kc-register-submit').click();
    await expect(page.locator('#input-error-password-confirm')).toBeVisible();
  });

  test('a new account is created and the visitor comes back to the app', async ({ page }) => {
    await page.goto('/signup');
    await page.locator('#email').fill(SIGNUP_USER);
    await page.locator('#firstName').fill('Sign');
    await page.locator('#lastName').fill('Up');
    await page.locator('#password').fill(NEW_PASSWORD);
    await page.locator('#password-confirm').fill(NEW_PASSWORD);
    await page.locator('#kc-register-submit').click();
    await page.waitForURL((url) => url.origin === 'http://localhost:3000');
    await page.context().clearCookies();
  });
});
