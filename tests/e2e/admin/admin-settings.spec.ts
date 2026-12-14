import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { settleAnimations } from '../axe-settle';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';

/**
 * Admin settings and integrations screens (task 4.6b) against the REAL stack: an owner signs in, toggles a feature
 * flag and sees the sidebar change, saves the AI policy (with validation errors), and reads the integration
 * readiness (test mode labels). An employee gets the no-access state. Axe runs in EN, AR/RTL, mobile and dark.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';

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

function resetState(): void {
  const org = orgId();
  psql(`DELETE FROM tenant_feature_flags WHERE organization_id = '${org}'`);
  psql(`DELETE FROM ai_policies WHERE organization_id = '${org}'`);
}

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
  options: {
    email?: string;
    locale?: 'en' | 'ar';
    mobile?: boolean;
    theme?: 'light' | 'dark';
  } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(
    options.mobile ? { viewport: { width: 375, height: 800 }, hasTouch: true } : {},
  );
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await signIn(page, options.email ?? OWNER);
  await seedPrefs(context, BASE, {
    locale: options.locale ?? 'en',
    theme: options.theme ?? 'light',
  });
  return { context, page };
}

const INTEGRATIONS_ROLE = 'e2e_integrations_only';
function removeIntegrationsRole(): void {
  const org = orgId();
  psql(
    `DELETE FROM membership_role_grants WHERE organization_id = '${org}' AND role_id IN (SELECT id FROM roles WHERE organization_id = '${org}' AND key = '${INTEGRATIONS_ROLE}')`,
  );
  psql(`DELETE FROM roles WHERE organization_id = '${org}' AND key = '${INTEGRATIONS_ROLE}'`);
}
function grantIntegrationsRole(): void {
  const org = orgId();
  removeIntegrationsRole();
  psql(
    `INSERT INTO roles (organization_id, key, name) VALUES ('${org}', '${INTEGRATIONS_ROLE}', 'Integrations only')`,
  );
  psql(
    `INSERT INTO role_permissions (organization_id, role_id, permission_id) SELECT '${org}', r.id, p.id FROM roles r, permissions p WHERE r.organization_id = '${org}' AND r.key = '${INTEGRATIONS_ROLE}' AND p.key = 'integration.manage'`,
  );
  psql(
    `INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type) SELECT '${org}', m.id, r.id, 'organization' FROM memberships m JOIN users u ON u.id = m.user_id, roles r WHERE lower(u.email) = lower('${MEMBER}') AND m.organization_id = '${org}' AND r.organization_id = '${org}' AND r.key = '${INTEGRATIONS_ROLE}'`,
  );
}

test.beforeEach(() => {
  resetState();
  removeIntegrationsRole();
});
test.afterAll(() => {
  resetState();
  removeIntegrationsRole();
});

test('a user with only integration.manage reaches the integrations page through the Admin entry', async ({
  browser,
}) => {
  grantIntegrationsRole();
  const { context, page } = await session(browser, { email: MEMBER });
  try {
    await page.goto('/dashboard');
    await ready(page);
    const admin = page.locator('nav.sidebar [data-nav="admin"]');
    await expect(admin).toBeVisible();
    await expect(admin).toHaveAttribute('href', '/admin/integrations');
    await admin.click();
    await expect(page.getByRole('heading', { level: 1, name: 'Integrations' })).toBeVisible();
    await expect(page.getByTestId('state-email')).toBeVisible();
    // Only the integrations tab exists for this user, and the settings page is no-access.
    const tabs = page.getByRole('navigation', { name: 'Administration sections' });
    await expect(tabs.getByRole('link', { name: 'Integrations' })).toBeVisible();
    await expect(tabs.getByRole('link', { name: 'Settings' })).toHaveCount(0);
    await page.goto('/admin/settings');
    await ready(page);
    await expect(page.getByRole('heading', { name: "You don't have access" }).last()).toBeVisible();
    await expect(tabs.getByRole('link', { name: 'Integrations' })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('toggling a feature flag asks to confirm (the unbuilt AI entry stays out of the sidebar)', async ({
  browser,
}) => {
  const { context, page } = await session(browser);
  try {
    await page.goto('/admin/settings');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await expect(page.locator('nav.sidebar [data-nav="ai"]')).toHaveCount(0);

    await page.locator('[data-flag="ai"] label.x-switch').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Turn off AI assistance?')).toBeVisible();
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(page.locator('nav.sidebar [data-nav="ai"]')).toHaveCount(0);
    await expect(page.getByRole('switch', { name: 'AI assistance' })).not.toBeChecked();
    await expect(
      page.locator('[data-flag="ai"]').getByText('Changed for this organization'),
    ).toBeVisible();

    await page
      .locator('[data-flag="ai"]')
      .getByRole('button', { name: /Reset to default/ })
      .click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
    await expect(page.locator('nav.sidebar [data-nav="ai"]')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('the AI policy shows validation errors and saves a valid change', async ({ browser }) => {
  const { context, page } = await session(browser);
  try {
    await page.goto('/admin/settings');
    await ready(page);
    const card = page.getByTestId('ai-policy');
    await card.getByLabel('Monthly token budget').fill('12x');
    await card.getByLabel('Keep prompts and outputs (days)').fill('9999');
    await card.getByRole('button', { name: 'Save policy' }).click();
    await expect(card.getByText('Enter a whole number or leave empty.')).toBeVisible();
    await expect(card.getByText('Enter a whole number from 0 to 3650.')).toBeVisible();

    await card.getByLabel('Monthly token budget').fill('250000');
    await card.getByLabel('Keep prompts and outputs (days)').fill('45');
    await card.getByRole('button', { name: 'Add custom pattern' }).click();
    await card.getByLabel('Pattern name').fill('broken');
    await card.getByLabel('Pattern (regular expression)').fill('(unclosed');
    await card.getByRole('button', { name: 'Save policy' }).click();
    // The API compiles custom patterns: an invalid one is refused and the form stays as typed.
    await expect(card.getByRole('alert')).toBeVisible();

    await card.getByRole('button', { name: 'Remove' }).click();
    await card.getByRole('button', { name: 'Save policy' }).click();
    await expect(page.getByText('AI policy saved')).toBeVisible();
    await page.reload();
    await ready(page);
    await expect(page.getByTestId('ai-policy').getByLabel('Monthly token budget')).toHaveValue(
      '250000',
    );
    await expect(
      page.getByTestId('ai-policy').getByLabel('Keep prompts and outputs (days)'),
    ).toHaveValue('45');
  } finally {
    await context.close();
  }
});

test('organization settings validate and save', async ({ browser }) => {
  const { context, page } = await session(browser);
  try {
    await page.goto('/admin/settings');
    await ready(page);
    const card = page.getByTestId('org-settings');
    // Both company settings are enforced now: the old "saved for later" disclaimer is gone.
    await expect(card.getByLabel(/Daily summary hour/)).toBeVisible();
    await expect(card.getByText(/Saved for later/)).toHaveCount(0);
    await card.getByLabel('Support email').fill('not-an-email');
    await card.getByRole('button', { name: 'Save settings' }).click();
    await expect(card.getByText('Enter a valid email address.')).toBeVisible();
    await card.getByLabel('Support email').fill('help@orga.test');
    await card.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByText('Settings saved')).toBeVisible();
    psql(`DELETE FROM tenant_settings WHERE organization_id = '${orgId()}'`);
  } finally {
    await context.close();
  }
});

test('integrations show test mode labels, owners and the capability matrix without secrets', async ({
  browser,
}) => {
  const { context, page } = await session(browser);
  try {
    await page.goto('/admin/integrations');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Integrations' })).toBeVisible();
    // The stack runs local doubles for mail, storage and social providers.
    for (const id of ['email', 'storage', 'social'])
      await expect(page.getByTestId(`state-${id}`)).toHaveText('Test mode');
    // No host names or addresses of the platform are shown.
    await expect(page.getByTestId('integration-storage')).not.toContainText('localhost');
    await expect(page.getByTestId('integration-email').getByText('Not assigned')).toBeVisible();
    await expect(
      page.getByTestId('capability-matrix').getByText('Not verified').first(),
    ).toBeVisible();
    await expect(page.getByTestId('webhooks')).toBeVisible();
    const text = await page.locator('main').innerText();
    expect(text).not.toContain('plan-dev-secret-key');
    expect(text).not.toContain('plan-dev-access-key');
  } finally {
    await context.close();
  }
});

test('an employee gets the no-access state and no admin entry', async ({ browser }) => {
  const { context, page } = await session(browser, { email: MEMBER });
  try {
    for (const path of ['/admin/settings', '/admin/integrations']) {
      await page.goto(path);
      await ready(page);
      await expect(
        page.getByRole('heading', { name: "You don't have access" }).last(),
      ).toBeVisible();
    }
    await expect(page.locator('nav.sidebar [data-nav="admin"]')).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Administration sections' })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

for (const variant of [
  { name: 'English', locale: 'en' as const },
  { name: 'Arabic RTL', locale: 'ar' as const },
  { name: 'mobile', locale: 'en' as const, mobile: true },
  { name: 'dark', locale: 'en' as const, theme: 'dark' as const },
]) {
  test(`axe: settings and integrations (${variant.name})`, async ({ browser }) => {
    const { context, page } = await session(browser, variant);
    try {
      for (const path of ['/admin/settings', '/admin/integrations']) {
        await page.goto(path);
        await ready(page);
        if (variant.locale === 'ar')
          await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
        await settleAnimations(page);
        await expectNoSeriousA11yViolations(page);
      }
    } finally {
      await context.close();
    }
  });
}
