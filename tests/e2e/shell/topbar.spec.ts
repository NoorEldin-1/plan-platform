import { expect } from '@playwright/test';
import { test } from '../fixtures';
import { settleAnimations } from '../axe-settle';
import { ready, seedPrefs } from './helpers';

/** Everything in the bar that can be seen must be whole, inside the screen and not under something else. */
for (const locale of ['en', 'ar'] as const)
  test(`the top bar fits every screen (${locale})`, async ({ page, context, baseURL }) => {
    for (const width of [360, 390, 768, 1024, 1280]) {
      await seedPrefs(context, baseURL!, { locale });
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/dashboard');
      await ready(page);
      // the role preview exists in development only
      await page.addStyleTag({ content: '#role-switch { display: none }' });
      await settleAnimations(page);
      const covered = await page.locator('.topbar').evaluate((bar) =>
        [...bar.querySelectorAll('a, button, input')]
          .filter((el) => el.getClientRects().length > 0)
          .filter((el) => {
            const b = el.getBoundingClientRect();
            const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
            return b.left < 0 || b.right > innerWidth || !top || !(el === top || el.contains(top));
          })
          .map((el) => el.id || el.getAttribute('aria-label') || el.textContent),
      );
      expect(covered, `at ${width}px`).toEqual([]);
      await expect(page.getByTestId('notification-bell')).toBeInViewport({ ratio: 1 });
      await expect(page.locator('#me-menu')).toBeInViewport({ ratio: 1 });
      expect((await page.locator('#global-search').boundingBox())!.width).toBeGreaterThan(40);
    }
  });

test('on a phone the guide, language and theme are in the account menu', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/dashboard');
  await ready(page);
  await page.locator('#me-menu').click();
  await expect(page.getByRole('menuitem', { name: 'User guide' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Toggle theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.locator('#me-menu').click();
  await page.getByRole('menuitem', { name: 'العربية' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

  // the search field takes the whole bar while it is used
  await page.locator('#global-search').click();
  await expect
    .poll(async () => (await page.locator('.topbar .search').boundingBox())!.width)
    .toBeGreaterThan(300);
  await page.locator('#global-search').press('Tab');
  expect(
    await page.evaluate(() => document.activeElement?.closest('.topbar') !== null),
    'Tab stays in the bar',
  ).toBe(true);
  await expect(page.locator('#me-menu')).toBeVisible();
});
