import { expect } from '@playwright/test';
import { test } from '../fixtures';
import { ready } from './helpers';

test.describe('Keyboard navigation', () => {
  test('first Tab reveals the skip link; Enter jumps to main content', async ({ page }) => {
    await page.goto('/dashboard');
    await ready(page);
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#main$/);
  });

  test('Tab walks through every sidebar link in order, each gets a visible focus ring, Enter navigates', async ({
    page,
  }) => {
    await page.goto('/dashboard');
    await ready(page);
    const expected = await page
      .locator('nav.sidebar a.side-btn')
      .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
    expect(expected.length).toBeGreaterThan(8);
    // focus the first sidebar link directly, then tab through
    await page.locator('nav.sidebar a.side-btn').first().focus();
    const seen: (string | null)[] = [];
    for (let i = 0; i < expected.length; i++) {
      const label = await page.evaluate(
        () => document.activeElement?.getAttribute('aria-label') ?? null,
      );
      seen.push(label);
      const ring = await page.evaluate(() => getComputedStyle(document.activeElement!).boxShadow);
      expect(ring, `focus ring on ${label}`).not.toBe('none');
      await page.keyboard.press('Tab');
    }
    expect(seen).toEqual(expected);
    // after the last link the toggle button is next
    if ((page.viewportSize()?.width ?? 1280) > 760)
      await expect(page.locator('#sidebar-toggle')).toBeFocused();

    await page.getByRole('link', { name: 'Design system', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/components$/);
    await expect(page.getByRole('link', { name: 'Design system', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Design system');
  });

  test('sidebar toggle is operable with Enter and Space', { tag: '@desktop' }, async ({ page }) => {
    await page.goto('/dashboard');
    await ready(page);
    const toggle = page.locator('#sidebar-toggle');
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('nav.sidebar')).not.toHaveClass(/expanded/);
    await expect(toggle).toBeFocused();
    await page.keyboard.press('Space');
    await expect(page.locator('nav.sidebar')).toHaveClass(/expanded/);
  });

  test('org switcher menu: open with Enter, arrows move, Escape closes and returns focus', async ({
    page,
  }) => {
    await page.goto('/dashboard');
    await ready(page);
    const trigger = page.locator('#org-switch');
    await trigger.focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu', { name: 'Switch organization' });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitemradio').first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitemradio').nth(1)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test('switching organization from the menu updates the shell and persists', async ({
    page,
    context,
  }) => {
    await page.goto('/dashboard');
    await ready(page);
    await page.locator('#org-switch').click();
    await page.getByRole('menuitemradio', { name: /Atlas Retail Group/ }).click();
    await expect(page.locator('#org-switch')).toContainText('Atlas Retail Group');
    expect((await context.cookies()).find((c) => c.name === 'plan-org')?.value).toBe('org-b');
  });

  test('Ctrl+K focuses the search field', async ({ page }) => {
    await page.goto('/dashboard');
    await ready(page);
    await page.locator('main').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+k');
    await expect(page.locator('#global-search')).toBeFocused();
  });
});
