import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { settleAnimations } from '../axe-settle';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';

/**
 * The built-in chat with two people in two browsers against the REAL stack: live delivery, unread, editing, deleting,
 * private channels, losing the connection, a long conversation, and the phone and Arabic layouts.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const MARK = `c${Date.now().toString(36)}`;

test.describe.configure({ mode: 'serial', timeout: 90_000 });

function psql(statement: string): string {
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
const ORG = `(SELECT m.organization_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower('${OWNER}') LIMIT 1)`;

async function signedIn(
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

const composer = (page: Page) => page.getByTestId('chat-composer');
const message = (page: Page, text: string) =>
  page.getByTestId('chat-message').filter({ hasText: text });
const channel = (page: Page, name: string) =>
  page.getByTestId('chat-channel').filter({ hasText: name });

async function openChat(page: Page, path = '/chat'): Promise<void> {
  await page.goto(path);
  await ready(page);
  await expect(page.getByTestId('chat')).toBeVisible();
}
async function say(page: Page, text: string): Promise<void> {
  await composer(page).click();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await expect(message(page, text)).toHaveCount(1);
}
async function createChannel(page: Page, name: string, secret = false): Promise<string> {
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
const live = (page: Page) =>
  page.waitForResponse((r) => r.url().includes('/rt/ticket') && r.ok(), { timeout: 30_000 });

test.beforeAll(() => {
  psql(
    `INSERT INTO tenant_feature_flags (organization_id, key, enabled) VALUES (${ORG}, 'chat', true) ON CONFLICT (organization_id, key) DO UPDATE SET enabled = true`,
  );
});
test.afterAll(() => {
  psql(`DELETE FROM tenant_feature_flags WHERE organization_id = ${ORG} AND key = 'chat'`);
});

test.describe('Chat with real sessions', () => {
  test('two people talk live: send, edit, delete, and the badge on another page', async ({
    browser,
  }) => {
    const owner = await signedIn(browser, OWNER);
    const member = await signedIn(browser, MEMBER);
    await Promise.all([live(owner.page), openChat(owner.page)]);
    await Promise.all([live(member.page), openChat(member.page)]);

    await say(owner.page, `hello ${MARK}`);
    await expect(message(member.page, `hello ${MARK}`)).toBeVisible({ timeout: 15_000 });
    await say(member.page, `answer ${MARK}`);
    await expect(message(owner.page, `answer ${MARK}`)).toBeVisible();
    // sent once, shown once, on both sides
    await expect(message(owner.page, `hello ${MARK}`)).toHaveCount(1);
    await expect(message(member.page, `hello ${MARK}`)).toHaveCount(1);

    // edit with the arrow-up shortcut
    await composer(owner.page).click();
    await owner.page.keyboard.press('ArrowUp');
    const edit = owner.page.getByTestId('chat-edit');
    await expect(edit).toBeVisible();
    await edit.click();
    await owner.page.keyboard.press('End');
    await owner.page.keyboard.type(' changed');
    await owner.page.keyboard.press('Enter');
    await expect(message(member.page, `hello ${MARK} changed`)).toContainText('(edited)');

    // delete through the message actions
    await message(owner.page, `hello ${MARK} changed`).hover();
    await owner.page.getByRole('button', { name: 'Delete message' }).click();
    await owner.page.getByRole('dialog').getByRole('button', { name: 'Delete message' }).click();
    await expect(message(owner.page, `hello ${MARK}`)).toHaveCount(0);
    await expect(message(member.page, `hello ${MARK}`)).toHaveCount(0);

    // nobody can edit somebody else's message
    await message(owner.page, `answer ${MARK}`).hover();
    await expect(owner.page.getByRole('button', { name: 'Copy text' })).toBeVisible();
    await expect(owner.page.getByRole('button', { name: 'Edit message' })).toHaveCount(0);

    // a mention reaches the badge while the other person is elsewhere
    await Promise.all([live(member.page), member.page.goto('/notifications')]);
    await ready(member.page);
    await composer(owner.page).click();
    await owner.page.keyboard.type('@Member');
    await expect(owner.page.getByRole('option', { name: 'Member A' })).toBeVisible();
    await owner.page.keyboard.press('Enter');
    await owner.page.keyboard.type(`look ${MARK}`);
    await owner.page.keyboard.press('Enter');
    await expect(message(owner.page, `look ${MARK}`)).toHaveCount(1);
    await expect(member.page.getByTestId('chat-badge')).toContainText('1', { timeout: 15_000 });
    // opening the chat shows where the new messages start, and clears the badge
    await member.page.locator('a[data-nav="chat"]').click();
    await expect(member.page.getByTestId('chat-new-line')).toBeVisible();
    await expect(member.page.getByTestId('chat-badge')).toHaveCount(0);
    await owner.context.close();
    await member.context.close();
  });

  test('a private channel does not exist for the others until they are added', async ({
    browser,
  }) => {
    const owner = await signedIn(browser, OWNER);
    const member = await signedIn(browser, MEMBER);
    await Promise.all([live(owner.page), openChat(owner.page)]);
    await Promise.all([live(member.page), openChat(member.page)]);
    const name = `secret-${MARK}`;
    const id = await createChannel(member.page, name, true);
    await say(member.page, `hidden ${MARK}`);

    await expect(channel(owner.page, name)).toHaveCount(0);
    await openChat(owner.page, `/chat/${id}`);
    await expect(owner.page.getByText("You can't read this conversation")).toBeVisible();
    await expect(owner.page.getByText(`hidden ${MARK}`)).toHaveCount(0);

    await member.page.getByRole('button', { name: 'Members' }).click();
    await member.page.getByRole('dialog').getByRole('button', { name: 'Add people' }).click();
    const add = member.page.getByRole('dialog');
    await add.getByRole('combobox', { name: 'Find people' }).fill('Owner');
    await add.getByRole('option', { name: 'Owner A' }).click();
    await add.getByRole('button', { name: 'Add', exact: true }).click();

    // it appears by itself, and what is said from now on arrives live
    await expect(channel(owner.page, name)).toBeVisible({ timeout: 15_000 });
    await channel(owner.page, name).click();
    await expect(message(owner.page, `hidden ${MARK}`)).toBeVisible();
    await say(member.page, `welcome ${MARK}`);
    await expect(message(owner.page, `welcome ${MARK}`)).toBeVisible({ timeout: 15_000 });
    await owner.context.close();
    await member.context.close();
  });

  test('a lost connection loses nothing and sends nothing twice', async ({ browser }) => {
    const owner = await signedIn(browser, OWNER);
    const member = await signedIn(browser, MEMBER);
    await Promise.all([live(owner.page), openChat(owner.page)]);
    await openChat(member.page);

    await owner.context.setOffline(true);
    await composer(owner.page).click();
    await owner.page.keyboard.type(`offline ${MARK}`);
    await owner.page.keyboard.press('Enter');
    await expect(message(owner.page, `offline ${MARK}`)).toContainText('Not sent.');
    await say(member.page, `meanwhile ${MARK}`);
    await owner.context.setOffline(false);
    await message(owner.page, `offline ${MARK}`)
      .getByRole('button', { name: 'Send again' })
      .click({ timeout: 5_000 })
      .catch(() => undefined); // the page may already have sent it by itself
    await expect(message(owner.page, `offline ${MARK}`)).not.toContainText('Not sent.', {
      timeout: 40_000,
    });
    await openChat(owner.page);
    await expect(message(owner.page, `meanwhile ${MARK}`)).toHaveCount(1);
    await expect(message(owner.page, `offline ${MARK}`)).toHaveCount(1);
    await owner.context.close();
    await member.context.close();
  });

  test('a long conversation: opens at the end, scrolls to the start, few rows in the page', async ({
    browser,
  }) => {
    const { context, page } = await signedIn(browser, OWNER);
    await openChat(page);
    const id = await createChannel(page, `long-${MARK}`);
    psql(`
      INSERT INTO chat_messages (organization_id, channel_id, author_user_id, seq, root_no, change_no, client_id, body, body_text, created_at)
      SELECT c.organization_id, c.id, c.created_by_user_id, n, n, n, gen_random_uuid(),
             jsonb_build_object('type','doc','content',jsonb_build_array(jsonb_build_object('type','paragraph','content',jsonb_build_array(jsonb_build_object('type','text','text','row ' || n || ' end'))))),
             'row ' || n || ' end', now() - ((1000 - n) / 10) * interval '1 day'
        FROM chat_channels c, generate_series(1, 1000) n WHERE c.id = '${id}';
      UPDATE chat_channels SET last_seq = 1000, root_count = 1000, last_change = 1000, last_message_at = now() WHERE id = '${id}'`);
    await openChat(page, `/chat/${id}`);
    await expect(message(page, 'row 1000 end')).toBeInViewport();

    const scroll = page.getByTestId('chat-scroll');
    const first = message(page, 'row 1 end');
    await expect(async () => {
      await scroll.evaluate((el) => el.scrollBy(0, -4000));
      expect(await page.getByTestId('chat-message').count()).toBeLessThanOrEqual(200);
      await expect(first).toBeVisible({ timeout: 200 });
    }).toPass({ timeout: 60_000 });
    await expect(page.getByText(`This is the start of long-${MARK}`)).toBeVisible();

    await page.getByTestId('chat-to-bottom').click();
    await expect(message(page, 'row 1000 end')).toBeInViewport();
    expect(await page.getByTestId('chat-message').count()).toBeLessThanOrEqual(200);
    await context.close();
  });

  test('keyboard: Ctrl+J switches, and a draft waits in its conversation', async ({ browser }) => {
    const { context, page } = await signedIn(browser, OWNER);
    await openChat(page);
    await createChannel(page, `draft-${MARK}`);
    await composer(page).click();
    await page.keyboard.type('not finished');
    await page.keyboard.press('Control+j');
    await page.getByRole('combobox', { name: 'Go to a conversation' }).fill('everyone');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 2, name: 'Everyone' })).toBeVisible();
    await expect(composer(page)).toHaveText('');
    await page.goBack();
    await expect(composer(page)).toHaveText('not finished');
    await context.close();
  });

  for (const locale of ['en', 'ar'] as const)
    test(`phone and accessibility (${locale})`, async ({ browser }) => {
      const phone = await signedIn(browser, OWNER, { locale, mobile: true });
      await openChat(phone.page);
      // one pane at a time: the list first
      await expect(phone.page.getByTestId('chat-channel').first()).toBeVisible();
      await expect(phone.page.getByTestId('chat-conversation')).toBeHidden();
      await phone.page.getByTestId('chat-channel').first().click();
      await expect(phone.page.getByTestId('chat-conversation')).toBeVisible();
      await expect(phone.page.getByTestId('chat-channel').first()).toBeHidden();
      await expect(composer(phone.page)).toBeInViewport();
      const wide = await phone.page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(wide, 'sideways scrolling').toBeLessThanOrEqual(0);
      await settleAnimations(phone.page);
      await expectNoSeriousA11yViolations(phone.page);
      await phone.context.close();

      const desk = await signedIn(browser, OWNER, { locale });
      await openChat(desk.page);
      await settleAnimations(desk.page);
      await expectNoSeriousA11yViolations(desk.page);
      await desk.context.close();
    });

  test('the page is a 404 when the organization has chat off', async ({ browser }) => {
    const { context, page } = await signedIn(browser, OWNER);
    psql(
      `UPDATE tenant_feature_flags SET enabled = false WHERE organization_id = ${ORG} AND key = 'chat'`,
    );
    await expect(async () => {
      expect((await page.goto('/chat'))?.status()).toBe(404);
    }).toPass({ timeout: 20_000 });
    await expect(page.locator('a[data-nav="chat"]')).toHaveCount(0);
    await context.close();
  });
});
