import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { settleAnimations } from '../axe-settle';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';

/**
 * Task 4.8a against the REAL stack (Keycloak, API, worker, web):
 *  - the support-access banner every member sees while an operator holds an active grant (EN, AR/RTL, mobile, axe);
 *  - the MFA step-up: an owner without a second factor who approves a request lands on /mfa-required, and from there
 *    Keycloak asks to register an authenticator; an owner whose account has a TOTP credential (seeded through the
 *    Keycloak admin API) signs in with password + code and the approval goes through.
 * The E2E stack enforces MFA for `support_access.manage` (scripts/e2e-stack.mjs). Grants are arranged with SQL:
 * operators act through the API (covered by the integration tests), not through this web app.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const ISSUER = process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/plan';
const KEYCLOAK = new URL(ISSUER).origin;
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MFA_OWNER = `mfa-owner-${Date.now()}@orga.test`;
/** The raw TOTP secret Keycloak stores; codes are HMAC-SHA1 over its UTF-8 bytes (RFC 6238, 30 s, 6 digits). */
const TOTP_SECRET = 'e2e-totp-secret-0123456789';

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

function operatorId(): string {
  const existing = psql(`SELECT id FROM users WHERE email = 'support-operator@plan.test' LIMIT 1`);
  if (existing) return existing;
  return psql(
    `INSERT INTO users (oidc_issuer, oidc_subject, email, display_name) VALUES ('${ISSUER}', '${randomUUID()}', 'support-operator@plan.test', 'Support Operator') RETURNING id`,
  ).split('\n')[0] as string;
}

/** Closes every open grant of organization A (so no other spec ever sees a banner from this one). */
function closeGrants(): void {
  const org = orgId();
  psql(
    `UPDATE support_access_grants SET status = 'denied', decided_by_user_id = requested_by_user_id, decided_at = now(), scope = '{}' WHERE organization_id = '${org}' AND status = 'requested'`,
  );
  psql(
    `UPDATE support_access_grants SET status = 'revoked', ended_at = now() WHERE organization_id = '${org}' AND status = 'active'`,
  );
}

function grant(status: 'requested' | 'active'): string {
  closeGrants();
  const org = orgId();
  const op = operatorId();
  const active =
    status === 'active'
      ? `, scope = '{project.read}', decided_by_user_id = '${op}', decided_at = now(), expires_at = now() + interval '2 hours'`
      : '';
  const id = psql(
    `INSERT INTO support_access_grants (organization_id, requested_by_user_id, reason, requested_scope, requested_hours) VALUES ('${org}', '${op}', 'E2E ticket 4242', '{project.read}', 2) RETURNING id`,
  ).split('\n')[0] as string;
  if (active)
    psql(`UPDATE support_access_grants SET status = 'active'${active} WHERE id = '${id}'`);
  return id;
}

function totp(secret: string, now = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const mac = createHmac('sha1', Buffer.from(secret, 'utf8')).update(counter).digest();
  const offset = (mac[mac.length - 1] as number) & 0xf;
  const bin = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(bin).padStart(6, '0');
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

/** A realm user with a password AND a registered TOTP authenticator, seeded through the Keycloak admin API. */
let otpOwnerSeeded = false;
async function seedOtpOwner(): Promise<void> {
  // Once per run: a second import would replace the Keycloak user and add a second application user with the same
  // e-mail, which breaks the by-e-mail link made on first sign-in.
  if (otpOwnerSeeded) return;
  otpOwnerSeeded = true;
  const headers = await keycloakAdmin();
  const res = await fetch(`${KEYCLOAK}/admin/realms/plan/partialImport`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ifResourceExists: 'OVERWRITE',
      users: [
        {
          username: MFA_OWNER,
          email: MFA_OWNER,
          emailVerified: true,
          enabled: true,
          firstName: 'Mfa',
          lastName: 'Owner',
          credentials: [
            { type: 'password', value: PASSWORD, temporary: false },
            {
              type: 'otp',
              userLabel: 'E2E authenticator',
              secretData: JSON.stringify({ value: TOTP_SECRET }),
              credentialData: JSON.stringify({
                subType: 'totp',
                digits: 6,
                counter: 0,
                period: 30,
                algorithm: 'HmacSHA1',
              }),
            },
          ],
        },
      ],
    }),
  });
  expect(res.ok, `partialImport ${res.status} ${await res.text()}`).toBe(true);
  // The application side: a provisional user (subject = id, linked on first sign-in by verified e-mail) who owns
  // organization A.
  const org = orgId();
  const userId = psql(
    `INSERT INTO users (id, oidc_issuer, oidc_subject, email, display_name) VALUES (gen_random_uuid(), '${ISSUER}', 'pending', '${MFA_OWNER}', 'Mfa Owner') RETURNING id`,
  ).split('\n')[0] as string;
  psql(`UPDATE users SET oidc_subject = id::text WHERE id = '${userId}'`);
  const membership = psql(
    `INSERT INTO memberships (organization_id, user_id) VALUES ('${org}', '${userId}') RETURNING id`,
  ).split('\n')[0] as string;
  psql(
    `INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type) SELECT '${org}', '${membership}', r.id, 'organization' FROM roles r WHERE r.organization_id = '${org}' AND r.key = 'owner'`,
  );
}

async function signIn(page: Page, email: string, otpSecret?: string): Promise<void> {
  await page.goto('/login');
  await ready(page);
  await page.getByRole('button', { name: /Continue with SSO/ }).click();
  await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill(email);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#kc-login').click();
  if (otpSecret) {
    await page.locator('#otp').fill(totp(otpSecret));
    await page.locator('#kc-login').click();
  }
  await expect(page).toHaveURL(/\/(dashboard|select-organization)/);
}

async function session(
  browser: Browser,
  options: { email?: string; otp?: string; locale?: 'en' | 'ar'; mobile?: boolean } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(
    options.mobile ? { viewport: { width: 375, height: 800 }, hasTouch: true } : {},
  );
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await signIn(page, options.email ?? OWNER, options.otp);
  await seedPrefs(context, BASE, { locale: options.locale ?? 'en', theme: 'light' });
  return { context, page };
}

test.afterEach(() => {
  closeGrants();
});

for (const variant of [
  { name: 'EN desktop', locale: 'en' as const, mobile: false },
  { name: 'AR/RTL', locale: 'ar' as const, mobile: false },
  { name: 'mobile', locale: 'en' as const, mobile: true },
]) {
  test(`members see the support-access banner while a grant is active (${variant.name})`, async ({
    browser,
  }) => {
    const { context, page } = await session(browser, variant);
    try {
      await page.goto('/dashboard');
      await ready(page);
      await expect(page.getByTestId('support-access-banner')).toHaveCount(0);

      grant('active');
      await page.reload();
      await ready(page);
      const banner = page.getByTestId('support-access-banner');
      await expect(banner).toBeVisible();
      await expect(banner).toHaveAttribute('role', 'status');
      if (variant.locale === 'ar') await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      await settleAnimations(page);
      await expectNoSeriousA11yViolations(page);

      // The owner manages it from the banner; the grant is listed as active.
      await banner.getByTestId('support-access-manage').click();
      await expect(page).toHaveURL(/\/admin\/support-access$/);
      await ready(page);
      await expect(page.getByTestId('support-access-row').first()).toHaveAttribute(
        'data-status',
        'active',
      );
      await settleAnimations(page);
      await expectNoSeriousA11yViolations(page);

      closeGrants();
      await page.goto('/dashboard');
      await ready(page);
      await expect(page.getByTestId('support-access-banner')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
}

test('approving without a second factor redirects to the MFA step-up, which asks Keycloak to register one', async ({
  browser,
}) => {
  const { context, page } = await session(browser);
  try {
    grant('requested');
    await page.goto('/admin/support-access');
    await ready(page);
    await page.getByTestId('support-access-approve').first().click();
    await expect(page).toHaveURL(/\/mfa-required\?returnTo=%2Fadmin%2Fsupport-access$/);
    await expect(page.getByTestId('mfa-required')).toBeVisible();
    await settleAnimations(page);
    await expectNoSeriousA11yViolations(page);
    // Nothing was granted.
    expect(
      psql(
        `SELECT count(*) FROM support_access_grants WHERE organization_id = '${orgId()}' AND status = 'active'`,
      ),
    ).toBe('0');

    // The authorize request carries the action; Keycloak then redirects to its required-action screen.
    const authorize = page.waitForRequest(
      /\/realms\/plan\/protocol\/openid-connect\/auth\?.*kc_action=CONFIGURE_TOTP/,
    );
    await page.getByTestId('mfa-setup').click();
    await authorize;
    // Keycloak's authenticator registration screen (TOTP secret + code field).
    await expect(page.locator('#totp')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('a wrong one-time code is refused on the themed Keycloak page without signing in', async ({
  browser,
}) => {
  await seedOtpOwner();
  const context = await browser.newContext();
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  try {
    await page.goto('/login');
    await ready(page);
    await page.getByRole('button', { name: /Continue with SSO/ }).click();
    await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
    await page.locator('#username').fill(MFA_OWNER);
    await page.locator('#password').fill(PASSWORD);
    await page.locator('#kc-login').click();

    // 000000 is never the current code for this secret (a collision is a 1 in 10^6 event per attempt).
    await page.locator('#otp').fill(totp(TOTP_SECRET) === '000000' ? '000001' : '000000');
    await page.locator('#kc-login').click();
    await expect(page.locator('#input-error-otp-code')).toBeVisible();
    await expect(page.locator('#input-error-otp-code')).toContainText(/invalid/i);
    await expect(page).toHaveURL(/\/realms\/plan\//); // still at the identity provider, not signed in
    await expect(page.locator('.au-otp.is-enhanced .x-cell')).toHaveCount(6);
    // (The right code is not submitted here: Keycloak refuses to accept one code twice in its 30 s window, and the
    // next test signs in with it. Signing in with a valid code is covered right below.)
    await expect(page.locator('#kc-login')).toBeEnabled();
  } finally {
    await context.close();
  }
});

test('an owner signed in with password + TOTP approves support access', async ({ browser }) => {
  await seedOtpOwner();
  const { context, page } = await session(browser, { email: MFA_OWNER, otp: TOTP_SECRET });
  try {
    const id = grant('requested');
    await page.goto('/admin/support-access');
    await ready(page);
    await page.getByTestId('support-access-approve').first().click();
    await expect(page.getByTestId('support-access-row').first()).toHaveAttribute(
      'data-status',
      'active',
    );
    expect(psql(`SELECT status FROM support_access_grants WHERE id = '${id}'`)).toBe('active');
    expect(
      psql(
        `SELECT count(*) FROM audit_logs WHERE operation = 'support_access.grant' AND resource_id = '${id}'`,
      ),
    ).toBe('1');
  } finally {
    await context.close();
  }
});

/** RFC 4648 base32 (what Keycloak shows as the manual TOTP key, grouped by spaces) to bytes. */
function base32(text: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of text.replace(/[\s=]/g, '').toUpperCase()) {
    const v = alphabet.indexOf(ch);
    expect(v, `base32 character ${ch}`).toBeGreaterThanOrEqual(0);
    bits += v.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

function totpFromKey(key: Buffer, now = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = (mac[mac.length - 1] as number) & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

test('with MFA enforcement on, an admin without a second factor must register one before sign-in completes', async ({
  browser,
}) => {
  // An administrator in the realm (plan-admin, which carries plan-mfa-required), password only.
  const admin = `mfa-admin-${Date.now()}@orga.test`;
  const headers = await keycloakAdmin();
  const res = await fetch(`${KEYCLOAK}/admin/realms/plan/partialImport`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ifResourceExists: 'OVERWRITE',
      users: [
        {
          username: admin,
          email: admin,
          emailVerified: true,
          enabled: true,
          firstName: 'Mfa',
          lastName: 'Admin',
          realmRoles: ['plan-admin'],
          credentials: [{ type: 'password', value: PASSWORD, temporary: false }],
        },
      ],
    }),
  });
  expect(res.ok, `partialImport ${res.status} ${await res.text()}`).toBe(true);

  const context = await browser.newContext();
  try {
    await seedPrefs(context, BASE, { locale: 'en' });
    const page = await context.newPage();
    await page.goto('/login');
    await ready(page);
    await page.getByRole('button', { name: /Continue with SSO/ }).click();
    await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
    await page.locator('#username').fill(admin);
    await page.locator('#password').fill(PASSWORD);
    await page.locator('#kc-login').click();

    // The password alone does not sign in: Keycloak requires an authenticator first.
    await expect(page.locator('#totp')).toBeVisible();
    expect(new URL(page.url()).origin).toBe(KEYCLOAK);

    await page.getByRole('link', { name: /Unable to scan/ }).click();
    const key = base32((await page.locator('#kc-totp-secret-key').innerText()).trim());
    await page.locator('#totp').fill(totpFromKey(key));
    await page.getByRole('button', { name: 'Submit' }).click();

    // Registered: the sign-in completes and comes back to the app.
    await page.waitForURL((url) => url.origin === new URL(BASE).origin);
    expect(page.url()).not.toMatch(/error/);
  } finally {
    await context.close();
  }
});
