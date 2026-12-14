import { expect } from '@playwright/test';
import { test } from '../fixtures';
import type { Locale } from '../journey-helpers';
import { expectNoOverflow } from '../journey-helpers';
import { expectNoSeriousA11yViolations, type Theme } from '../shell/helpers';
import { landing, ROUTES } from './routes';
import { matrixFixtures, roleCtx, signedIn, visit, type Role } from './support';

/**
 * Every route in all four locale x viewport combinations (EN/AR x desktop/phone), light and dark sampled across them,
 * for one role allowed to open it (the client for the portal, the owner for everything else). Each page is checked
 * with axe (WCAG 2.2 AA, no serious or critical violation), for its text direction, and on the phone for sideways
 * scrolling.
 */
interface Combo {
  locale: Locale;
  mobile: boolean;
  theme: Theme;
  label: string;
}
const COMBOS: Combo[] = [
  { locale: 'en', mobile: false, theme: 'light', label: 'EN desktop light' },
  { locale: 'ar', mobile: false, theme: 'dark', label: 'AR desktop dark' },
  { locale: 'en', mobile: true, theme: 'dark', label: 'EN phone dark' },
  { locale: 'ar', mobile: true, theme: 'light', label: 'AR phone light' },
];

const roleFor = (template: string): Role => (template.startsWith('/portal') ? 'client' : 'owner');

for (const combo of COMBOS) {
  test.describe(combo.label, () => {
    for (const route of ROUTES) {
      test(`${route.template}`, async ({ browser }) => {
        const role = roleFor(route.template);
        const f = matrixFixtures();
        const want = route.expect(await roleCtx(role), f);
        const context = await signedIn(browser, role, combo);
        const page = await context.newPage();
        const seen = await visit(page, route.url(f), combo.locale);
        expect({ kind: seen.kind, at: seen.at }, `HTTP ${seen.status}`).toEqual({
          kind: want.kind,
          at: landing(route, want, f),
        });
        await expect(page.locator('html')).toHaveAttribute(
          'dir',
          combo.locale === 'ar' ? 'rtl' : 'ltr',
        );
        await expect(page.locator('html')).toHaveAttribute('data-theme', combo.theme);
        await expectNoSeriousA11yViolations(page);
        if (combo.mobile) await expectNoOverflow(page);
        await context.close();
      });
    }
  });
}
