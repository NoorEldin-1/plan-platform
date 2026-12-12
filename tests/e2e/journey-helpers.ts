import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Browser, BrowserContext } from '@playwright/test';
import { ready, seedPrefs } from './shell/helpers';

/** Axe (WCAG 2.2 AA) on the settled page: entrance animations blend colours mid-flight and would randomise contrast. */
export async function settledAxe(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity,
      ),
  );
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const bad = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual(
    [],
  );
}

// ---- shared helpers for the MVP journey ---------------------------------------------------------------------------

export const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
export const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
export const PASSWORD = 'Passw0rd!';

export function psql(statement: string): string {
  return execFileSync(
    'docker',
    [
      'exec',
      POSTGRES_CONTAINER,
      'psql',
      '-U',
      'postgres',
      '-d',
      'plan',
      '-At',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      statement,
    ],
    { stdio: 'pipe' },
  )
    .toString()
    .trim();
}
export const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
export const membershipOf = (email: string): string =>
  psql(
    `SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(email)}) LIMIT 1`,
  );

export type Locale = 'en' | 'ar';
const MESSAGES: Record<Locale, unknown> = {
  en: JSON.parse(readFileSync(resolve(__dirname, '../../apps/web/messages/en.json'), 'utf8')),
  ar: JSON.parse(readFileSync(resolve(__dirname, '../../apps/web/messages/ar.json'), 'utf8')),
};
/** Looks a UI string up in the shipped message catalogue (`a.b.c`), so assertions follow the locale. */
export function msg(locale: Locale, key: string): string {
  let cur: unknown = MESSAGES[locale];
  for (const part of key.split('.')) cur = (cur as Record<string, unknown> | undefined)?.[part];
  if (typeof cur !== 'string') throw new Error(`missing ${locale} message ${key}`);
  return cur;
}

export interface Viewport {
  width: number;
  height: number;
}
export const PHONE: Viewport = { width: 390, height: 844 };
export const DESKTOP: Viewport = { width: 1280, height: 800 };

/** A fresh browser context at the given viewport (a real phone profile at 390px: touch, mobile UA, DPR 3). */
export async function newContext(browser: Browser, viewport: Viewport): Promise<BrowserContext> {
  return browser.newContext(
    viewport.width <= 480
      ? { viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 3 }
      : { viewport },
  );
}

/** Signs `email` in through the real Keycloak (the locale cookie is switched after sign-in, as the other specs do). */
export async function signInContext(
  browser: Browser,
  email: string,
  locale: Locale,
  viewport: Viewport,
): Promise<BrowserContext> {
  const context = await newContext(browser, viewport);
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await page.goto('/login');
  await ready(page);
  await page.getByRole('button', { name: /Continue with SSO/ }).click();
  await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill(email);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(/\/dashboard$/);
  if (locale !== 'en') await seedPrefs(context, BASE, { locale });
  await page.close();
  return context;
}

/** Page width never exceeds the viewport (no sideways scrolling on a phone). */
export async function expectNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}
