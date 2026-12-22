import { expect } from '@playwright/test';
import { test } from '../fixtures';
import { cookieValue, ready, seedPrefs } from './helpers';

test.describe('English (LTR)', () => {
  test('html lang/dir and sidebar on the inline-start (left) side', async ({
    page,
    context,
    baseURL,
  }) => {
    await seedPrefs(context, baseURL!, { locale: 'en' });
    await page.goto('/dashboard');
    await ready(page);
    const html = page.locator('html');
    await expect(html).toHaveAttribute('lang', 'en');
    await expect(html).toHaveAttribute('dir', 'ltr');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Welcome back');
    const vp = page.viewportSize()!;
    if (vp.width > 760) {
      const sb = (await page.locator('nav.sidebar').boundingBox())!;
      const main = (await page.locator('main#main').boundingBox())!;
      expect(sb.x).toBeLessThan(main.x);
    }
  });
});

test.describe('Arabic (RTL)', () => {
  test('html lang=ar dir=rtl, Arabic copy, Arabic-Indic digits, mirrored layout', async ({
    page,
    context,
    baseURL,
  }) => {
    await seedPrefs(context, baseURL!, { locale: 'ar' });
    await page.goto('/dashboard');
    await ready(page);
    const html = page.locator('html');
    await expect(html).toHaveAttribute('lang', 'ar');
    await expect(html).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('أهلًا بعودتك');
    await expect(page.getByTestId('kpi-open').locator('.hm-kv')).toHaveText(/[٠-٩]/);
    const vp = page.viewportSize()!;
    if (vp.width > 760) {
      const sb = (await page.locator('nav.sidebar').boundingBox())!;
      const main = (await page.locator('main#main').boundingBox())!;
      expect(sb.x).toBeGreaterThan(main.x); // sidebar is on the right in RTL
    }
    // the brand mark sits at the inline-start (right) of the top bar
    const brand = (await page.locator('.brandmark').boundingBox())!;
    expect(brand.x).toBeGreaterThan(vp.width / 2);
  });

  test(
    'directional icons are mirrored',
    { tag: '@desktop' },
    async ({ page, context, baseURL }) => {
      await seedPrefs(context, baseURL!, { locale: 'ar', sidebar: 'expanded' });
      await page.goto('/dashboard');
      await ready(page);
      const transform = await page
        .locator('#sidebar-toggle svg')
        .evaluate((el) => getComputedStyle(el).transform);
      expect(transform).toBe('matrix(-1, 0, 0, 1, 0, 0)');
    },
  );
});

test.describe('Locale switch', () => {
  test('toggle swaps language, flips direction and persists in a cookie across reloads', async ({
    page,
    context,
    baseURL,
  }) => {
    await seedPrefs(context, baseURL!, { locale: 'en' });
    await page.goto('/dashboard');
    await ready(page);
    await page.locator('#lang-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    expect(await cookieValue(context, 'plan-locale')).toBe('ar');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('أهلًا بعودتك');
    // and back
    await ready(page);
    await page.locator('#lang-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    expect(await cookieValue(context, 'plan-locale')).toBe('en');
  });

  test('bare pages switch language too', async ({ page, context, baseURL }) => {
    await seedPrefs(context, baseURL!, { locale: 'en' });
    await page.goto('/login');
    await ready(page);
    await page.locator('[data-act="lang"]').first().click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('تسجيل الدخول إلى Plane');
  });

  test('server-rendered HTML already carries the locale (no flash)', async ({
    request,
    baseURL,
  }) => {
    const res = await request.get(`${baseURL}/dashboard`, {
      headers: { cookie: 'plan-locale=ar' },
    });
    const html = await res.text();
    expect(html).toMatch(/<html[^>]*lang="ar"[^>]*dir="rtl"/);
  });
});
