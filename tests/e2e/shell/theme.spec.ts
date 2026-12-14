import { expect } from '@playwright/test';
import { test } from '../fixtures';
import { cookieValue, ready, seedPrefs } from './helpers';

test.describe('Theme', () => {
  test('light by default and toggles to dark and back', async ({ page }) => {
    await page.goto('/dashboard');
    await ready(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.locator('#theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.locator('#theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test('dark theme applies the dark tokens', async ({ page, context, baseURL }) => {
    await seedPrefs(context, baseURL!, { theme: 'dark' });
    await page.goto('/dashboard');
    await ready(page);
    const vars = await page.evaluate(() => {
      const s = getComputedStyle(document.documentElement);
      return {
        bg: s.getPropertyValue('--bg').trim(),
        surface: s.getPropertyValue('--surface').trim(),
        brand: s.getPropertyValue('--brand').trim(),
        scheme: s.colorScheme,
      };
    });
    // the CSS pipeline may minify hex values, so compare case-insensitively and expand shorthand
    const hex = (v: string) =>
      (/^#[0-9a-f]{3}$/i.test(v)
        ? '#' + [...v.slice(1)].map((c) => c + c).join('')
        : v
      ).toLowerCase();
    expect({ bg: hex(vars.bg), surface: hex(vars.surface), brand: hex(vars.brand) }).toEqual({
      bg: '#050505',
      surface: '#111111',
      brand: '#3b82f6',
    });
    expect(vars.scheme).toContain('dark');
    const bodyBg = await page.evaluate(
      () => getComputedStyle(document.querySelector('.frame')!).backgroundColor,
    );
    expect(bodyBg).toBe('rgb(11, 11, 11)'); // --shell in dark
  });

  test('persists in a cookie across reloads and navigation', async ({ page, context }) => {
    await page.goto('/dashboard');
    await ready(page);
    await page.locator('#theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await cookieValue(context, 'plan-theme')).toBe('dark');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.goto('/login');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });

  test('no flash: the server HTML already has the theme before any script runs', async ({
    request,
    baseURL,
  }) => {
    const res = await request.get(`${baseURL}/dashboard`, {
      headers: { cookie: 'plan-theme=dark' },
    });
    expect(await res.text()).toMatch(/<html[^>]*data-theme="dark"/);
    const res2 = await request.get(`${baseURL}/login`, { headers: { cookie: 'plan-theme=dark' } });
    expect(await res2.text()).toMatch(/<html[^>]*data-theme="dark"/);
  });

  test('first paint with JavaScript disabled is already dark', async ({ browser, baseURL }) => {
    const ctx = await browser.newContext({ javaScriptEnabled: false });
    await seedPrefs(ctx, baseURL!, { theme: 'dark' });
    const page = await ctx.newPage();
    await page.goto(`${baseURL}/dashboard`);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const bg = await page.evaluate(
      () => getComputedStyle(document.querySelector('.frame')!).backgroundColor,
    );
    expect(bg).toBe('rgb(11, 11, 11)');
    await ctx.close();
  });
});
