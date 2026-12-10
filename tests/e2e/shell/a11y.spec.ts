import { test } from '@playwright/test';
import {
  expectNoSeriousA11yViolations,
  ready,
  seedPrefs,
  type Locale,
  type Theme,
} from './helpers';

// Animations are disabled so axe never measures colors mid-fade.
test.use({ reducedMotion: 'reduce' });

const PAGES = [
  { name: 'dashboard', path: '/dashboard' },
  { name: 'components gallery', path: '/components' },
  { name: 'login', path: '/login' },
  { name: 'select organization', path: '/select-organization' },
  { name: 'coming soon placeholder', path: '/projects' },
  { name: 'no access (owner-only route as employee)', path: '/admin/settings', role: 'employee' },
  { name: 'not found', path: '/definitely/not/a/page' },
] as const;

for (const locale of ['en', 'ar'] as Locale[]) {
  for (const theme of ['light', 'dark'] as Theme[]) {
    test.describe(`axe ${locale} ${theme}`, () => {
      for (const p of PAGES) {
        test(`${p.name} has no serious or critical violations`, async ({
          page,
          context,
          baseURL,
        }) => {
          await seedPrefs(context, baseURL!, {
            locale,
            theme,
            role: 'role' in p ? p.role : 'manager',
          });
          await page.goto(p.path);
          await ready(page);
          await expectNoSeriousA11yViolations(page);
        });
      }
    });
  }
}
