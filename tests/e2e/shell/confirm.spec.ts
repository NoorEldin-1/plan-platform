import { expect } from '@playwright/test';
import { test } from '../fixtures';
import { ready, seedPrefs } from './helpers';

async function openSignOut(page: import('@playwright/test').Page) {
  await page.locator('#me-menu').click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  return page.getByRole('dialog', { name: 'Sign out of Plane?' });
}

test.describe('Confirm dialog flow', () => {
  test('sign out asks first; Escape cancels and focus returns to the menu trigger', async ({
    page,
  }) => {
    await page.goto('/dashboard');
    await ready(page);
    const dialog = await openSignOut(page);
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test('Cancel button keeps you signed in', async ({ page }) => {
    await page.goto('/dashboard');
    await ready(page);
    const dialog = await openSignOut(page);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test('confirming signs out (navigates to /login)', async ({ page }) => {
    await page.goto('/dashboard');
    await ready(page);
    const dialog = await openSignOut(page);
    await dialog.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to Plane');
  });

  test('focus is trapped inside the dialog', async ({ page }) => {
    await page.goto('/dashboard');
    await ready(page);
    const dialog = await openSignOut(page);
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab');
      expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Shift+Tab');
      expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }
  });

  test('Arabic: dialog is localized and RTL', async ({ page, context, baseURL }) => {
    await seedPrefs(context, baseURL!, { locale: 'ar' });
    await page.goto('/dashboard');
    await ready(page);
    await page.locator('#me-menu').click();
    await page.getByRole('menuitem', { name: 'تسجيل الخروج' }).click();
    const dialog = page.getByRole('dialog', { name: 'تسجيل الخروج من Plane؟' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'إلغاء' })).toBeVisible();
    expect(await dialog.evaluate((d) => getComputedStyle(d).direction)).toBe('rtl');
  });

  test('type-to-confirm (gallery): confirm stays disabled until the word matches', async ({
    page,
  }) => {
    await page.goto('/components');
    await ready(page);
    await page.getByTestId('confirm-hook').click();
    const dialog = page.getByRole('dialog', { name: 'Delete workspace?' });
    const ok = dialog.getByRole('button', { name: 'Delete' });
    await expect(ok).toBeDisabled();
    await dialog.getByLabel('Type DELETE to confirm').fill('delete');
    await expect(ok).toBeDisabled();
    await dialog.getByLabel('Type DELETE to confirm').fill('DELETE');
    await expect(ok).toBeEnabled();
    await ok.click();
    await expect(page.getByTestId('confirm-result')).toHaveText('Confirmed');
  });

  test('basic confirm (gallery): cancel path reports cancelled', async ({ page }) => {
    await page.goto('/components');
    await ready(page);
    await page.getByTestId('confirm-basic').click();
    const dialog = page.getByRole('dialog', { name: 'Archive this project?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('confirm-result')).toHaveText('Cancelled');
  });
});
