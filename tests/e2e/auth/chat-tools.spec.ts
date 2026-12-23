import { expect, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { settleAnimations } from '../axe-settle';
import { expectNoSeriousA11yViolations } from '../shell/helpers';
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
 * What people do with messages besides writing them, with two people at once: threads, reactions, pins, files, search,
 * links to one message, muting, who is writing and who is here.
 */
test.describe.configure({ mode: 'serial', timeout: 120_000 });

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const reactions = (page: Page, text: string) =>
  message(page, text).first().getByTestId('chat-reaction');
const act = async (page: Page, text: string, name: string) => {
  await message(page, text).first().hover();
  await page.getByRole('toolbar').getByRole('button', { name, exact: true }).click();
};
const more = async (page: Page, item: string) => {
  await page
    .getByTestId('chat-conversation')
    .getByRole('button', { name: 'More', exact: true })
    .click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
};
async function both(browser: Parameters<typeof signedIn>[0]) {
  const [owner, member] = await Promise.all([signedIn(browser, OWNER), signedIn(browser, MEMBER)]);
  await Promise.all([
    live(owner.page),
    live(member.page),
    openChat(owner.page),
    openChat(member.page),
  ]);
  return { owner, member };
}

test.beforeAll(() => chatOn());
test.afterAll(() => {
  psql(`DELETE FROM tenant_feature_flags WHERE organization_id = ${ORG} AND key = 'chat'`);
});

test.describe('Chat tools with real sessions', () => {
  test('a thread, live on both sides, and the notification leads into it', async ({ browser }) => {
    const { owner, member } = await both(browser);
    await say(owner.page, `question ${MARK}`);
    await expect(message(member.page, `question ${MARK}`)).toBeVisible({ timeout: 15_000 });

    await act(member.page, `question ${MARK}`, 'Reply in a thread');
    const thread = member.page.getByTestId('chat-thread');
    await expect(thread).toContainText('No replies yet');
    await member.page.getByTestId('chat-reply').click();
    await member.page.keyboard.type(`first reply ${MARK}`);
    // the other side sees that somebody writes, in the thread only
    await act(owner.page, `question ${MARK}`, 'Reply in a thread');
    await member.page.keyboard.type('!');
    await member.page.keyboard.press('Enter');
    await expect(thread.getByTestId('chat-message')).toHaveCount(2);
    await expect(
      owner.page.getByTestId('chat-thread').getByText(`first reply ${MARK}`),
    ).toBeVisible({ timeout: 15_000 });
    // the answer is not a message of the conversation; the message shows how many there are
    const list = owner.page.getByTestId('chat-scroll');
    await expect(list.getByText(`first reply ${MARK}`)).toHaveCount(0);
    await expect(list.getByTestId('chat-thread-line')).toContainText('1 reply');

    await owner.page.keyboard.press('Escape');
    await expect(owner.page.getByTestId('chat-thread')).toHaveCount(0);
    await owner.page.goBack();
    await expect(owner.page.getByTestId('chat-thread')).toBeVisible();

    await owner.page.goto('/notifications');
    await owner.page.getByText('replied in a thread').first().click();
    await expect(
      owner.page.getByTestId('chat-thread').getByText(`first reply ${MARK}`),
    ).toBeVisible({ timeout: 15_000 });
    await owner.context.close();
    await member.context.close();
  });

  test('reactions and pins reach the other person', async ({ browser }) => {
    const { owner, member } = await both(browser);
    const text = `decision ${MARK}`;
    await say(owner.page, text);
    await expect(message(member.page, text)).toBeVisible({ timeout: 15_000 });
    await act(member.page, text, 'React with 👍');
    await expect(reactions(owner.page, text)).toContainText('👍1', { timeout: 15_000 });
    await reactions(owner.page, text).click();
    await expect(reactions(member.page, text)).toContainText('👍2', { timeout: 15_000 });
    await reactions(member.page, text).click();
    await expect(reactions(owner.page, text)).toContainText('👍1');
    // another emoji through the picker, with the keyboard
    await act(owner.page, text, 'Add a reaction');
    await expect(owner.page.getByTestId('chat-emoji')).toBeVisible();
    await owner.page.getByTestId('chat-emoji').getByRole('button', { name: '🚀' }).click();
    await expect(reactions(member.page, text)).toHaveCount(2);

    await more(member.page, 'Pinned messages');
    await expect(member.page.getByTestId('chat-pins')).toContainText('Nothing is pinned');
    await act(owner.page, text, 'Pin message');
    await expect(member.page.getByTestId('chat-pins').getByTestId('chat-hit')).toContainText(text, {
      timeout: 15_000,
    });
    await member.page
      .getByTestId('chat-pins')
      .getByRole('button', { name: 'Unpin message' })
      .click();
    await expect(message(owner.page, text)).not.toContainText('Pinned by', { timeout: 15_000 });
    await owner.context.close();
    await member.context.close();
  });

  test('files: a picture and a document, checked for viruses, opened by the other person', async ({
    browser,
  }) => {
    const { owner, member } = await both(browser);
    await owner.page.getByTestId('chat-file-input').setInputFiles([
      { name: `shot-${MARK}.png`, mimeType: 'image/png', buffer: PNG },
      { name: `notes-${MARK}.txt`, mimeType: 'text/plain', buffer: Buffer.from('notes') },
    ]);
    // Back in the text, so that Enter sends them.
    await expect(owner.page.locator('.ch-composer [contenteditable=true]').first()).toBeFocused();
    const drafts = owner.page.getByTestId('chat-draft-files');
    await expect(drafts.getByRole('listitem')).toHaveCount(2);
    await composer(owner.page).click();
    await owner.page.keyboard.type(`files ${MARK}`);
    // Enter while they are still uploading: the message goes by itself when they are stored
    await owner.page.keyboard.press('Enter');
    await expect(drafts).toHaveCount(0, { timeout: 60_000 });

    const sent = message(member.page, `files ${MARK}`);
    await expect(sent.getByTestId('chat-file')).toHaveCount(2, { timeout: 15_000 });
    await expect(sent.locator('a[data-testid="chat-file"]')).toHaveCount(2, { timeout: 120_000 });
    await expect(sent.getByRole('img', { name: `shot-${MARK}.png` })).toBeVisible();
    // a press shows it large, here
    await sent.getByRole('img', { name: `shot-${MARK}.png` }).click();
    const viewer = member.page.getByRole('dialog', { name: `shot-${MARK}.png` });
    await expect(viewer.getByRole('img')).toBeVisible();
    await expect(viewer.getByRole('link', { name: 'Download' })).toBeVisible();
    await settleAnimations(member.page);
    await expectNoSeriousA11yViolations(member.page);
    await member.page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    // What the link gives this person, not the new tab: a browser may report the download before the tab.
    const link = sent.getByRole('link', { name: new RegExp(`notes-${MARK}`) });
    const file = await member.page.request.get((await link.getAttribute('href'))!);
    expect(file.headers()['content-disposition']).toContain(`notes-${MARK}.txt`);
    expect(await file.text()).toBe('notes');

    await more(member.page, 'Files');
    await expect(member.page.getByTestId('chat-files').getByTestId('chat-file')).toHaveCount(2);

    // a refused file says why and does not go out
    await owner.page.getByTestId('chat-file-input').setInputFiles({
      name: 'setup.exe',
      mimeType: 'application/x-msdownload',
      buffer: Buffer.from('MZ'),
    });
    await expect(drafts).toContainText('This file type is not allowed');
    await owner.page.getByTestId('chat-send').click();
    await expect(owner.page.getByText('A file was not uploaded.')).toBeVisible();
    await drafts.getByRole('button', { name: 'Remove setup.exe' }).click();
    await expect(drafts).toHaveCount(0);

    // the connection breaks during an upload: the same file goes again without choosing it
    let broken = true;
    await owner.page.route('**/*', (r) =>
      broken && r.request().method() === 'PUT' ? r.abort() : r.fallback(),
    );
    const late = `late-${MARK}.txt`;
    await owner.page
      .getByTestId('chat-file-input')
      .setInputFiles({ name: late, mimeType: 'text/plain', buffer: Buffer.from('late') });
    await expect(drafts).toContainText('The upload failed');
    broken = false;
    await drafts.getByRole('button', { name: `Upload ${late} again` }).click();
    await owner.page.getByTestId('chat-send').click();
    await expect(member.page.getByTestId('chat-files').getByText(late)).toBeVisible({
      timeout: 60_000,
    });
    await owner.context.close();
    await member.context.close();
  });

  test('search in Arabic and English leads to an old message, and back to the newest', async ({
    browser,
  }) => {
    const { context, page } = await signedIn(browser, OWNER);
    await openChat(page);
    const id = await createChannel(page, `find-${MARK}`);
    psql(`
      INSERT INTO chat_messages (organization_id, channel_id, author_user_id, seq, root_no, change_no, client_id, body, body_text, created_at)
      SELECT c.organization_id, c.id, c.created_by_user_id, n, n, n, gen_random_uuid(),
             jsonb_build_object('type','doc','content',jsonb_build_array(jsonb_build_object('type','paragraph','content',jsonb_build_array(jsonb_build_object('type','text','text', t.txt))))),
             t.txt, now() - (600 - n) * interval '1 minute'
        FROM chat_channels c, generate_series(1, 600) n,
             LATERAL (SELECT CASE n WHEN 100 THEN 'ميزانية المشروع النهائية' WHEN 101 THEN 'the zebra budget' ELSE 'line ' || n || ' end' END AS txt) t
       WHERE c.id = '${id}';
      UPDATE chat_channels SET last_seq = 600, root_count = 600, last_change = 600, last_message_at = now() WHERE id = '${id}'`);
    await openChat(page, `/chat/${id}`);
    await page.getByRole('button', { name: 'Search messages' }).click();
    const box = page.getByRole('searchbox', { name: 'Search words' });
    const hits = page.getByTestId('chat-search').getByTestId('chat-hit');
    await box.fill('ميزان');
    await expect(hits).toHaveCount(1);
    await box.fill('ميزانيه النهائيه');
    await expect(hits.locator('mark')).toHaveText(['ميزانية', 'النهائية']);
    await box.fill('zeb');
    await expect(hits).toContainText('the zebra budget');
    await hits.click();
    await expect(message(page, 'the zebra budget').first()).toBeInViewport();
    await expect(message(page, 'line 600 end')).toHaveCount(0);

    // writing from there goes to the end, where the new message is
    await say(page, `after ${MARK}`);
    await expect(message(page, `after ${MARK}`)).toBeInViewport();
    await expect(message(page, 'line 600 end')).toHaveCount(1);

    // a link to one message, and to one that does not exist
    await openChat(page, `/chat/${id}?m=100`);
    await expect(message(page, 'ميزانية المشروع النهائية')).toBeInViewport();
    await openChat(page, `/chat/${id}?m=999999`);
    await expect(page.getByText('This message is no longer available.')).toBeVisible();
    await context.close();
  });

  test('typing, presence and a muted conversation', async ({ browser }) => {
    const { owner, member } = await both(browser);
    await composer(member.page).click();
    await member.page.keyboard.type('hm');
    await expect(owner.page.getByTestId('chat-typing').first()).toContainText('is writing', {
      timeout: 5_000,
    });
    await member.page.keyboard.press('Enter');
    await expect(owner.page.getByTestId('chat-typing').first()).toHaveText('');

    await owner.page.getByRole('button', { name: 'New', exact: true }).click();
    await owner.page.getByRole('menuitem', { name: 'New message' }).click();
    const dialog = owner.page.getByRole('dialog');
    await dialog.getByRole('combobox').fill('Member');
    await dialog.getByRole('option', { name: 'Member A' }).click();
    await dialog.getByRole('button', { name: 'Start conversation' }).click();
    await expect(owner.page.getByRole('heading', { level: 2, name: 'Member A' })).toBeVisible();
    await expect(channel(owner.page, 'Member A').first().getByTestId('chat-online')).toBeVisible();
    await say(owner.page, `psst ${MARK}`);

    const row = channel(member.page, 'Owner A').first();
    await expect(row).toContainText('1', { timeout: 15_000 });
    await row.click();
    await expect(message(member.page, `psst ${MARK}`)).toBeVisible();
    await more(member.page, 'Mute');
    await channel(member.page, 'Everyone').click();
    await say(owner.page, `again ${MARK}`);
    await expect(member.page.getByTestId('chat-badge')).toHaveCount(0);
    await row.click();
    await expect(message(member.page, `again ${MARK}`)).toBeVisible();
    await owner.context.close();
    await member.context.close();
  });

  test('coming back to many messages: a summary of what was missed', async ({ browser }) => {
    const { owner, member } = await both(browser);
    await member.page.goto('/projects');
    for (let i = 1; i <= 6; i++) await say(owner.page, `missed ${i} ${MARK}`);
    await openChat(member.page);
    await expect(message(member.page, `missed 6 ${MARK}`)).toBeVisible();
    await member.page
      .getByTestId('chat-new-line')
      .getByRole('button', { name: 'Summarize' })
      .click();
    const panel = member.page.getByTestId('chat-summary');
    await expect(panel.getByRole('heading', { name: 'What you missed' })).toBeVisible();
    await expect(panel).toContainText('Owner A\u2069: ', { timeout: 15_000 });
    await member.page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await owner.context.close();
    await member.context.close();
  });

  test('a message becomes a task, and the project tells its channel what happens', async ({
    browser,
  }) => {
    const title = `Chat work ${MARK}`;
    const project = psql(`
      INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility)
      SELECT m.organization_id, 'CW${MARK.slice(-4).toUpperCase()}', '${title}', m.id, '2026-12-14', '2027-03-31', 'draft', 'members'
        FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower('${OWNER}') LIMIT 1
      RETURNING id`).split('\n')[0]!;
    psql(`
      INSERT INTO project_members (organization_id, project_id, membership_id, role)
      SELECT p.organization_id, p.id, m.id, 'contributor' FROM projects p
        JOIN memberships m ON m.organization_id = p.organization_id JOIN users u ON u.id = m.user_id
       WHERE p.id = '${project}' AND lower(u.email) IN (lower('${OWNER}'), lower('${MEMBER}'))
      ON CONFLICT DO NOTHING`);
    const { owner, member } = await both(browser);
    for (const { page } of [owner, member]) await channel(page, title).click();
    const text = `Fix the header ${MARK}`;
    await say(member.page, text);
    await expect(message(owner.page, text)).toBeVisible({ timeout: 15_000 });

    await act(owner.page, text, 'Create a task');
    await expect(owner.page.getByTestId('chat-task-title')).toHaveValue(text);
    await expect(owner.page.getByTestId('chat-task-project')).toContainText(title);
    await expectNoSeriousA11yViolations(owner.page);
    await owner.page.getByRole('dialog').getByRole('button', { name: 'Create task' }).click();
    for (const { page } of [owner, member])
      await expect(message(page, text).getByTestId('chat-task-card')).toContainText(/to do/i, {
        timeout: 15_000,
      });
    // from the card to the task, and back to the message
    await message(member.page, text).getByTestId('chat-task-card').click();
    await expect(member.page.getByTestId('task-chat-sources')).toContainText(text);
    await member.page.getByTestId('task-chat-sources').getByRole('link').click();
    await expect(message(member.page, text)).toBeVisible();

    await owner.page.goto(`/projects/${project}`);
    const activate = owner.page.getByTestId('transition-active');
    const label = (await activate.innerText()).trim();
    await activate.click();
    await owner.page.getByRole('dialog').getByRole('button', { name: label, exact: true }).click();
    await expect(owner.page.getByTestId('project-status')).toHaveText('Active');
    await expect(
      member.page.getByTestId('chat-scroll').getByText('changed the project status to Active'),
    ).toBeVisible({ timeout: 30_000 });

    await openChat(owner.page);
    await channel(owner.page, title).click();
    await more(owner.page, 'Stop project updates');
    await expect(owner.page.getByText('no longer shows project updates')).toBeVisible();
    await owner.context.close();
    await member.context.close();
  });

  for (const locale of ['en', 'ar'] as const)
    test(`thread, panels and phone are accessible (${locale})`, async ({ browser }, info) => {
      const shot = async (page: Page, name: string) =>
        info.attach(`${name}-${locale}`, {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
      const org = psql(
        `SELECT id FROM chat_channels WHERE kind = 'org' AND organization_id = ${ORG}`,
      );
      const root = psql(
        `SELECT parent_id FROM chat_messages WHERE channel_id = '${org}' AND parent_id IS NOT NULL LIMIT 1`,
      );
      const desk = await signedIn(browser, OWNER, { locale });
      for (const side of [root, 'pins', 'files', 'search', 'summary']) {
        await openChat(desk.page, `/chat/${org}?side=${side}`);
        await expect(desk.page.locator('.ch-side header')).toBeVisible();
        await settleAnimations(desk.page);
        await expectNoSeriousA11yViolations(desk.page);
        await shot(desk.page, side === root ? 'thread' : side);
      }
      await desk.context.close();

      const phone = await signedIn(browser, OWNER, { locale, mobile: true });
      await openChat(phone.page, `/chat/${org}?side=${root}`);
      await expect(phone.page.getByTestId('chat-thread')).toBeVisible();
      await expect(phone.page.getByTestId('chat-conversation')).toBeHidden();
      await expect(phone.page.getByTestId('chat-reply')).toBeInViewport();
      const wide = await phone.page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(wide, 'sideways scrolling').toBeLessThanOrEqual(0);
      await settleAnimations(phone.page);
      await expectNoSeriousA11yViolations(phone.page);
      await shot(phone.page, 'phone-thread');
      await openChat(phone.page, `/chat/${org}`);
      await expect(phone.page.getByTestId('chat-conversation')).toBeVisible();
      await shot(phone.page, 'phone');
      await phone.context.close();
    });

  test('notifications of the browser: on for this device, still on later, off after signing out', async ({
    browser,
  }) => {
    const { context, page } = await signedIn(browser, MEMBER);
    await context.grantPermissions(['notifications']);
    // The push service of a browser vendor is not part of this test; the service worker and the rest are real.
    await context.addInitScript(() => {
      // Chromium without a window answers "denied" whatever was granted.
      Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
      Notification.requestPermission = () => Promise.resolve('granted');
      const KEY = 'e2e.push';
      const fake = (endpoint: string) => ({
        endpoint,
        toJSON: () => ({
          endpoint,
          keys: {
            p256dh:
              'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
            auth: 'BTBZMqHH6r4Tts7J_aSIgg',
          },
        }),
        unsubscribe: () => Promise.resolve(void localStorage.removeItem(KEY)),
      });
      const now = () => {
        const endpoint = localStorage.getItem(KEY);
        return endpoint ? fake(endpoint) : null;
      };
      Object.assign(PushManager.prototype, {
        getSubscription: () => Promise.resolve(now()),
        subscribe: () => {
          localStorage.setItem(KEY, `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`);
          return Promise.resolve(now());
        },
      });
    });
    const devices = () =>
      psql(
        `SELECT count(*) FROM push_subscriptions s JOIN users u ON u.id = s.user_id WHERE lower(u.email) = lower('${MEMBER}')`,
      );
    const toggle = page.getByRole('switch', { name: 'Notifications on this device' });
    await page.goto('/notifications');
    await expect(toggle).not.toBeChecked();
    await toggle.click({ force: true });
    await expect(page.getByText('Notifications are on for this device')).toBeVisible();
    await expect(toggle).toBeChecked();
    expect(devices()).toBe('1');
    expect(
      await page.evaluate(
        async () => (await navigator.serviceWorker.getRegistration('/'))?.active?.scriptURL,
      ),
    ).toMatch(/\/sw\.js$/);
    await page.reload();
    await expect(toggle).toBeChecked();
    await toggle.click({ force: true });
    await expect(toggle).not.toBeChecked();
    await expect.poll(devices).toBe('0');

    await toggle.click({ force: true });
    await expect(toggle).toBeChecked();
    await page.locator('#me-menu').click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await page
      .getByRole('dialog', { name: 'Sign out of Plane?' })
      .getByRole('button', { name: 'Sign out' })
      .click();
    await expect(page).toHaveURL(/\/login/);
    expect(await page.evaluate(() => localStorage.getItem('e2e.push'))).toBeNull();
    psql(
      `DELETE FROM push_subscriptions USING users u WHERE u.id = user_id AND lower(u.email) = lower('${MEMBER}')`,
    );
    await context.close();
  });
});
