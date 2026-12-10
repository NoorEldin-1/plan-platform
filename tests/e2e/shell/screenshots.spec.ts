import path from 'node:path';
import { test } from '@playwright/test';
import { ready, seedPrefs } from './helpers';

// Visual review artifacts (gitignored). Run on desktop only; compare by eye with design/reference/plan-reference.html.
const OUT = path.resolve(__dirname, '../../../apps/web/test-results-local');

test.describe('screenshots', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1000, 'desktop only');
  test.use({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });

  test('dashboard light EN', async ({ page, context, baseURL }) => {
    await seedPrefs(context, baseURL!, { locale: 'en', theme: 'light' });
    await page.goto('/dashboard');
    await ready(page);
    await page.screenshot({ path: path.join(OUT, 'dashboard-light-en.png') });
  });

  test('dashboard dark AR', async ({ page, context, baseURL }) => {
    await seedPrefs(context, baseURL!, { locale: 'ar', theme: 'dark' });
    await page.goto('/dashboard');
    await ready(page);
    await page.screenshot({ path: path.join(OUT, 'dashboard-dark-ar.png') });
  });
});
