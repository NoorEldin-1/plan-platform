import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { ready, seedPrefs } from '../shell/helpers';

const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
export const OWNER = 'ownerA@orga.test';
export const MEMBER = 'memberA@orga.test';
export const MARK = `c${Date.now().toString(36)}`;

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
export const ORG = `(SELECT m.organization_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower('${OWNER}') LIMIT 1)`;

export async function signedIn(
  browser: Browser,
  email: string,
  options: { locale?: 'en' | 'ar'; mobile?: boolean } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(
    options.mobile ? { viewport: { width: 375, height: 700 }, hasTouch: true } : {},
  );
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
  await seedPrefs(context, BASE, { locale: options.locale ?? 'en', theme: 'light' });
  return { context, page };
}

export const composer = (page: Page) => page.getByTestId('chat-composer');
export const message = (page: Page, text: string) =>
  page.getByTestId('chat-message').filter({ hasText: text });
export const channel = (page: Page, name: string) =>
  page.getByTestId('chat-channel').filter({ hasText: name });

export async function openChat(page: Page, path = '/chat'): Promise<void> {
  await page.goto(path);
  await ready(page);
  await expect(page.getByTestId('chat')).toBeVisible();
}
export async function say(page: Page, text: string): Promise<void> {
  await composer(page).click();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await expect(message(page, text)).toHaveCount(1);
}
export async function createChannel(page: Page, name: string, secret = false): Promise<string> {
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New channel' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: /^Name/ }).fill(name);
  if (secret) await dialog.getByText('Only the people you add').click();
  await dialog.getByRole('button', { name: 'Create channel' }).click();
  await expect(page).toHaveURL(/\/chat\/[0-9a-f-]{36}$/);
  await expect(channel(page, name)).toHaveAttribute('aria-current', 'page');
  return page.url().split('/').pop()!;
}
/** The live connection is up when a message of the other side can arrive. */
export const live = (page: Page) =>
  page.waitForResponse((r) => r.url().includes('/rt/ticket') && r.ok(), { timeout: 30_000 });

/** Both chat specs use the same organization at the same time, so nobody turns the feature off for the other. */
/** The API keeps flags for up to 5 seconds, and a change made in the database does not tell it: wait that long. */
export const chatOn = async () => {
  psql(
    `INSERT INTO tenant_feature_flags (organization_id, key, enabled) VALUES (${ORG}, 'chat', true) ON CONFLICT (organization_id, key) DO UPDATE SET enabled = true`,
  );
  await new Promise((done) => setTimeout(done, 5500));
};
