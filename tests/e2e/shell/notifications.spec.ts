import { expect, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { expectNoSeriousA11yViolations, ready, seedPrefs, type Locale } from './helpers';

// Dev-tools mock session + in-memory notification store (same rules as the API for read state and preferences).
// Every test gets its own copy through the `plan-mock-ns` cookie, so tests are independent and re-runnable.
const uniq = () => Math.random().toString(36).slice(2, 7);

async function open(
  page: Page,
  context: BrowserContext,
  baseURL: string,
  path: string,
  opts: { role?: string; locale?: Locale } = {},
) {
  await seedPrefs(context, baseURL, {
    role: opts.role ?? 'owner',
    ...(opts.locale ? { locale: opts.locale } : {}),
  });
  if (!(await context.cookies()).some((c) => c.name === 'plan-mock-ns')) {
    await context.addCookies([
      {
        name: 'plan-mock-ns',
        value: `n${uniq()}${uniq()}`,
        domain: new URL(baseURL).hostname,
        path: '/',
      },
    ]);
  }
  await page.goto(path);
  await ready(page);
}

const items = (page: Page) => page.getByTestId('notification-item');

test.describe('Notification center (mock session)', () => {
  test('the bell shows the unread count and opens the notification center', async ({
    page,
    context,
    baseURL,
  }) => {
    await open(page, context, baseURL!, '/dashboard');
    await expect(page.getByTestId('notification-badge')).toHaveText('2');
    await expect(page.getByTestId('notification-bell')).toHaveAccessibleName('Notifications 2');
    await page.getByTestId('notification-bell').click();
    await expect(page).toHaveURL(/\/notifications$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
    await expect(items(page)).toHaveCount(5);
  });

  test('tabs filter by read state and group under day headings', async ({
    page,
    context,
    baseURL,
  }) => {
    await open(page, context, baseURL!, '/notifications');
    await expect(page.getByText('Today', { exact: true }).first()).toBeVisible();
    await page.getByRole('tab', { name: /Unread/ }).click();
    await expect(items(page)).toHaveCount(2);
    await page.getByRole('tab', { name: /^Read/ }).click();
    await expect(items(page)).toHaveCount(3);
    await page.getByRole('tab', { name: /All/ }).click();
    await expect(items(page)).toHaveCount(5);
  });

  test('mark read / unread per item updates the bell; mark all read clears it', async ({
    page,
    context,
    baseURL,
  }) => {
    await open(page, context, baseURL!, '/notifications');
    const first = items(page).first();
    await expect(first).toHaveAttribute('data-read', 'false');
    await first.getByRole('button', { name: 'Mark read' }).click();
    await expect(first).toHaveAttribute('data-read', 'true');
    await expect(page.getByTestId('notification-badge')).toHaveText('1');
    await first.getByRole('button', { name: 'Mark unread' }).click();
    await expect(page.getByTestId('notification-badge')).toHaveText('2');

    await page.getByTestId('mark-all-read').click();
    await expect(page.getByTestId('notification-badge')).toHaveCount(0);
    await expect(page.getByTestId('mark-all-read')).toBeDisabled();
    await page.reload();
    await ready(page);
    await expect(page.locator('[data-testid="notification-item"][data-read="false"]')).toHaveCount(
      0,
    );
    await page.getByRole('tab', { name: /Unread/ }).click();
    await expect(page.getByText('You are all caught up')).toBeVisible();
  });

  test('preferences persist; security and critical are locked on', async ({
    page,
    context,
    baseURL,
  }) => {
    await open(page, context, baseURL!, '/notifications');
    const taskEmail = page.getByTestId('pref-task-email');
    await expect(taskEmail).not.toBeChecked();
    await page.locator('label', { has: taskEmail }).click();
    await expect(taskEmail).toBeChecked();
    await page.reload();
    await ready(page);
    await expect(page.getByTestId('pref-task-email')).toBeChecked();
    for (const category of ['security', 'critical']) {
      for (const channel of ['in_app', 'email']) {
        const sw = page.getByTestId(`pref-${category}-${channel}`);
        await expect(sw).toBeChecked();
        await expect(sw).toBeDisabled();
      }
    }
    await expect(page.getByText('Required by organization policy').first()).toBeVisible();
  });

  test('administrators see delivery failures, other roles do not', async ({
    page,
    context,
    baseURL,
  }) => {
    await open(page, context, baseURL!, '/notifications', { role: 'owner' });
    await expect(page.getByTestId('delivery-failures')).toContainText('Connection timeout');
    await expect(page.getByTestId('delivery-row')).toHaveCount(1);
    await open(page, context, baseURL!, '/notifications', { role: 'employee' });
    await expect(page.getByTestId('delivery-failures')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
  });

  test('Arabic: RTL layout and Arabic notification text', async ({ page, context, baseURL }) => {
    await open(page, context, baseURL!, '/notifications', { locale: 'ar' });
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1, name: 'الإشعارات' })).toBeVisible();
    await expect(page.getByText('المهمة WEB-107 موعدها اليوم')).toBeVisible();
    await expect(page.getByRole('tab', { name: /غير المقروءة/ })).toBeVisible();
    await expect(page.getByTestId('notification-bell')).toHaveAccessibleName('الإشعارات 2');
  });

  test('has no serious accessibility violations (light)', async ({ page, context, baseURL }) => {
    await open(page, context, baseURL!, '/notifications');
    await expectNoSeriousA11yViolations(page);
  });
});
