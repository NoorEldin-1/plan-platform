import { expect, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { expectNoOverflow, type Locale } from '../journey-helpers';
import { expectNoSeriousA11yViolations, ready, type Theme } from '../shell/helpers';
import { matrixFixtures, signedIn } from './support';

/**
 * Core journey, keyboard only, in every locale x viewport combination: skip to the content, reach the projects list
 * through the navigation, open the project and open one of its planning views, then open the notification centre. Nothing is
 * clicked; every step is checked with axe. The full business journeys (MVP, Phase 1 demo, social demo) run in all four
 * combinations in tests/e2e/acceptance/.
 */
interface Combo {
  locale: Locale;
  mobile: boolean;
  theme: Theme;
  label: string;
}
const COMBOS: Combo[] = [
  { locale: 'en', mobile: false, theme: 'light', label: 'EN desktop' },
  { locale: 'ar', mobile: false, theme: 'dark', label: 'AR desktop' },
  { locale: 'en', mobile: true, theme: 'dark', label: 'EN phone' },
  { locale: 'ar', mobile: true, theme: 'light', label: 'AR phone' },
];

/** Presses Tab until the element is focused (keyboard only, bounded). */
async function tabTo(page: Page, target: ReturnType<Page['locator']>, max = 80): Promise<void> {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

for (const combo of COMBOS) {
  test(`keyboard-only core journey: ${combo.label}`, async ({ browser }) => {
    const { projectId } = matrixFixtures();
    const context = await signedIn(browser, 'owner', combo);
    const page = await context.newPage();

    await page.goto('/dashboard');
    await ready(page);
    // 1. The first Tab reveals the skip link; Enter moves to the content.
    await page.keyboard.press('Tab');
    const skip = page.locator('a[href="#main"]').first();
    await expect(skip).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#main$/);
    await expectNoSeriousA11yViolations(page);

    // 2. Navigation -> projects.
    const nav = page.locator(`a[href="/projects"]`).first();
    await tabTo(page, nav);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/projects$/);
    await ready(page);
    await expectNoSeriousA11yViolations(page);
    if (combo.mobile) await expectNoOverflow(page);

    // 3. Open the matrix project from the list.
    const open = page.locator(`a[href^="/projects/${projectId}"]`).first();
    await tabTo(page, open, 200);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/`));
    await ready(page);
    await expectNoSeriousA11yViolations(page);

    // 4. Move to the sprints view of the project.
    const sprints = page.locator(`a[href="/projects/${projectId}/sprints"]`).first();
    await tabTo(page, sprints, 200);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/sprints`));
    await ready(page);
    await expectNoSeriousA11yViolations(page);
    if (combo.mobile) await expectNoOverflow(page);

    // 5. The notification centre, reached from the keyboard too.
    await page.goto('/dashboard');
    await ready(page);
    const bell = page.locator('a[href="/notifications"]').first();
    await tabTo(page, bell, 200);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/notifications$/);
    await expect(page.locator('h1').first()).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute(
      'dir',
      combo.locale === 'ar' ? 'rtl' : 'ltr',
    );
    await expectNoSeriousA11yViolations(page);
    await context.close();
  });
}
