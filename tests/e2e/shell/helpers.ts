import AxeBuilder from '@axe-core/playwright';
import { expect, type BrowserContext, type Page } from '@playwright/test';

export type Locale = 'en' | 'ar';
export type Theme = 'light' | 'dark';

export interface Prefs {
  locale?: Locale;
  theme?: Theme;
  sidebar?: 'expanded' | 'collapsed';
  role?: string;
  org?: string;
}

/** Seeds the same cookies the app writes itself, so a test starts in a known state (before first paint). */
export async function seedPrefs(context: BrowserContext, baseURL: string, prefs: Prefs = {}) {
  const url = new URL(baseURL);
  const cookie = (name: string, value: string) => ({
    name,
    value,
    domain: url.hostname,
    path: '/',
  });
  const list = [
    cookie('plan-locale', prefs.locale ?? 'en'),
    cookie('plan-theme', prefs.theme ?? 'light'),
    cookie('plan-sidebar', prefs.sidebar ?? 'expanded'),
    cookie('plan-role', prefs.role ?? 'manager'),
  ];
  if (prefs.org) list.push(cookie('plan-org', prefs.org));
  await context.addCookies(list);
}

export async function cookieValue(
  context: BrowserContext,
  name: string,
): Promise<string | undefined> {
  return (await context.cookies()).find((c) => c.name === name)?.value;
}

/** Changes the theme or the language the way the screen offers it: in the bar, or in the account menu on a phone. */
export async function toggle(page: Page, what: 'theme' | 'lang') {
  const inBar = page.locator(`#${what}-toggle`);
  if (await inBar.isVisible()) return inBar.click();
  await page.locator('#me-menu').click();
  await page
    .getByRole('menuitem', {
      name: what === 'theme' ? /^(Toggle theme|تبديل المظهر)$/ : /^(العربية|English)$/,
    })
    .click();
}

/** Waits until the app is hydrated and interactive (the theme toggle responds). */
export async function ready(page: Page) {
  await page.waitForLoadState('domcontentloaded');
  // Pages sit under loading boundaries (route skeletons): their content streams in after the first paint and React
  // reveals it in a batch. Until then the finished markup also exists once more inside a hidden `div#S:n`, which
  // would make strict locators match twice and would hold back autofocus. Wait until every boundary is revealed.
  await page.waitForFunction(() => !document.querySelector('div[hidden][id^="S:"]'));
  // hydration marker: React attaches fiber keys to DOM nodes
  await page.waitForFunction(() => {
    const els = [...document.querySelectorAll('body button, body input')];
    return (
      els.length > 0 && els.every((el) => Object.keys(el).some((k) => k.startsWith('__react')))
    );
  });
}

/** Fails on any serious/critical axe violation (WCAG 2.2 AA tag set). */
export async function expectNoSeriousA11yViolations(page: Page) {
  // entrance animations blend colours mid-flight and would randomise contrast: measure the settled page
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity,
      ),
  );
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .exclude('nextjs-portal')
    .analyze();
  const bad = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const summary = bad
    .map(
      (v) =>
        `${v.id} (${v.impact}): ${v.nodes
          .slice(0, 3)
          .map((n) => `${n.target.join(' ')} ${(n.any[0]?.message ?? '').slice(0, 140)}`)
          .join(' | ')}`,
    )
    .join('\n');
  expect(bad, summary).toEqual([]);
}

export const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1280) <= 760;
