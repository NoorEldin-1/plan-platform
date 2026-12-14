import { expect } from '@playwright/test';
import { test } from '../fixtures';
import { ready } from './helpers';

const spy = () => {
  const w = window as unknown as { __vt: number; __vtTypes: string[] };
  w.__vt = 0;
  w.__vtTypes = [];
  const orig = document.startViewTransition?.bind(document);
  if (!orig) return;
  document.startViewTransition = ((cb: () => unknown) => {
    w.__vt++;
    w.__vtTypes.push(document.documentElement.dataset.vt ?? '');
    return orig(cb as never);
  }) as typeof document.startViewTransition;
};

test.describe('Motion system', () => {
  test('page changes use a View Transition (page) when motion is allowed', async ({ page }) => {
    await page.addInitScript(spy);
    await page.goto('/dashboard');
    await ready(page);
    const supported = await page.evaluate(() => typeof document.startViewTransition === 'function');
    expect(supported, 'Chromium ships the View Transitions API').toBe(true);
    await page.locator('a[data-nav="components"]').click();
    await expect(page).toHaveURL(/\/components$/);
    expect(await page.evaluate(() => (window as unknown as { __vt: number }).__vt)).toBeGreaterThan(
      0,
    );
    expect(
      await page.evaluate(() => (window as unknown as { __vtTypes: string[] }).__vtTypes),
    ).toContain('page');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Design system');
  });

  test('theme change uses the circular reveal transition', async ({ page }) => {
    await page.addInitScript(spy);
    await page.goto('/dashboard');
    await ready(page);
    const supported = await page.evaluate(() => typeof document.startViewTransition === 'function');
    expect(supported, 'Chromium ships the View Transitions API').toBe(true);
    await page.locator('#theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(
      await page.evaluate(() => (window as unknown as { __vtTypes: string[] }).__vtTypes),
    ).toContain('theme');
  });

  test.describe('reduced motion', () => {
    test.use({ reducedMotion: 'reduce' });

    test('navigation and theme change skip View Transitions entirely', async ({ page }) => {
      await page.addInitScript(spy);
      await page.goto('/dashboard');
      await ready(page);
      await page.locator('#theme-toggle').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await page.locator('a[data-nav="components"]').click();
      await expect(page).toHaveURL(/\/components$/);
      expect(await page.evaluate(() => (window as unknown as { __vt: number }).__vt)).toBe(0);
    });

    test('CSS animations and transitions are disabled', async ({ page }) => {
      await page.goto('/dashboard');
      await ready(page);
      const dur = await page
        .locator('.btn')
        .first()
        .evaluate((el) => {
          const s = getComputedStyle(el);
          return { t: s.transitionDuration, a: s.animationName };
        });
      expect(dur.a).toBe('none');
      expect(parseFloat(dur.t)).toBeLessThan(0.001);
    });

    test('no entrance stagger classes are applied', async ({ page }) => {
      await page.goto('/dashboard');
      await ready(page);
      await expect(page.locator('.enter')).toHaveCount(0);
    });
  });

  test('stagger entrance runs when motion is allowed', async ({ page }) => {
    await page.goto('/dashboard');
    await page.waitForSelector('.card');
    await expect
      .poll(async () =>
        page.evaluate(
          () => document.querySelectorAll('.card.enter, .page-head.enter, .hm-head').length,
        ),
      )
      .toBeGreaterThan(0);
  });
});
