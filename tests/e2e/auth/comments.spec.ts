import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { ready } from '../shell/helpers';

/**
 * Comments, mentions and activity against the REAL stack (Keycloak sign-in, API, worker, Postgres, Valkey):
 * a Tiptap editor in the browser, the sanitizing API, mention notifications through the outbox and worker, and
 * live updates over Socket.IO. Projects are created directly in the database (superuser), everything else goes
 * through the UI and the real API.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const PASSWORD = 'Passw0rd!';
const MARK = `e2e${Date.now().toString(36)}`;

test.describe.configure({ mode: 'serial' });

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

let seq = 0;
/** A project owned by ownerA in organization A. With `org` everybody is on its team, with `members` only the owner. */
function createProject(visibility: 'org' | 'members', title: string): string {
  seq += 1;
  const code = `E${MARK.slice(-3).toUpperCase()}${seq}`.slice(0, 6);
  const out = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility)
    SELECT m.organization_id, '${code}', '${title.replace(/'/g, "''")}', m.id, '2026-12-14', '2027-03-31', 'active', '${visibility}'
    FROM memberships m JOIN users u ON u.id = m.user_id
    WHERE lower(u.email) = 'ownera@orga.test'
    RETURNING id`);
  const id = out.split('\n')[0]!;
  if (visibility === 'members') return id;
  // Nobody sees a project they are not in: put the whole organization on its team.
  psql(`
    INSERT INTO project_members (organization_id, project_id, membership_id, role)
    SELECT p.organization_id, p.id, m.id, 'contributor'
      FROM projects p JOIN memberships m ON m.organization_id = p.organization_id
     WHERE p.id = '${id}'
    ON CONFLICT DO NOTHING`);
  return id;
}

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await ready(page);
  await page.getByRole('button', { name: /Continue with SSO/ }).click();
  await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill(email);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function signedIn(
  browser: Browser,
  email: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, email);
  return { context, page };
}

async function open(page: Page, projectId: string): Promise<void> {
  await page.goto(`/projects/${projectId}/overview`);
  await ready(page);
  await expect(page.getByTestId('comment-thread')).toBeVisible();
}

const editor = (page: Page) => page.getByTestId('comment-editor').first();

async function post(page: Page, text: string): Promise<void> {
  await editor(page).click();
  await page.keyboard.type(text);
  await page.getByTestId('comment-submit').first().click();
}

const comment = (page: Page, text: string) =>
  page.getByTestId('comment').filter({ hasText: text }).first();

test.describe('Comments with a real Keycloak session', () => {
  test('write a formatted comment with a mention: it renders, the mentioned colleague is notified live', async ({
    browser,
  }) => {
    const projectId = createProject('org', `Discuss ${MARK}`);
    const owner = await signedIn(browser, 'ownerA@orga.test');
    const member = await signedIn(browser, 'memberA@orga.test');
    await member.page.goto('/notifications');
    await ready(member.page);
    await expect(member.page.getByTestId('live-status')).toHaveText('Live', { timeout: 30_000 });
    await open(owner.page, projectId);

    await editor(owner.page).click();
    await owner.page.getByTestId('rt-bold').click();
    await owner.page.keyboard.type(`Kickoff ${MARK} `);
    await owner.page.getByTestId('rt-bold').click();
    await owner.page.keyboard.type('please review, ');
    await owner.page.keyboard.type('@Member');
    const list = owner.page.getByTestId('mention-list');
    await expect(list).toBeVisible();
    await expect(list.getByRole('option', { name: 'Member A' })).toBeVisible();
    // the author and people without access are not offered
    await expect(list.getByRole('option', { name: 'Owner B' })).toHaveCount(0);
    await owner.page.keyboard.press('Enter');
    await owner.page.keyboard.type(' thanks');
    await owner.page.getByTestId('comment-submit').first().click();

    const posted = comment(owner.page, `Kickoff ${MARK}`);
    await expect(posted).toBeVisible();
    await expect(posted.locator('strong')).toContainText(`Kickoff ${MARK}`);
    await expect(posted.locator('.x-mention')).toHaveText('@Member A');
    await expect(editor(owner.page)).toHaveText('');

    // The mention reaches the colleague in real time (outbox -> worker -> Valkey -> Socket.IO).
    await expect(
      member.page
        .getByTestId('notification-item')
        .filter({ hasText: 'Owner A mentioned you' })
        .first(),
    ).toBeVisible({ timeout: 30_000 });
    await member.context.close();
    await owner.context.close();
  });

  test('another viewer sees new comments live, without reloading, and edits and deletes too', async ({
    browser,
  }) => {
    const projectId = createProject('org', `Live ${MARK}`);
    const a = await signedIn(browser, 'ownerA@orga.test');
    const b = await signedIn(browser, 'memberA@orga.test');
    await open(a.page, projectId);
    await open(b.page, projectId);
    // give both sockets time to join the room
    await b.page.waitForTimeout(2000);

    await post(a.page, `Live one ${MARK}`);
    await expect(comment(b.page, `Live one ${MARK}`)).toBeVisible({ timeout: 20_000 });
    // the activity feed follows too
    await expect(b.page.getByTestId('activity-item').first()).toContainText('posted a comment', {
      timeout: 20_000,
    });

    // edit: shows "edited" for everyone, history is kept for the author
    await comment(a.page, `Live one ${MARK}`).getByRole('button', { name: 'Edit' }).click();
    const edit = a.page.getByLabel('Edit comment');
    await edit.click();
    await a.page.keyboard.press('End');
    await a.page.keyboard.type(' (edited)');
    await a.page.getByRole('button', { name: 'Save' }).click();
    await expect(comment(b.page, `Live one ${MARK} (edited)`)).toContainText('edited', {
      timeout: 20_000,
    });
    const mine = comment(a.page, `Live one ${MARK} (edited)`);
    await mine.getByRole('button', { name: /History/ }).click();
    await expect(a.page.getByRole('list', { name: 'Earlier versions' })).toContainText(
      `Live one ${MARK}`,
    );
    // only the author sees Edit
    await expect(
      comment(b.page, `Live one ${MARK}`).getByRole('button', { name: 'Edit' }),
    ).toHaveCount(0);

    // delete needs confirmation; the text disappears for both
    await mine.getByRole('button', { name: 'Delete', exact: true }).click();
    await a.page.getByRole('dialog').getByRole('button', { name: 'Delete comment' }).click();
    await expect(b.page.getByText(`Live one ${MARK} (edited)`)).toHaveCount(0, { timeout: 20_000 });
    await expect(b.page.getByText('This comment was deleted.').first()).toBeVisible();
    await a.context.close();
    await b.context.close();
  });

  test('replies nest under their comment; Ctrl+Enter posts; the toolbar is reachable by keyboard', async ({
    browser,
  }) => {
    const projectId = createProject('org', `Replies ${MARK}`);
    const { context, page } = await signedIn(browser, 'ownerA@orga.test');
    await open(page, projectId);
    await editor(page).click();
    await page.keyboard.type(`Top ${MARK}`);
    await page.keyboard.press('Control+Enter');
    await expect(comment(page, `Top ${MARK}`)).toBeVisible();

    await comment(page, `Top ${MARK}`).getByRole('button', { name: 'Reply' }).click();
    const reply = page.getByLabel('Write a reply');
    await reply.click();
    await page.keyboard.type(`Answer ${MARK}`);
    await page.keyboard.press('Control+Enter');
    const nested = page.locator('.cm-reply').filter({ hasText: `Answer ${MARK}` });
    await expect(nested).toBeVisible();
    await expect(nested.getByRole('button', { name: 'Reply' })).toHaveCount(0); // one level only

    // keyboard: the toolbar buttons are focusable and toggle with Space/Enter
    await editor(page).click();
    await page.getByTestId('rt-bold').focus();
    await expect(page.getByTestId('rt-bold')).toBeFocused();
    await page.keyboard.press('Space');
    await expect(page.getByTestId('rt-bold')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('toolbar', { name: 'Text formatting' })).toBeVisible();
    await context.close();
  });

  test('hostile content is shown as text: no script runs, javascript: links are refused', async ({
    browser,
  }) => {
    const projectId = createProject('org', `XSS ${MARK}`);
    const { context, page } = await signedIn(browser, 'ownerA@orga.test');
    let dialogs = 0;
    page.on('dialog', (d) => {
      dialogs += 1;
      void d.dismiss();
    });
    await open(page, projectId);
    const payload = `<img src=x onerror="window.__xss=1"><script>window.__xss=2</script> ${MARK}`;
    await post(page, payload);
    const posted = comment(page, MARK);
    await expect(posted).toContainText('<img src=x');
    await expect(posted.locator('img, script')).toHaveCount(0);

    // a javascript: link is refused by the editor's link form
    await editor(page).click();
    await page.getByTestId('rt-link').click();
    await page.getByLabel('Link address').fill('javascript:window.__xss=3');
    await page.getByRole('button', { name: 'Add link' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'http, https or mailto' }),
    ).toBeVisible();

    await page.reload();
    await ready(page);
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
    expect(dialogs).toBe(0);
    await context.close();
  });

  test('mentioning someone who cannot read the project notifies nobody', async ({ browser }) => {
    const projectId = createProject('members', `Private ${MARK}`);
    const { context, page } = await signedIn(browser, 'ownerA@orga.test');
    await open(page, projectId);
    await editor(page).click();
    await page.keyboard.type('@Member');
    // the picker only offers people who can read this project
    await expect(page.getByTestId('mention-list')).toBeVisible();
    await expect(page.getByTestId('mention-list').getByRole('option')).toHaveCount(0);
    await expect(page.getByTestId('mention-list')).toContainText('No matching people');
    await context.close();
  });

  test('another organization cannot open the project or its comments', async ({ browser }) => {
    const projectId = createProject('org', `Secret ${MARK}`);
    const a = await signedIn(browser, 'ownerA@orga.test');
    await open(a.page, projectId);
    await post(a.page, `Only for A ${MARK}`);
    await expect(comment(a.page, `Only for A ${MARK}`)).toBeVisible();

    const b = await signedIn(browser, 'ownerB@orgb.test');
    await b.page.goto(`/projects/${projectId}/overview`);
    await ready(b.page);
    await expect(b.page.getByTestId('comment-thread')).toHaveCount(0);
    await expect(b.page.getByText(`Only for A ${MARK}`)).toHaveCount(0);
    await a.context.close();
    await b.context.close();
  });

  test('the Arabic interface is right-to-left with translated labels', async ({ browser }) => {
    const projectId = createProject('org', `Arabic ${MARK}`);
    const { context, page } = await signedIn(browser, 'ownerA@orga.test');
    const url = new URL(page.url());
    await context.addCookies([
      { name: 'plan-locale', value: 'ar', domain: url.hostname, path: '/' },
    ]);
    await page.goto(`/projects/${projectId}/overview`);
    await ready(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { name: 'التعليقات' })).toBeVisible();
    await expect(page.getByRole('toolbar', { name: 'تنسيق النص' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'نشر التعليق' })).toBeDisabled();
    await context.close();
  });
});
