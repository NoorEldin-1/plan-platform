import { expect, type Page } from '@playwright/test';
import { test } from '../fixtures';
import {
  DESKTOP,
  PHONE,
  expectNoOverflow,
  membershipOf,
  psql,
  q,
  signInContext,
} from '../journey-helpers';
import { ready } from '../shell/helpers';

/**
 * The project profile (v1.2, task 8) against the real stack: a project manager adds a staging environment and a
 * test account, reveals the secret (masked again on demand), and the reveal shows in the audit log. Secrets never
 * reach a list response; the API integration tests cover sealing, membership and the marketing-only view.
 */
const OWNER = 'ownerA@orga.test';
const SECRET = `e2e-staging-${Math.random().toString(36).slice(2, 10)}`;

test.describe.serial('project profile', () => {
  let projectId = '';
  const code = `PF${Math.random()
    .toString(36)
    .slice(2, 6)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, 'X')}`;

  test.beforeAll(() => {
    const owner = membershipOf(OWNER);
    projectId = psql(`
      INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status,
        visibility, created_by_membership_id)
      SELECT organization_id, ${q(code)}, 'Profile E2E', id, '2026-12-01', '2027-06-30', 'active', 'members', id
        FROM memberships WHERE id = ${q(owner)}
      RETURNING id`).split('\n')[0]!;
    psql(`
      INSERT INTO project_members (organization_id, project_id, membership_id, role)
      SELECT organization_id, ${q(projectId)}::uuid, id, 'manager'::project_member_role
        FROM memberships WHERE id = ${q(owner)}`);
  });

  test.afterAll(() => {
    try {
      psql(
        `UPDATE projects SET status = 'archived', archived_at = now() WHERE id = ${q(projectId)} AND status <> 'archived'`,
      );
    } catch {
      /* stack already down */
    }
  });

  async function openTab(page: Page): Promise<void> {
    await page.goto(`/projects/${projectId}/profile`);
    await ready(page);
    await expect(page.getByTestId('profile-view')).toBeVisible();
  }

  test('add a staging environment and a test account, reveal it, find the reveal in the audit log', async ({
    browser,
  }) => {
    const context = await signInContext(browser, OWNER, 'en', DESKTOP);
    const page = await context.newPage();
    await openTab(page);
    await expect(page.getByTestId('credentials-warning')).toContainText(
      'Test accounts only — never production admin credentials',
    );
    await expect(page.getByTestId('subnav-profile')).toHaveAttribute('aria-current', 'page');

    await page.getByTestId('env-add').click();
    await page.getByTestId('env-label').fill('Staging');
    await page.getByTestId('env-url').fill('http://staging.example.com');
    await expect(page.getByTestId('env-save')).toBeDisabled(); // https only
    await page.getByTestId('env-url').fill('https://staging.example.com');
    await page.locator('label.x-switch', { has: page.getByTestId('env-login') }).click();
    await expect(page.getByTestId('env-login')).toBeChecked();
    await page.getByTestId('env-save').click();
    const env = page.locator('[data-testid^="env-"][data-kind="staging"]');
    await expect(env).toHaveCount(1);
    await expect(env.getByTestId('login-required')).toBeVisible();

    await env.getByTestId('cred-add').click();
    await env.getByTestId('cred-label').fill('QA admin');
    await env.getByTestId('cred-username').fill('qa@example.com');
    await env.getByTestId('cred-secret-input').fill(SECRET);
    await env.getByTestId('cred-save').click();
    const secret = env.getByTestId('cred-secret');
    await expect(secret).toHaveText('••••••');
    // The secret is sealed at rest.
    const stored = psql(
      `SELECT c.secret_ciphertext FROM environment_credentials c JOIN project_environments e ON e.id = c.environment_id
        WHERE e.project_id = ${q(projectId)}`,
    );
    expect(stored).toMatch(/^v1\./);
    expect(stored).not.toContain(SECRET);

    await env.getByTestId('cred-reveal').click();
    await expect(secret).toHaveText(SECRET);
    await env.getByTestId('cred-hide').click();
    await expect(secret).toHaveText('••••••');

    expect(
      psql(
        `SELECT count(*) FROM audit_logs WHERE operation = 'procedure.credential.revealed'
          AND resource_id = ${q(projectId)}::uuid`,
      ),
    ).toBe('1');
    await page.goto('/admin/audit?operation=procedure.credential.revealed');
    await ready(page);
    await expect(
      page
        .locator('[data-testid="audit-row"][data-operation="procedure.credential.revealed"]')
        .first(),
    ).toBeVisible();
    await expect(page.locator('body')).not.toContainText(SECRET);
    await context.close();
  });

  test('adds a link and a note to a section by hand, edits one and deletes it', async ({
    browser,
  }) => {
    const context = await signInContext(browser, OWNER, 'en', DESKTOP);
    const page = await context.newPage();
    await openTab(page);
    const logic = page.getByTestId('profile-section-logic');
    await expect(logic.getByTestId('section-empty-logic')).toBeVisible();

    await logic.getByTestId('item-add-logic').click();
    await page.getByTestId('item-title').fill('Pricing rules');
    await page.getByTestId('item-url').fill('docs.example.com');
    await page.getByTestId('item-save').click();
    await expect(page.getByText('Write an address that starts with https://')).toBeVisible();
    await page.getByTestId('item-url').fill('https://docs.example.com/pricing');
    await page.getByTestId('item-notes').fill('Agreed with the client');
    await page.getByTestId('item-save').click();
    const link = logic.getByRole('link', { name: 'Pricing rules' });
    await expect(link).toHaveAttribute('href', 'https://docs.example.com/pricing');

    await logic.getByTestId('item-edit').click();
    await expect(page.getByTestId('item-title')).toHaveValue('Pricing rules');
    await page.getByTestId('item-title').fill('Prices');
    await page.getByTestId('item-save').click();
    await expect(logic.getByRole('link', { name: 'Prices' })).toBeVisible();

    await logic.getByTestId('item-delete').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(logic.getByTestId('section-empty-logic')).toBeVisible();
    await context.close();
  });

  test('the profile fits a phone in Arabic', async ({ browser }) => {
    const context = await signInContext(browser, OWNER, 'ar', PHONE);
    const page = await context.newPage();
    await openTab(page);
    await expect(page.getByTestId('credentials-warning')).toBeVisible();
    await expectNoOverflow(page);
    await context.close();
  });
});
