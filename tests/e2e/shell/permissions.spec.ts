import { expect } from '@playwright/test';
import { test } from '../fixtures';
import { ready, seedPrefs } from './helpers';

const navLabels = (page: import('@playwright/test').Page) =>
  page
    .locator('nav.sidebar a.side-btn')
    .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));

test.describe('Permission-aware navigation and route guards', () => {
  test('owner sees every item, including Admin', async ({ page, context, baseURL }) => {
    await seedPrefs(context, baseURL!, { role: 'owner' });
    await page.goto('/dashboard');
    await ready(page);
    const labels = await navLabels(page);
    expect(labels).toContain('Admin');
    expect(labels).toContain('Automation');
    expect(labels).toContain('Organization');
  });

  test('employee does not see admin, organization, automation, reports or studio', async ({
    page,
    context,
    baseURL,
  }) => {
    await seedPrefs(context, baseURL!, { role: 'employee' });
    await page.goto('/dashboard');
    await ready(page);
    const labels = await navLabels(page);
    for (const hidden of ['Admin', 'Organization', 'Automation', 'Reports', 'Studio'])
      expect(labels).not.toContain(hidden);
    expect(labels).toContain('Projects');
    expect(labels).toContain('Approvals');
  });

  test('typing the URL of a forbidden route shows the no-access state, not the page', async ({
    page,
    context,
    baseURL,
  }) => {
    await seedPrefs(context, baseURL!, { role: 'employee' });
    await page.goto('/admin/settings');
    await ready(page);
    await expect(page.getByRole('heading', { name: "You don't have access" }).last()).toBeVisible();
    await expect(page.getByText('This area is being built')).toHaveCount(0);
    // shell is still there so the user can go elsewhere
    await expect(page.locator('nav.sidebar')).toBeVisible();
  });

  test('the same route renders for an owner', async ({ page, context, baseURL }) => {
    await seedPrefs(context, baseURL!, { role: 'owner' });
    await page.goto('/admin/settings');
    await ready(page);
    // The real admin screen now lives here (4.6b); the mock session has no API, so only the page frame is checked.
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await expect(page.getByText('This area is being built')).toHaveCount(0);
  });

  test(
    'role preview menu switches the role and the nav follows',
    { tag: '@desktop' },
    async ({ page }) => {
      await page.goto('/dashboard');
      await ready(page);
      expect(await navLabels(page)).toContain('Organization');
      await page.locator('#role-switch').click();
      await page.getByRole('menuitemradio', { name: 'Employee' }).click();
      await expect(page.locator('#role-switch')).toContainText('Employee');
      await expect.poll(async () => (await navLabels(page)).includes('Organization')).toBe(false);
      await expect(page.locator('#me-menu')).toContainText('Sarah Lee');
    },
  );

  test('dashboard blocks are permission-aware (employee has no approvals block)', async ({
    page,
    context,
    baseURL,
  }) => {
    await seedPrefs(context, baseURL!, { role: 'employee' });
    await page.goto('/dashboard');
    await ready(page);
    await expect(page.getByTestId('kpi-dueToday')).toBeVisible();
    await expect(page.getByTestId('kpi-approvals')).toHaveCount(0);
    await seedPrefs(context, baseURL!, { role: 'manager' });
    await page.reload();
    await expect(page.getByTestId('kpi-approvals')).toBeVisible();
  });
});
