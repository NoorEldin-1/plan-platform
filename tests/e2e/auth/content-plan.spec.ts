import { readFile } from 'node:fs/promises';
import {
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import { test } from '../fixtures';
import { membershipOf, psql, q } from '../journey-helpers';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';
import { choose, pickDate } from '../ui-controls';

/**
 * The monthly content plan against the REAL stack, as four people: an owner, a creator (writes), a reader (reads) and
 * an employee (nothing). Next to the ordinary way through it are the things people really do: double clicks, two
 * tabs, a lost connection, damaged files, long texts and emoji. Every test works in a month of its own.
 */
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const ISSUER = process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/plan';
const API = process.env.API_URL ?? 'http://localhost:4000';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const READER = 'studioReaderA@orga.test';
const CREATOR = 'studioCreatorA@orga.test';
const MARK = Date.now().toString(36);

// Whole journeys, several sign-ins each. Every test stands alone, so one that fails does not hide the others.
test.describe.configure({ timeout: 120_000 });

interface Post {
  id: string;
  version: number;
  heading: string;
  caption: string;
  status: string;
  plannedDate: string;
  channels: { channel: string; caption: string | null; state: string; url: string | null }[];
}
type Call = <T = Record<string, unknown>>(
  method: string,
  path: string,
  body?: unknown,
) => Promise<{ status: number; body: T }>;

async function apiAs(email: string): Promise<Call> {
  const res = await fetch(`${ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'plan-web',
      client_secret: process.env.OIDC_CLIENT_SECRET ?? 'plan-web-dev-secret',
      username: email,
      password: PASSWORD,
      scope: 'openid email profile',
    }),
  });
  const { access_token: token } = (await res.json()) as { access_token?: string };
  expect(token, `token for ${email}`).toBeTruthy();
  const org = psql(
    `SELECT m.organization_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(email)}) LIMIT 1`,
  );
  return async (method, path, body) => {
    const r = await fetch(`${API}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        'x-org-id': org,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : undefined };
  };
}
const mk = async (body: Record<string, unknown>): Promise<Post> => {
  const res = await (await apiAs(OWNER))<Post>('POST', '/content-plan/posts', body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
};
const inMonth = async (month: string): Promise<Post[]> =>
  (
    await (
      await apiAs(OWNER)
    )<{ items: Post[] }>('GET', `/content-plan/posts?month=${month}&pageSize=200`)
  ).body.items;

const granted: { email: string; roleId: string; grantId: string }[] = [];
async function grantRole(email: string, name: string, permissions: string[]): Promise<void> {
  const owner = await apiAs(OWNER);
  const role = await owner<{ id: string }>('POST', '/roles', { name, permissions });
  expect(role.status, JSON.stringify(role.body)).toBe(201);
  const grant = await owner<{ id: string }>('POST', `/memberships/${membershipOf(email)}/grants`, {
    roleId: role.body.id,
    scopeType: 'organization',
  });
  expect(grant.status, JSON.stringify(grant.body)).toBe(201);
  granted.push({ email, roleId: role.body.id, grantId: grant.body.id });
}
test.beforeAll(async () => {
  await grantRole(READER, `Plan reader ${MARK}`, ['social.read']);
  await grantRole(CREATOR, `Plan creator ${MARK}`, ['social.read', 'social.create_content']);
});
test.afterAll(async () => {
  const owner = await apiAs(OWNER);
  for (const g of granted.splice(0)) {
    await owner('DELETE', `/memberships/${membershipOf(g.email)}/grants/${g.grantId}`);
    await owner('DELETE', `/roles/${g.roleId}`);
  }
});

type Options = {
  locale?: 'en' | 'ar';
  theme?: 'light' | 'dark';
  viewport?: { width: number; height: number };
};
async function session(
  browser: Browser,
  email: string,
  { locale = 'en', theme = 'light', viewport }: Options = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(viewport ? { viewport } : {});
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
  await seedPrefs(context, BASE, { locale, theme });
  return { context, page };
}
const open = async (page: Page, path: string) => {
  await page.goto(path);
  await ready(page);
};
const row = (page: Page, text: string): Locator =>
  page.getByTestId('plan-row').filter({ hasText: text });
const panelOf = (page: Page): Locator =>
  page.getByRole('dialog').filter({ has: page.getByTestId('plan-panel') });
const field = (page: Page, name: RegExp): Locator => panelOf(page).getByRole('textbox', { name });
const status = async (page: Page, within: Locator, name: string) => {
  await within.getByTestId('plan-status').click();
  await page.getByRole('menuitemradio', { name, exact: true }).click();
};
/** The drawn box lies over the native checkbox, so the click goes where a person clicks: on the box. */
const tick = async (box: Locator, on: boolean) => {
  await expect(box).toBeChecked({ checked: !on });
  await box.locator('xpath=ancestor::label[1]').click();
  await expect(box).toBeChecked({ checked: on });
};
const noOverflow = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(1);
const snap = async (page: Page, name: string) =>
  test.info().attach(name, { body: await page.screenshot(), contentType: 'image/png' });
const csv = (name: string, text: string) => ({
  name,
  mimeType: 'text/csv',
  buffer: Buffer.from(text, 'utf8'),
});

test('a post from the first word to its numbers', async ({ browser }) => {
  const { context, page } = await session(browser, OWNER);
  await open(page, '/studio/plan?month=2029-01');
  await expect(page.getByText('No posts this month')).toBeVisible();
  await page.getByTestId('plan-new').click();
  const heading = `Winter offer 😀 خصم ${MARK}`;
  await field(page, /^Heading/).fill(heading);
  await pickDate(panelOf(page).getByLabel(/^Date/), '2029-01-15');
  for (const name of ['Instagram', 'X'])
    await panelOf(page)
      .getByRole('group', { name: 'Platforms' })
      .getByRole('button', { name, exact: true })
      .click();
  await field(page, /^Caption/).fill('For everyone\n<b>not bold</b>');
  const tabs = panelOf(page).getByRole('group', { name: 'Caption for' });
  await tabs.getByRole('button', { name: /^X/ }).click();
  await panelOf(page).getByRole('button', { name: 'Own text for X' }).click();
  await field(page, /^Caption/).fill('Short, for X');
  // the hurried double click makes one post
  await page.getByTestId('plan-save').dblclick();
  await expect(row(page, heading)).toHaveCount(1);
  await expect(row(page, heading)).toContainText('1 platform has its own text');
  const posts = await inMonth('2029-01');
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ heading, caption: 'For everyone\n<b>not bold</b>' });

  // published on one of two platforms
  await page.getByRole('button', { name: `Open the post: ${heading}` }).click();
  const x = page.getByTestId('result-x');
  await tick(x.getByRole('checkbox'), true);
  await x.getByRole('textbox', { name: 'Post link on X' }).fill('https://x.com/a/status/1');
  await x.getByRole('textbox', { name: 'Views on X' }).fill('١٬٢٠٠');
  await page.getByTestId('plan-save').click();
  await expect(row(page, heading)).toContainText('Out on 1 of 2');
  await expect(page.getByTestId('plan-totals')).toContainText('1,200 views');

  // the whole post published, then rated in the table
  await status(page, row(page, heading), 'Published');
  await expect(row(page, heading)).not.toContainText('Out on 1 of 2');
  await row(page, heading).getByRole('radio', { name: '4 of 5' }).click();
  await expect(row(page, heading).getByRole('radio', { name: '4 of 5' })).toBeChecked();
  await expect
    .poll(async () => (await inMonth('2029-01'))[0])
    .toMatchObject({ status: 'published', rating: 4 });

  // the address of an open post is a link for a colleague
  await page.getByRole('button', { name: `Open the post: ${heading}` }).click();
  await expect(page).toHaveURL(/post=[0-9a-f-]{36}/);
  const link = page.url();
  await open(page, link);
  await expect(field(page, /^Heading/)).toHaveValue(heading);
  await expectNoSeriousA11yViolations(page);
  await context.close();
});

test('unsaved words, two tabs, a lost connection and a mistaken delete', async ({ browser }) => {
  const post = await mk({ plannedDate: '2029-02-10', heading: `Second ${MARK}` });
  const { context, page } = await session(browser, OWNER);
  await open(page, `/studio/plan?month=2029-02&post=${post.id}`);

  await field(page, /^Heading/).fill('Half a thought');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Stay' }).click();
  await expect(field(page, /^Heading/)).toHaveValue('Half a thought');

  // no connection: nothing is lost, and the same click works once it is back
  await context.setOffline(true);
  await page.getByTestId('plan-save').click();
  await expect(panelOf(page).getByRole('alert')).toContainText('No connection');
  await expect(field(page, /^Heading/)).toHaveValue('Half a thought');
  await context.setOffline(false);
  await page.getByTestId('plan-save').click();
  await expect(row(page, 'Half a thought')).toBeVisible();

  // a second tab saves first
  const other = await context.newPage();
  await open(other, `/studio/plan?month=2029-02&post=${post.id}`);
  await page.getByRole('button', { name: 'Open the post: Half a thought' }).click();
  await field(other, /^Heading/).fill(`Theirs ${MARK}`);
  await other.getByTestId('plan-save').click();
  await expect(row(other, `Theirs ${MARK}`)).toBeVisible();
  await field(page, /^Heading/).fill('Mine');
  await field(page, /^Hashtags/).scrollIntoViewIfNeeded();
  await field(page, /^Hashtags/).fill('#mine');
  await page.getByTestId('plan-save').click();
  await expect(panelOf(page).getByRole('alert')).toContainText('Changed by someone else');
  await expect(panelOf(page).getByRole('alert')).toBeInViewport();
  await panelOf(page).getByRole('button', { name: 'Open the newest version' }).click();
  await expect(field(page, /^Heading/)).toHaveValue(`Theirs ${MARK}`);

  // deleted, brought back, deleted for good; its link then says so
  await panelOf(page).getByRole('button', { name: 'Delete post' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(row(page, `Theirs ${MARK}`)).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(row(page, `Theirs ${MARK}`)).toBeVisible();
  const [now] = await inMonth('2029-02');
  await (
    await apiAs(OWNER)
  )('POST', `/content-plan/posts/${post.id}/archive`, {
    expectedVersion: now!.version,
  });
  await open(page, `/studio/plan?month=2029-02&post=${post.id}`);
  await expect(page.getByText(/This post is not available/)).toBeVisible();
  await context.close();
});

test('changes in the table: text, status rules, very long text', async ({ browser }) => {
  await mk({ plannedDate: '2029-03-05', heading: '', status: 'idea', notes: '' });
  const { context, page } = await session(browser, CREATOR);
  await open(page, '/studio/plan?month=2029-03');
  const only = page.getByTestId('plan-row');
  await expect(only).toHaveCount(1);
  // only an idea may have no heading
  await status(page, only, 'Ready');
  await expect(page.getByText(/^Write a heading first/)).toBeVisible();
  await expect(only.getByTestId('plan-status')).toContainText('Idea');
  await only.getByRole('button', { name: /^Heading:/ }).click();
  await only.getByRole('textbox', { name: 'Heading' }).fill('  Named now  ');
  await page.keyboard.press('Enter');
  await expect(only.getByRole('button', { name: 'Heading: Named now' })).toBeVisible();
  await status(page, only, 'Ready');
  await expect(only.getByTestId('plan-status')).toContainText('Ready');
  // a cancelled change is no change, a very long one stays inside its cell
  await only.getByRole('button', { name: /^Notes:/ }).click();
  await only.getByRole('textbox', { name: 'Notes' }).fill('never mind');
  await page.keyboard.press('Escape');
  await expect(only.getByRole('button', { name: 'Notes: Add a note' })).toBeVisible();
  const long = `${'طويل '.repeat(300)}${'x'.repeat(900)}`;
  await only.getByRole('button', { name: /^Notes:/ }).click();
  await only.getByRole('textbox', { name: 'Notes' }).fill(long);
  await page.keyboard.press('Enter');
  await expect(only.getByRole('textbox', { name: 'Notes' })).toHaveCount(0);
  expect((await only.boundingBox())!.height).toBeLessThan(260);
  await noOverflow(page);
  await expect
    .poll(async () => (await inMonth('2029-03'))[0])
    .toMatchObject({ heading: 'Named now', status: 'ready', notes: long.trim() });
  await context.close();
});

test('finding posts: filters, search, columns, calendar, late posts', async ({ browser }) => {
  await mk({
    plannedDate: '2029-04-01',
    heading: `Reel ${MARK} 50%_off`,
    type: 'reel',
    channels: [{ channel: 'tiktok' }],
  });
  await mk({ plannedDate: '2029-04-30', plannedTime: '18:30', heading: `Picture ${MARK}` });
  await mk({ plannedDate: '2020-01-01', heading: `Forgotten ${MARK}`, status: 'scheduled' });
  const { context, page } = await session(browser, OWNER);
  await open(page, '/studio/plan?month=2029-04');
  await expect(page.getByTestId('plan-row')).toHaveCount(2);
  await expect(row(page, 'Picture')).toContainText(/6:30|18:30/);
  // Quick clicks add up, none is lost while a month loads.
  for (let i = 0; i < 4; i++) await page.getByTestId('plan-next').click();
  await expect(page).toHaveURL(/month=2029-08/);
  await expect(page.getByTestId('plan-month')).toHaveText('August 2029');
  for (let i = 0; i < 4; i++) await page.getByTestId('plan-prev').click();
  await expect(page).toHaveURL(/month=2029-04/);
  await expect(page.getByTestId('plan-row')).toHaveCount(2);
  await choose(page.getByTestId('plan-filter-type'), 'reel');
  await expect(page.getByTestId('plan-row')).toHaveCount(1);
  await expect(page).toHaveURL(/type=reel/);
  await page.reload();
  await ready(page);
  await expect(page.getByTestId('plan-row')).toHaveCount(1);
  await page.getByRole('searchbox').fill('no such words');
  await expect(page.getByText('No post matches')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByTestId('plan-row')).toHaveCount(2);
  await page.getByRole('searchbox').fill('50%_');
  await expect(page.getByTestId('plan-row')).toHaveCount(1);
  await page.getByRole('searchbox').fill('');
  await expect(page.getByTestId('plan-row')).toHaveCount(2);

  await page.getByTestId('plan-columns').click();
  await tick(page.getByRole('checkbox', { name: 'Hashtags' }), false);
  await page.keyboard.press('Escape');
  await page.reload();
  await ready(page);
  await expect(page.getByRole('columnheader', { name: 'Hashtags' })).toHaveCount(0);
  await expect(page.getByRole('columnheader', { name: 'Caption' })).toBeVisible();

  await page.getByRole('button', { name: 'Calendar', exact: true }).click();
  const calendar = page.getByTestId('plan-calendar');
  await expect(calendar.getByTestId('plan-event')).toHaveCount(2);
  await calendar.locator('[data-date="2029-04-12"]').hover();
  await calendar.locator('[data-date="2029-04-12"]').getByRole('button').click();
  await expect(panelOf(page)).toBeVisible();
  await expect(panelOf(page).getByLabel(/^Date/)).toContainText('12');
  await page.keyboard.press('Escape');
  await expect(panelOf(page)).toHaveCount(0);
  await page.getByTestId('plan-next').click();
  await expect(page.getByTestId('plan-month')).toHaveText('May 2029');

  await page.getByTestId('plan-late').getByRole('button', { name: 'Show them' }).click();
  await expect(row(page, `Forgotten ${MARK}`)).toBeVisible();
  await expect(row(page, `Forgotten ${MARK}`)).toContainText('Its time has passed');
  await context.close();
});

test('the idea bank: written, changed, turned into a post', async ({ browser }) => {
  const { context, page } = await session(browser, CREATOR);
  await open(page, '/studio/plan/ideas');
  const title = `Behind the scenes ${MARK}`;
  await page.getByRole('textbox', { name: 'New idea' }).fill(title);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  const card = page.getByTestId('plan-idea').filter({ hasText: title });
  await expect(card).toHaveCount(1);
  await card.getByRole('button', { name: `Edit: ${title}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'TikTok' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: 'Details' }).fill('A day with us');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(card).toContainText('A day with us');
  await expectNoSeriousA11yViolations(page);
  await card.getByRole('button', { name: 'Turn into a post' }).click();
  await pickDate(page.getByRole('dialog').getByLabel(/^Date/), '2029-05-20');
  await page.getByRole('dialog').getByRole('button', { name: 'Turn into a post' }).click();
  await expect(field(page, /^Heading/)).toHaveValue(title);
  await expect(page).toHaveURL(/month=2029-05&post=/);
  await open(page, '/studio/plan/ideas');
  await expect(card).toHaveCount(0);
  await context.close();
});

const SHEET = [
  'التاريخ,الوقت,المنصات,نوع البوست,الهيدينج,الكابشن,حالة النشر,عمود غريب',
  `2029-06-01,6:30 م,انستجرام + فيسبوك,ريل,أول ${MARK},"سطر أول\nسطر ثاني",جاهز,x`,
  `2029-06-02,,X,صورة,ثاني ${MARK},=1+1,Weird,x`,
  `مش تاريخ,,X,صورة,ثالث ${MARK},,,x`,
  `2029-06-01,,X,صورة,أول ${MARK},مكرر,,x`,
  '2029-06-04,,X,صورة,,بلا عنوان,جاهز,x',
].join('\r\n');

test('importing a sheet: mistakes, duplicates, confirmation, undo', async ({ browser }) => {
  const { context, page } = await session(browser, CREATOR);
  await open(page, '/studio/plan/import');
  const file = page.getByTestId('import-file');
  const problem = page.getByTestId('import-error');
  // what is not a sheet is refused in words
  await file.setInputFiles({ name: 'plan.xlsx', mimeType: '', buffer: Buffer.from('not a zip') });
  await expect(problem).toBeVisible();
  await file.setInputFiles({
    name: 'photo.xlsx',
    mimeType: '',
    buffer: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
  });
  await expect(problem).toBeVisible();
  await file.setInputFiles(csv('empty.csv', ''));
  await expect(problem).toContainText('There is no table in this file');
  await file.setInputFiles(csv('خطة يونيو.csv', SHEET));
  await expect(page.getByText('5 rows found')).toBeVisible();
  await expect(problem).toHaveCount(0);
  await page.getByTestId('import-next').click();
  await expect(page.getByTestId('map-0')).toHaveAttribute('data-value', 'date');
  await expect(page.getByTestId('map-4')).toHaveAttribute('data-value', 'heading');
  await expect(page.getByTestId('map-7')).toHaveAttribute('data-value', '');
  await page.getByTestId('import-next').click();
  await choose(page.getByRole('combobox', { name: 'Meaning of “Weird”' }), 'ready');
  await page.getByTestId('import-next').click();

  const review = page.getByTestId('review-row');
  await expect(review).toHaveCount(5);
  await expect(page.locator('[data-testid="review-row"][data-kind="error"]')).toHaveCount(2);
  await expect(page.locator('[data-testid="review-row"][data-kind="duplicate"]')).toHaveCount(1);
  expect(await inMonth('2029-06')).toHaveLength(0);
  await expectNoSeriousA11yViolations(page);
  // corrected in place; the other mistake stays out
  const third = page.getByRole('textbox', { name: 'Date of row 4' });
  await third.fill('2029-06-03');
  await third.press('Enter');
  await expect(page.locator('[data-testid="review-row"][data-kind="error"]')).toHaveCount(1);
  await expect(page.getByTestId('import-next')).toBeEnabled();
  // back and forth loses nothing
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByTestId('import-next').click();
  await expect(third).toHaveValue('2029-06-03');
  await expect(page.getByTestId('import-next')).toBeEnabled();
  await page.getByTestId('import-next').click();
  await expect(page.getByTestId('import-confirm')).toContainText('1 row still has an error');
  await page.getByTestId('import-commit').dblclick();
  await expect(page.getByTestId('import-done')).toBeVisible();
  const posts = await inMonth('2029-06');
  expect(posts.map((p) => p.heading).sort()).toEqual(
    [`أول ${MARK}`, `ثالث ${MARK}`, `ثاني ${MARK}`].sort(),
  );
  const first = posts.find((p) => p.heading === `أول ${MARK}`)!;
  expect(first).toMatchObject({ plannedTime: '18:30', type: 'reel', status: 'ready' });
  expect(first.caption).toContain('سطر ثاني');
  expect(first.channels.map((c) => c.channel).sort()).toEqual(['facebook', 'instagram']);
  expect(posts.find((p) => p.heading === `ثاني ${MARK}`)).toMatchObject({
    caption: '=1+1',
    status: 'ready',
  });
  // changed after the import: undo leaves that one alone
  await (
    await apiAs(OWNER)
  )('PATCH', `/content-plan/posts/${first.id}`, {
    expectedVersion: first.version,
    notes: 'Kept',
  });
  await page.getByRole('button', { name: 'Undo this import' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Undo this import' }).click();
  await expect(page.getByText('The import was undone')).toBeVisible();
  await expect(page.getByTestId('import-done')).toContainText(
    '1 post was changed after the import',
  );
  expect((await inMonth('2029-06')).map((p) => p.id)).toEqual([first.id]);
  await context.close();
});

test('export, edit, import again: the same posts are updated', async ({ browser }) => {
  for (let i = 1; i <= 3; i++)
    await mk({
      plannedDate: `2029-07-0${i}`,
      heading: `Round ${i} ${MARK}`,
      channels: [{ channel: 'x' }],
    });
  const { context, page } = await session(browser, OWNER);
  await open(page, '/studio/plan?month=2029-07');
  for (const kind of ['xlsx', 'csv']) {
    await page.getByTestId('plan-export').click();
    await choose(page.getByTestId('export-kind'), kind);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-go').click(),
    ]);
    expect(download.suggestedFilename()).toBe(`content-plan-2029-07.${kind}`);
    let buffer = await readFile((await download.path())!);
    if (kind === 'csv')
      buffer = Buffer.from(
        buffer.toString('utf8').replace(`Round 2 ${MARK}`, `Changed 2 ${MARK}`),
        'utf8',
      );
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await open(page, '/studio/plan/import');
    await page
      .getByTestId('import-file')
      .setInputFiles({ name: `again.${kind}`, mimeType: '', buffer });
    // file, columns, words: everything is understood
    for (let i = 0; i < 3; i++) await page.getByTestId('import-next').click();
    // every row is known by its Plane ID
    await expect(page.locator('[data-testid="review-row"][data-kind="duplicate"]')).toHaveCount(3);
    await expect(page.getByTestId('import-next')).toBeEnabled();
    await page.getByTestId('import-next').click();
    await page.getByTestId('import-commit').click();
    await expect(page.getByTestId('import-done')).toBeVisible();
    await page.getByRole('link', { name: 'Open the plan' }).click();
    await expect(page.getByTestId('plan-row')).toHaveCount(3);
  }
  expect((await inMonth('2029-07')).map((p) => p.heading)).toEqual([
    `Round 1 ${MARK}`,
    `Changed 2 ${MARK}`,
    `Round 3 ${MARK}`,
  ]);
  await context.close();
});

test('what each person may do', async ({ browser }) => {
  const post = await mk({ plannedDate: '2029-08-08', heading: `Shared ${MARK}` });
  const reader = await session(browser, READER);
  await open(reader.page, `/studio/plan?month=2029-08&post=${post.id}`);
  await expect(field(reader.page, /^Heading/)).toHaveValue(`Shared ${MARK}`);
  await expect(reader.page.getByTestId('plan-save')).toHaveCount(0);
  await panelOf(reader.page).getByRole('button', { name: 'Close' }).first().click();
  await expect(reader.page.getByTestId('plan-new')).toHaveCount(0);
  await expect(reader.page.getByTestId('plan-import')).toHaveCount(0);
  await expect(reader.page.getByTestId('plan-export')).toBeVisible();
  await open(reader.page, '/studio/plan/import');
  await expect(reader.page.getByRole('heading', { name: "You don't have access" })).toBeVisible();
  const asReader = await apiAs(READER);
  expect(
    (
      await asReader('PATCH', `/content-plan/posts/${post.id}`, {
        expectedVersion: 1,
        heading: 'x',
      })
    ).status,
  ).toBe(403);
  await reader.context.close();

  const member = await session(browser, MEMBER);
  // the Studio still holds the files of the projects, without a way to the plan
  await open(member.page, '/studio');
  await expect(member.page.getByTestId('plan-tabs')).toHaveCount(0);
  for (const path of ['/studio/plan', '/studio/plan/ideas', '/studio/plan/import']) {
    await open(member.page, path);
    await expect(member.page.getByRole('heading', { name: "You don't have access" })).toBeVisible();
  }
  expect((await (await apiAs(MEMBER))('GET', '/content-plan/posts')).status).toBe(403);
  await member.context.close();
});

// ---- One OS: scripts/one-os-mock.mjs plays its part ---------------------------------------------------------------
const MOCK = `http://localhost:${process.env.MOCK_ONE_OS_PORT ?? 4920}/__test/e2e`;
const oneOsDoes = async (path: string, body: unknown) => {
  const res = await fetch(`${MOCK}/${path}`, { method: 'POST', body: JSON.stringify(body) });
  expect(res.status).toBe(200);
};

test('One OS: connected by an admin, posts go there and news come back', async ({ browser }) => {
  const month = '2030-03';
  const channels = [{ channel: 'instagram' }, { channel: 'x', caption: 'Short' }];
  const base = { plannedDate: `${month}-10`, plannedTime: '18:00', status: 'ready', channels };
  const first = await mk({ ...base, heading: `First ${MARK}` });
  const second = await mk({ ...base, heading: `Later ${MARK}` });
  await mk({ ...base, heading: `Bare ${MARK}`, channels: [] });
  const { context, page } = await session(browser, OWNER);

  // nothing of it in the plan before it is connected
  await (
    await apiAs(OWNER)
  )('DELETE', '/content-plan/one-os');
  await open(page, `/studio/plan?month=${month}`);
  await expect(row(page, `First ${MARK}`)).toBeVisible();
  await expect(page.getByTestId('plan-send')).toHaveCount(0);

  // a wrong key is refused, a good one connects and is not shown again
  await open(page, '/admin/integrations');
  const card = page.getByTestId('one-os-card');
  await card.getByLabel(/^One OS key/).fill('sk_test_e2e_revoked');
  await card.getByRole('button', { name: 'Connect' }).click();
  await expect(card).toContainText('One OS does not accept this key.');
  await card.getByLabel(/^One OS key/).fill('sk_test_e2e_secret7788');
  await card.getByRole('button', { name: 'Connect' }).click();
  await expect(card).toContainText('Workspace e2e');
  await expect(card).toContainText('…7788');
  expect(await page.content()).not.toContain('sk_test_e2e_secret7788');
  await expectNoSeriousA11yViolations(page);
  await snap(page, 'one-os-connected');

  // one goes, one waits, one cannot go
  await open(page, `/studio/plan?month=${month}`);
  await page.getByTestId('plan-send').click();
  const rows = page.getByTestId('one-os-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: `Bare ${MARK}` })).toContainText('Choose a platform');
  await tick(rows.filter({ hasText: `Later ${MARK}` }).getByRole('checkbox'), false);
  await expectNoSeriousA11yViolations(page);
  await snap(page, 'one-os-send');
  await page.getByTestId('one-os-go').dblclick();
  await expect(page.getByTestId('one-os-dialog')).toHaveCount(0);
  await expect(row(page, `First ${MARK}`)).toContainText('Scheduled');
  await expect(row(page, `Later ${MARK}`)).toContainText('Ready');

  // changed here after it was sent
  await open(page, `/studio/plan?month=${month}&post=${first.id}`);
  const note = page.getByTestId('one-os-note');
  await expect(note).toContainText('This post is in One OS.');
  await field(page, /^Caption/).fill('Better words');
  await page.getByTestId('plan-save').click();
  await expect(page.getByTestId('plan-panel')).toHaveCount(0);
  await page.getByRole('button', { name: `Open the post: First ${MARK}` }).click();
  await expect(note).toContainText('Changed here after it was sent.');
  await snap(page, 'one-os-changed');
  await note.getByRole('button', { name: 'Send the changes' }).click();
  await expect(note).toContainText('This post is in One OS.');

  // One OS refuses, then is down: the other post stays ready and says why
  await open(page, `/studio/plan?month=${month}&post=${second.id}`);
  await oneOsDoes('mode', { mode: 'reject' });
  await note.getByTestId('one-os-send-one').click();
  await expect(note).toContainText('The text is too long for X');
  await oneOsDoes('mode', { mode: 'down' });
  await note.getByTestId('one-os-send-one').click();
  await expect(note).toContainText('One OS did not answer.');
  await oneOsDoes('mode', { mode: 'ok' });
  await note.getByTestId('one-os-send-one').click();
  await expect(note).toContainText('This post is in One OS.');
  await note.getByRole('button', { name: 'Take back' }).click();
  // the question lies over the panel, and both have the button
  const takeBack = page.getByRole('button', { name: 'Take back' });
  await expect(takeBack).toHaveCount(2);
  await takeBack.last().click();
  await expect(note).toContainText('Ready to go to One OS');

  // published there: link and numbers arrive by themselves
  await oneOsDoes(`posts/${first.id}`, {
    status: 'published',
    channels: [
      { channel: 'instagram', status: 'published', url: 'https://instagram.com/p/1', views: 90 },
      { channel: 'x', status: 'published', url: 'https://x.com/a/status/2', views: 10 },
    ],
  });
  await expect
    .poll(async () => (await inMonth(month)).find((p) => p.id === first.id), { timeout: 60_000 })
    .toMatchObject({ status: 'published', channels: [{ url: 'https://instagram.com/p/1' }, {}] });
  await open(page, `/studio/plan?month=${month}`);
  await expect(row(page, `First ${MARK}`)).toContainText('Published');

  // someone without the admin right cannot see the key card; a reader cannot send
  const reader = await session(browser, READER);
  await open(reader.page, `/studio/plan?month=${month}`);
  await expect(row(reader.page, `First ${MARK}`)).toBeVisible();
  await expect(reader.page.getByTestId('plan-send')).toHaveCount(0);
  await reader.context.close();

  await open(page, '/admin/integrations');
  await card.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('button', { name: 'Disconnect' })).toHaveCount(2);
  await page.getByRole('button', { name: 'Disconnect' }).last().click();
  await expect(card).toContainText('Not connected');
  await context.close();
});

for (const { name, ...options } of [
  { name: 'desktop-ar', locale: 'ar', viewport: { width: 1600, height: 1000 } },
  { name: 'laptop-dark', theme: 'dark', viewport: { width: 1366, height: 720 } },
  { name: 'low-ar-dark', locale: 'ar', theme: 'dark', viewport: { width: 1280, height: 600 } },
  { name: 'phone-ar', locale: 'ar', viewport: { width: 390, height: 844 } },
] as ({ name: string } & Options)[]) {
  test(`every screen fits and reads well: ${name}`, async ({ browser }) => {
    const text =
      options.locale === 'ar' ? 'عرض الشتاء على كل الدورات' : 'The winter offer for every course';
    const posts: Post[] = [];
    for (const [i, status] of [
      'idea',
      'ready',
      'sent',
      'scheduled',
      'published',
      'failed',
    ].entries())
      posts.push(
        await mk({
          plannedDate: `2029-09-${String(10 + (i % 3)).padStart(2, '0')}`,
          plannedTime: i % 2 ? '18:00' : null,
          heading: `${text} ${i + 1}`,
          caption: `${text}. `.repeat(6),
          hashtags: '#offer #winter',
          designUrl: 'https://example.com/design',
          status,
          channels: [
            { channel: 'instagram', state: i > 2 ? 'published' : 'pending' },
            { channel: 'x', caption: text },
            { channel: 'linkedin' },
          ],
        }),
      );
    const { context, page } = await session(browser, OWNER, options);
    const look = async (label: string) => {
      await noOverflow(page);
      await expectNoSeriousA11yViolations(page);
      await snap(page, `${name}-${label}`);
    };
    await open(page, '/studio/plan?month=2029-09');
    await expect(
      page.getByTestId(name.startsWith('phone') ? 'plan-cards' : 'plan-table'),
    ).toBeVisible();
    await look('table');
    await open(page, '/studio/plan?month=2029-09&view=calendar');
    await look('calendar');
    await open(page, `/studio/plan?month=2029-09&post=${posts[4]!.id}`);
    await expect(page.getByTestId('plan-panel')).toBeVisible();
    await look('panel');
    await expect(page.getByTestId('plan-save')).toBeInViewport();
    await page.getByTestId('result-x').scrollIntoViewIfNeeded();
    await snap(page, `${name}-panel-results`);
    await open(page, '/studio/plan/ideas');
    await look('ideas');
    await open(page, '/studio/plan/import');
    await look('import-file');
    await page.getByTestId('import-file').setInputFiles(csv('plan.csv', SHEET));
    await page.getByTestId('import-next').click();
    await look('import-columns');
    await page.getByTestId('import-next').click();
    await look('import-values');
    await page.getByTestId('import-next').click();
    await expect(page.getByTestId('review-row').first()).toBeVisible();
    await look('import-review');
    const owner = await apiAs(OWNER);
    for (const p of posts)
      await owner('POST', `/content-plan/posts/${p.id}/archive`, { expectedVersion: p.version });
    await context.close();
  });
}
