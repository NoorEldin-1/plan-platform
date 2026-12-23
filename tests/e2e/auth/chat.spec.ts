import { expect } from '@playwright/test';
import { test } from '../fixtures';
import { settleAnimations } from '../axe-settle';
import { expectNoSeriousA11yViolations, ready } from '../shell/helpers';
import {
  MARK,
  MEMBER,
  ORG,
  OWNER,
  channel,
  chatOn,
  composer,
  createChannel,
  live,
  message,
  openChat,
  psql,
  say,
  signedIn,
} from './chat-support';

/**
 * The built-in chat with two people in two browsers against the REAL stack: live delivery, unread, editing, deleting,
 * private channels, losing the connection, a long conversation, and the phone and Arabic layouts.
 */
test.describe.configure({ mode: 'serial', timeout: 90_000 });

test.beforeAll(() => void chatOn());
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

    // a written address opens and is shown without its https://, a list has its bullets
    await composer(owner.page).click();
    await owner.page.keyboard.type(`see https://example.com/${MARK}. thanks`);
    await owner.page.keyboard.press('Enter');
    await expect(message(owner.page, `see example.com/${MARK}. thanks`)).toHaveCount(1);
    const link = message(member.page, `example.com/${MARK}`).getByRole('link');
    await expect(link).toHaveAttribute('href', `https://example.com/${MARK}`);
    await composer(owner.page).click();
    await owner.page.keyboard.type(`- first ${MARK}`);
    await owner.page.keyboard.press('Enter');
    await owner.page.keyboard.type('second');
    await owner.page.getByRole('button', { name: 'Send', exact: true }).click();
    // too long for a message: it stays in the field, with the reason
    await composer(owner.page).click();
    await owner.page.evaluate(() => document.execCommand('insertText', false, 'x'.repeat(10_050)));
    await owner.page.keyboard.press('Enter');
    await expect(owner.page.getByText('longer than 10,000 characters')).toBeVisible();
    await expect(composer(owner.page)).toContainText('xxxx');
    await owner.page.keyboard.press('Control+a');
    await owner.page.keyboard.press('Delete');
    const list = message(member.page, `first ${MARK}`).locator('ul');
    await expect(list.locator('li')).toHaveCount(2);
    await expect(list).toHaveCSS('list-style-type', 'disc');

    // own messages are on the other side, without the name; everybody else sees who wrote
    const own = message(owner.page, `see example.com/${MARK}`);
    await expect(own).toHaveClass(/is-mine/);
    await expect(own).not.toContainText('Owner A');
    await expect(message(member.page, `see example.com/${MARK}`)).not.toHaveClass(/is-mine/);
    const edge = async (page: Page) => {
      const bubble = await message(page, `see example.com/${MARK}`)
        .locator('.ch-text')
        .boundingBox();
      const area = await page.getByTestId('chat-scroll').boundingBox();
      return area!.x + area!.width - (bubble!.x + bubble!.width);
    };
    expect(await edge(owner.page)).toBeLessThan(60);
    expect(await edge(member.page)).toBeGreaterThan(60);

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

    // archived: it can be read, not written in; brought back: everybody has it again without loading the page
    const menu = async (item: string) => {
      await member.page.getByRole('button', { name: 'More', exact: true }).click();
      await member.page.getByRole('menuitem', { name: item }).click();
    };
    await menu('Archive channel');
    await member.page.getByRole('dialog').getByRole('button', { name: 'Archive channel' }).click();
    await expect(owner.page.getByText('This channel is archived.')).toBeVisible();
    await expect(composer(owner.page)).toHaveCount(0);
    await expect(channel(owner.page, name)).toHaveCount(0);
    await menu('Bring back from archive');
    await expect(composer(owner.page)).toBeVisible();
    await expect(channel(owner.page, name)).toBeVisible();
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

  test('a pressed conversation opens at once: what is typed next cannot land in the one before', async ({
    browser,
  }) => {
    const { context, page } = await signedIn(browser, OWNER);
    await openChat(page);
    const name = `switch-${MARK}`;
    await createChannel(page, name);
    await channel(page, 'Everyone').click();
    await expect(page.getByRole('heading', { level: 2, name: 'Everyone' })).toBeVisible();
    const title = await channel(page, name).evaluate(async (el) => {
      (el as HTMLElement).click();
      await new Promise((done) => setTimeout(done));
      return document.querySelector('[data-testid="chat-conversation"] h2')?.textContent;
    });
    expect(title).toContain(name);
    await page.goBack();
    await expect(page.getByRole('heading', { level: 2, name: 'Everyone' })).toBeVisible();
    await page.goForward();
    await expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
    await context.close();
  });

  test('a table pasted from a spreadsheet keeps its cells and rows apart', async ({ browser }) => {
    const { context, page } = await signedIn(browser, OWNER);
    await openChat(page);
    await createChannel(page, `table-${MARK}`);
    await composer(page).click();
    await composer(page).evaluate((el) => {
      const data = new DataTransfer();
      data.setData(
        'text/html',
        '<table><tr><td>Item</td><td>Qty</td></tr><tr><td>Pen</td><td>5</td></tr><tr><td><p>Ink</p></td><td><p>7</p></td></tr></table>',
      );
      el.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await expect(composer(page)).toHaveText('Item | Qty\nPen | 5\nInk | 7', { useInnerText: true });
    await context.close();
  });

  test('keyboard: Ctrl+J switches, and a draft waits in its conversation', async ({ browser }) => {
    const { context, page } = await signedIn(browser, OWNER);
    await openChat(page);
    await createChannel(page, `draft-${MARK}`);
    await composer(page).click();
    await page.keyboard.type('not finished');
    // Escape leaves the switcher, also with words in its field, and typing goes on in the message
    await page.keyboard.press('Control+j');
    await page.getByRole('combobox', { name: 'Go to a conversation' }).fill('nobody');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(composer(page)).toBeFocused();
    await page.keyboard.press('Control+j');
    await page.getByRole('combobox', { name: 'Go to a conversation' }).fill('everyone');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 2, name: 'Everyone' })).toBeVisible();
    await expect(composer(page)).toHaveText('');
    await page.goBack();
    await expect(composer(page)).toHaveText('not finished');
    // a refresh of the page (another language, a renewed session) keeps the screen: it does not start again
    await page.getByTestId('chat').evaluate((el) => el.setAttribute('data-same', ''));
    await page.locator('#lang-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('[data-testid="chat"][data-same]')).toBeVisible();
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

  test('tablet: one pane while the sidebar is open, both when it is closed', async ({
    browser,
  }) => {
    const { context, page } = await signedIn(browser, OWNER);
    await page.setViewportSize({ width: 768, height: 1000 });
    await openChat(page);
    const list = page.getByTestId('chat-channel').first();
    const conversation = page.getByTestId('chat-conversation');
    const back = conversation.getByRole('button', { name: 'Back to conversations' });
    await list.click();
    await expect(conversation).toBeVisible();
    await expect(list).toBeHidden();
    expect((await conversation.boundingBox())!.width).toBeGreaterThan(420);
    await back.click();
    await expect(list).toBeVisible();
    await expect(conversation).toBeHidden();
    // more room: the list beside the conversation
    await page.setViewportSize({ width: 1100, height: 1000 });
    await list.click();
    await expect(conversation).toBeVisible();
    await expect(list).toBeVisible();
    await expect(back).toBeHidden();
    await context.close();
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
