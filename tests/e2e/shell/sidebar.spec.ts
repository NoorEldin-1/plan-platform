import { expect } from '@playwright/test';
import { test } from '../fixtures';
import { cookieValue, ready, seedPrefs } from './helpers';

// Tags (not test.skip) decide where each group runs: see the project definitions in playwright.config.ts.
// On a phone the sidebar is a fixed bottom bar, so the collapse/expand behaviour only exists on desktop and the
// bottom-bar layout only on mobile.

test.describe('Sidebar (desktop)', { tag: '@desktop' }, () => {
  test('expanded by default with group headings, org card and collapse toggle', async ({
    page,
  }) => {
    await page.goto('/dashboard');
    await ready(page);
    const sb = page.locator('nav.sidebar');
    await expect(sb).toHaveClass(/expanded/);
    await expect(page.locator('#sidebar-toggle')).toHaveAttribute('aria-expanded', 'true');
    await expect(sb.locator('.side-group').first()).toHaveText('Overview');
    await expect(sb.locator('.side-group')).toHaveCount(6); // overview, work, studio, insights, administration, system
  });

  test('collapse and expand with the button, width changes and labels hide', async ({ page }) => {
    await page.goto('/dashboard');
    await ready(page);
    const sb = page.locator('nav.sidebar');
    const wide = (await sb.boundingBox())!.width;
    await page.locator('#sidebar-toggle').click();
    await expect(sb).not.toHaveClass(/expanded/);
    await expect(page.locator('#sidebar-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.side-group')).toHaveCount(0);
    await expect(sb.locator('.side-label').first()).toBeHidden();
    await expect.poll(async () => (await sb.boundingBox())!.width).toBeLessThan(wide / 2);
    await page.locator('#sidebar-toggle').click();
    await expect(sb).toHaveClass(/expanded/);
    await expect.poll(async () => (await sb.boundingBox())!.width).toBeGreaterThan(200);
  });

  test('the [ shortcut toggles it, but not while typing in an input', async ({ page }) => {
    await page.goto('/dashboard');
    await ready(page);
    const sb = page.locator('nav.sidebar');
    await page.locator('main').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('[');
    await expect(sb).not.toHaveClass(/expanded/);
    await page.keyboard.press('[');
    await expect(sb).toHaveClass(/expanded/);
    await page.goto('/projects');
    await ready(page);
    const search = page.getByRole('textbox', { name: 'Search projects' });
    await search.focus();
    await page.keyboard.type('[');
    await expect(page.locator('nav.sidebar')).toHaveClass(/expanded/);
    await expect(search).toHaveValue('[');
  });

  test('state persists across reload and navigation (cookie, no flash)', async ({
    page,
    context,
    request,
    baseURL,
  }) => {
    await page.goto('/dashboard');
    await ready(page);
    await page.locator('#sidebar-toggle').click();
    await expect(page.locator('nav.sidebar')).not.toHaveClass(/expanded/);
    expect(await cookieValue(context, 'plan-sidebar')).toBe('collapsed');
    await page.reload();
    await expect(page.locator('nav.sidebar')).not.toHaveClass(/expanded/);
    await page.locator('a[data-nav="components"]').click();
    await expect(page).toHaveURL(/\/components$/);
    await expect(page.locator('nav.sidebar')).not.toHaveClass(/expanded/);
    const html = await (
      await request.get(`${baseURL}/dashboard`, { headers: { cookie: 'plan-sidebar=collapsed' } })
    ).text();
    expect(html).toMatch(/class="frame"/);
    expect(html).not.toMatch(/class="frame is-expanded"/);
  });

  test('collapsed items show a tooltip chip on hover and keep accessible names', async ({
    page,
    context,
    baseURL,
  }) => {
    await seedPrefs(context, baseURL!, { sidebar: 'collapsed' });
    await page.goto('/dashboard');
    await ready(page);
    const link = page.getByRole('link', { name: 'Projects', exact: true });
    await expect(link).toBeVisible();
    await link.hover();
    await expect(link.locator('.tip')).toHaveCSS('opacity', '1');
  });

  test('sidebar and topbar stay put while only the main area scrolls (sticky shell)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 500 });
    await page.goto('/components');
    await ready(page);
    const before = await page.locator('header.topbar').boundingBox();
    await page.locator('main#main').evaluate((el) => el.scrollTo(0, 1200));
    const after = await page.locator('header.topbar').boundingBox();
    expect(after!.y).toBe(before!.y);
    expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0);
    expect(await page.locator('main#main').evaluate((el) => el.scrollTop)).toBeGreaterThan(300);
  });
});

test.describe('Mobile bottom bar', { tag: '@mobile' }, () => {
  test('sidebar becomes a bottom bar; toggle and group headings are hidden', async ({ page }) => {
    await page.goto('/dashboard');
    await ready(page);
    const vp = page.viewportSize()!;
    const bar = (await page.locator('nav.sidebar').boundingBox())!;
    expect(bar.y).toBeGreaterThan(vp.height - 100);
    expect(bar.width).toBeGreaterThan(vp.width * 0.9);
    await expect(page.locator('#sidebar-toggle')).toBeHidden();
    await expect(page.locator('.side-group').first()).toBeHidden();
    await expect(page.locator('main#main')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      vp.width,
    );
  });

  test('bottom bar links navigate', async ({ page }) => {
    await page.goto('/dashboard');
    await ready(page);
    await page.locator('a[data-nav="components"]').scrollIntoViewIfNeeded();
    await page.locator('a[data-nav="components"]').click();
    await expect(page).toHaveURL(/\/components$/);
  });
});
