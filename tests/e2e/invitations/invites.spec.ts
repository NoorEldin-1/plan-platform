import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { expect, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';

/**
 * Invitation links against the real stack (Keycloak sign-in, API, Postgres; nothing is mocked). Runs in the `auth`
 * Playwright project, which only exists when E2E_STACK=1 (`node scripts/e2e-stack.mjs --only=auth`).
 *
 * Invitations are arranged with superuser SQL (the raw token is never stored, so the spec chooses a token and
 * inserts its SHA-256 hash, exactly what the API does). Everything the user sees goes through the real UI + API.
 */
const ISSUER = process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/plan';
const API = process.env.API_URL ?? 'http://localhost:4000';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const PASSWORD = 'Passw0rd!';
/** Every invitation this spec creates uses this domain, so cleanup is a precise DELETE. */
const MARK = '@inv-e2e.test';

test.beforeAll(async () => {
  const [idp, api] = await Promise.all([
    fetch(`${ISSUER}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000) }),
    fetch(`${API}/health`, { signal: AbortSignal.timeout(5000) }),
  ]);
  expect(idp.ok, `Keycloak must be running at ${ISSUER}`).toBe(true);
  expect(api.ok, `the API must be running at ${API}`).toBe(true);
});
test.describe.configure({ mode: 'serial', timeout: 90_000 });

// The web server forwards the visitor address (the last `x-forwarded-for` entry, TRUSTED_PROXY_HOPS=1) to the API's
// invitation rate limit. Each spec file is its own visitor (a documentation-range address), so no file spends another's
// budget.
const VISITOR_IP = `198.51.100.${1 + Math.floor(Math.random() * 250)}`;
test.use({ extraHTTPHeaders: { 'x-forwarded-for': VISITOR_IP } });

function psql(statement: string, flags: string[] = ['-c']): string {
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
      '-v',
      'ON_ERROR_STOP=1',
      '-tA',
      ...flags,
      statement,
    ],
    { stdio: 'pipe', encoding: 'utf8' },
  ).trim();
}

type Lifecycle = 'pending' | 'expired' | 'revoked';

/** Inserts an invitation to Org A (Executive, organization scope, sent by Owner A) and returns its raw token. */
function arrangeInvitation(rawEmail: string, lifecycle: Lifecycle = 'pending'): string {
  const email = rawEmail.toLowerCase(); // the API stores e-mail addresses lowercased (CHECK in the schema)
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token, 'utf8').digest('hex');
  const expires =
    lifecycle === 'expired' ? "now() - interval '1 hour'" : "now() + interval '7 days'";
  const revoked = lifecycle === 'revoked' ? 'now()' : 'NULL';
  psql(
    `INSERT INTO invitations (organization_id, email, role_id, token_hash, scope_type, invited_by_membership_id, created_at, expires_at, revoked_at)
     SELECT o.id, '${email}', r.id, '${hash}', 'organization', m.id, now() - interval '2 days', ${expires}, ${revoked}
     FROM organizations o
     JOIN roles r ON r.organization_id = o.id AND r.key = 'executive'
     JOIN users u ON u.email = 'ownera@orga.test'
     JOIN memberships m ON m.organization_id = o.id AND m.user_id = u.id
     WHERE o.slug = 'org-a'`,
  );
  return token;
}

const membershipCount = (email: string) =>
  Number(
    psql(
      `SELECT count(*) FROM memberships m JOIN users u ON u.id = m.user_id JOIN organizations o ON o.id = m.organization_id WHERE u.email = '${email}' AND o.slug = 'org-a'`,
    ),
  );

async function keycloakLogin(page: Page, email: string): Promise<void> {
  await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill(email);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#kc-login').click();
}

test.afterAll(() => {
  try {
    psql(`DELETE FROM invitations WHERE email LIKE '%${MARK}' OR email = 'ownerb@orgb.test'`);
    psql(
      `DELETE FROM membership_role_grants WHERE membership_id IN (SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id JOIN organizations o ON o.id = m.organization_id WHERE u.email = 'ownerb@orgb.test' AND o.slug = 'org-a')`,
    );
    psql(
      `DELETE FROM memberships WHERE id IN (SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id JOIN organizations o ON o.id = m.organization_id WHERE u.email = 'ownerb@orgb.test' AND o.slug = 'org-a')`,
    );
  } catch {
    /* stack already down */
  }
});

test.describe('Invitation links', () => {
  test('signed out -> sign in as the invited user -> accept -> member; the link is single-use', async ({
    page,
  }) => {
    const token = arrangeInvitation('ownerB@orgb.test');
    expect(membershipCount('ownerb@orgb.test')).toBe(0);

    // 1. Public preview: no session needed, only masked facts are shown.
    await page.goto(`/invites/${token}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Org A');
    await expect(page.getByText('o•••@orgb.test').first()).toBeVisible();
    await expect(page.getByText('ownerb@orgb.test')).toHaveCount(0);
    await expect(page.locator('#accept-invite')).toHaveCount(0);
    await expectNoSeriousA11yViolations(page);

    // 2. Sign in through the real Keycloak and come back to the same invitation.
    await ready(page);
    await page.locator('#sign-in-to-accept').click();
    await keycloakLogin(page, 'ownerB@orgb.test');
    await expect(page).toHaveURL(new RegExp(`/invites/${token}$`));
    await expect(page.getByText('ownerb@orgb.test').first()).toBeVisible();

    // 3. Accept: one membership is created in Org A.
    await ready(page);
    await page.locator('#accept-invite').click();
    // The page switches to the new organization and lands on its dashboard.
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.locator('#org-switch')).toContainText('Org A');
    expect(membershipCount('ownerb@orgb.test')).toBe(1);
    expect(
      psql(
        `SELECT count(*) FROM invitations WHERE token_hash = '${createHash('sha256').update(token, 'utf8').digest('hex')}' AND accepted_at IS NOT NULL`,
      ),
    ).toBe('1');
    expect(
      Number(
        psql(
          `SELECT count(*) FROM audit_logs WHERE resource_type = 'invitation' AND outcome = 'success'`,
        ),
      ),
    ).toBeGreaterThan(0);

    // 4. The same link again: used, and no second membership appears.
    await page.goto(`/invites/${token}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'This invitation was already used',
    );
    expect(membershipCount('ownerb@orgb.test')).toBe(1);
  });

  test('a different account cannot use the invitation', async ({ page }) => {
    const token = arrangeInvitation(`someone${MARK}`);
    await page.goto(`/invites/${token}`);
    await ready(page);
    await page.locator('#sign-in-to-accept').click();
    await keycloakLogin(page, 'memberA@orga.test');
    await expect(page).toHaveURL(new RegExp(`/invites/${token}$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Signed in with a different e-mail',
    );
    await expect(page.locator('#accept-invite')).toHaveCount(0);
    await expectNoSeriousA11yViolations(page);
    const pending = psql(
      `SELECT count(*) FROM invitations WHERE email = 'someone${MARK}' AND accepted_at IS NULL`,
    );
    expect(pending).toBe('1');
  });

  test('a user who already belongs to the organization is told so and the invitation stays unused', async ({
    page,
  }) => {
    const token = arrangeInvitation('ownerA@orga.test');
    await page.goto(`/invites/${token}`);
    await ready(page);
    await page.locator('#sign-in-to-accept').click();
    await keycloakLogin(page, 'ownerA@orga.test');
    // The preview deliberately says nothing about existing memberships; accepting reveals it.
    await ready(page);
    await page.locator('#accept-invite').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('You are already a member');
    expect(membershipCount('ownera@orga.test')).toBe(1);
    expect(
      psql(
        `SELECT count(*) FROM invitations WHERE token_hash = '${createHash('sha256').update(token, 'utf8').digest('hex')}' AND accepted_at IS NULL`,
      ),
    ).toBe('1');
  });

  test('expired, revoked and unknown links show distinct states without leaking anything', async ({
    page,
  }) => {
    const expired = arrangeInvitation(`late${MARK}`, 'expired');
    await page.goto(`/invites/${expired}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('This invitation has expired');
    await expectNoSeriousA11yViolations(page);

    const revoked = arrangeInvitation(`gone${MARK}`, 'revoked');
    await page.goto(`/invites/${revoked}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'This invitation is no longer valid',
    );

    // Unknown and malformed tokens look identical: nothing tells them apart from each other.
    for (const bogus of [randomBytes(32).toString('base64url'), 'short', 'x'.repeat(300)]) {
      await page.goto(`/invites/${bogus}`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        'This invitation link is not valid',
      );
    }
    await expectNoSeriousA11yViolations(page);
  });

  test('the API rejects accepting without a session and never echoes the token', async ({
    request,
  }) => {
    const token = arrangeInvitation(`api${MARK}`);
    const res = await request.post(`${API}/api/v1/invites/${token}/accept`, { data: {} });
    expect(res.status()).toBe(401);
    expect(await res.text()).not.toContain(token);
    const preview = await request.get(`${API}/api/v1/invites/${token}`);
    expect(preview.status()).toBe(200);
    expect(preview.headers()['cache-control']).toContain('no-store');
    const body = await preview.text();
    expect(body).not.toContain(token);
    expect(body).not.toContain(`api${MARK}`); // only the masked address is exposed
  });

  test('Arabic renders right-to-left', async ({ page, context }) => {
    const token = arrangeInvitation(`arabic${MARK}`);
    await seedPrefs(context, BASE, { locale: 'ar' });
    await page.goto(`/invites/${token}`);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(page.locator('#sign-in-to-accept')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Org A');
    await expectNoSeriousA11yViolations(page);
  });
});
