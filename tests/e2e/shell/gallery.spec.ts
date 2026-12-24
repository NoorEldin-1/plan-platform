import { expect } from '@playwright/test';
import { test } from '../fixtures';
import { ready, seedPrefs } from './helpers';

test.describe('Component gallery', () => {
  test('shows every component section in all states', async ({ page }) => {
    await page.goto('/components');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Design system');
    for (const section of [
      'Tokens',
      'Buttons',
      'Badges & keys',
      'Avatars',
      'Progress',
      'Cards',
      'Inputs & fields',
      'Select',
      'Checkbox, switch, radio',
      'Segmented & tabs',
      'Tooltip, popover, menu',
      'Modal, drawer, toast, confirm',
      'States',
    ]) {
      await expect(page.getByRole('heading', { level: 2, name: section })).toBeAttached();
    }
    for (const state of ['Loading', 'Empty', 'Error', 'No access']) {
      await expect(page.locator('.ds-st-l', { hasText: state })).toBeAttached();
    }
  });

  test('select is fully keyboard operable', async ({ page }) => {
    await page.goto('/components');
    await ready(page);
    const select = page.getByRole('combobox', { name: /^Status(?! \()/ });
    await select.scrollIntoViewIfNeeded();
    await select.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('listbox')).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('listbox')).toBeHidden();
    await expect(select).toContainText('In Progress');
    await expect(select).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox')).toBeHidden();
    await expect(select).toContainText('In Progress');
  });

  test('modal traps focus and closes with Escape', async ({ page }) => {
    await page.goto('/components');
    await ready(page);
    const open = page.getByRole('button', { name: 'Open modal' });
    await open.click();
    const dialog = page.getByRole('dialog', { name: 'New task' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Title')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
  });

  test('drawer opens from the inline-end edge (right in LTR, left in RTL)', async ({
    page,
    context,
    baseURL,
  }) => {
    await page.goto('/components');
    await ready(page);
    await page.getByRole('button', { name: 'Open drawer' }).click();
    const drawer = page.getByRole('dialog', { name: 'Task details' });
    await expect(drawer).toBeVisible();
    await page.waitForTimeout(500);
    const vp = page.viewportSize()!;
    const box = (await drawer.boundingBox())!;
    // It floats 12px inside the frame; on a phone it fills the screen.
    expect(box.x + box.width).toBeGreaterThanOrEqual(vp.width - 14);
    if (vp.width > 640) expect(box.x).toBeGreaterThan(vp.width / 2);
    else expect(box.width).toBe(vp.width);
    await page.keyboard.press('Escape');
    await seedPrefs(context, baseURL!, { locale: 'ar' });
    await page.reload();
    await ready(page);
    await page.getByRole('button', { name: 'فتح درج' }).click();
    const drawerAr = page.getByRole('dialog', { name: 'تفاصيل المهمة' });
    await expect(drawerAr).toBeVisible();
    await page.waitForTimeout(500);
    expect((await drawerAr.boundingBox())!.x).toBeLessThanOrEqual(14);
  });

  test('toasts appear in a live region and dismiss themselves', async ({ page }) => {
    await page.goto('/components');
    await ready(page);
    await page.getByRole('button', { name: 'Show toast', exact: true }).click();
    const toast = page.locator('.toasts .toast', { hasText: 'Changes saved' });
    await expect(toast).toBeVisible();
    await expect(page.locator('.toasts')).toHaveAttribute('aria-live', 'polite');
    await expect(toast).toBeHidden({ timeout: 8000 });
  });

  test('tabs, menu and popover keyboard behaviour', async ({ page }) => {
    await page.goto('/components');
    await ready(page);
    const tab = page.getByRole('tab', { name: 'Overview' });
    await tab.scrollIntoViewIfNeeded();
    await tab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Tasks' })).toBeFocused();
    await expect(page.getByRole('tab', { name: 'Tasks' })).toHaveAttribute('aria-selected', 'true');

    const menuBtn = page.getByRole('button', { name: 'Actions menu' });
    await menuBtn.scrollIntoViewIfNeeded();
    await menuBtn.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Edit' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menuBtn).toBeFocused();

    await page.getByRole('button', { name: 'Popover', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Popover' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Popover' })).toBeHidden();
  });

  test('tooltip appears on keyboard focus', async ({ page }) => {
    await page.goto('/components');
    await ready(page);
    const trigger = page.getByRole('button', { name: 'Hover or focus me' });
    await trigger.scrollIntoViewIfNeeded();
    await trigger.focus();
    await expect(page.getByRole('tooltip')).toHaveText('Helpful hint');
  });

  test('arabic gallery is RTL with translated labels', async ({ page, context, baseURL }) => {
    await seedPrefs(context, baseURL!, { locale: 'ar' });
    await page.goto('/components');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('نظام التصميم');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  });
});
