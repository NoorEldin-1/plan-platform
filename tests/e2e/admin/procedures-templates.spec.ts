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
import { choose } from '../ui-controls';

/**
 * Delivery procedures (v1.2, task 3) against the real stack: the owner copies T2, the editor's live weight total
 * blocks publishing until the weights add up to 100, publishing makes version 2, and the procedure role defaults
 * persist. The library and the editor are checked for sideways overflow on a phone, in Arabic (RTL).
 */
const OWNER = 'ownerA@orga.test';
const ORG = (): string =>
  psql(
    `SELECT m.organization_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(OWNER)}) LIMIT 1`,
  );

test.describe.configure({ mode: 'serial' });

async function weight(page: Page, code: string, value: number): Promise<void> {
  const input = page.getByTestId(`weight-${code}`);
  await input.fill(String(value));
  await expect(input).toHaveValue(String(value));
}

test('owner copies T2, the live total blocks publish until 100, publish makes v2', async ({
  browser,
}) => {
  const context = await signInContext(browser, OWNER, 'en', DESKTOP);
  const page = await context.newPage();
  await page.goto('/admin/procedures');
  await ready(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Delivery procedures' })).toBeVisible();
  for (const code of ['MASTER', 'T1', 'T2', 'T3', 'T4']) {
    await expect(page.locator(`[data-testid="procedure-row"][data-code="${code}"]`)).toBeVisible();
  }

  await page
    .locator('[data-testid="procedure-row"][data-code="T2"]')
    .getByTestId('procedure-copy')
    .click();
  await expect(page).toHaveURL(/\/admin\/procedures\/[0-9a-f-]{36}$/);
  await ready(page);
  const total = page.getByTestId('weight-total');
  await expect(total).toHaveText('Total 100%');
  const publish = page.getByTestId('procedure-publish');
  await expect(publish).toBeEnabled();

  await weight(page, 'S1', 7);
  await expect(total).toHaveText('Total 101%');
  await expect(total).toHaveAttribute('data-ok', 'false');
  await expect(publish).toBeDisabled();
  await expect(page.getByTestId('publish-blocker')).toContainText('weights add up to 101, not 100');

  await weight(page, 'S2', 5);
  await expect(total).toHaveText('Total 100%');
  await expect(publish).toBeEnabled();
  await publish.click();
  await expect(page.getByText('Version 2 published')).toBeVisible();
  await expect(page.getByTestId('procedure-versions')).toContainText('v2');

  await page.reload();
  await ready(page);
  await expect(page.getByTestId('weight-S1')).toHaveValue('7');
  await context.close();
});

test('procedure role defaults are saved and survive a reload', async ({ browser }) => {
  const org = ORG();
  psql(`DELETE FROM org_role_defaults WHERE organization_id = ${q(org)}`);
  const qa = membershipOf(OWNER);
  const context = await signInContext(browser, OWNER, 'en', DESKTOP);
  const page = await context.newPage();
  await page.goto('/admin/procedures/roles');
  await ready(page);
  await choose(page.getByTestId('role-qa'), `m:${qa}`);
  await page.getByTestId('roles-save').click();
  await expect(page.getByText('Role defaults saved')).toBeVisible();
  await page.reload();
  await ready(page);
  await expect(page.getByTestId('role-qa')).toHaveAttribute('data-value', `m:${qa}`);
  expect(
    psql(
      `SELECT membership_id FROM org_role_defaults WHERE organization_id = ${q(org)} AND role = 'qa'`,
    ),
  ).toBe(qa);
  await context.close();
});

test('library and editor fit a phone in Arabic (RTL)', async ({ browser }, testInfo) => {
  const context = await signInContext(browser, OWNER, 'ar', { ...PHONE, width: 360 });
  const page = await context.newPage();
  await page.goto('/admin/procedures');
  await ready(page);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expectNoOverflow(page);
  await testInfo.attach('procedures-360-ar', {
    body: await page.screenshot({ fullPage: true }),
    contentType: 'image/png',
  });
  await page.locator('[data-testid="procedure-row"][data-code="T1"] th a').click();
  await expect(page).toHaveURL(/\/admin\/procedures\/[0-9a-f-]{36}$/);
  await ready(page);
  await expect(page.getByTestId('procedure-editor')).toBeVisible();
  await expectNoOverflow(page);
  await testInfo.attach('procedure-editor-360-ar', {
    body: await page.screenshot({ fullPage: true }),
    contentType: 'image/png',
  });
  await context.close();
});
