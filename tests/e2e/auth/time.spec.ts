import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { settleAnimations } from '../axe-settle';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';
import { choose, pickDate, pickDateTime } from '../ui-controls';

/**
 * Time tracking (task 3.8) against the REAL stack: Keycloak sign-in, web, API, Postgres. A project and an assigned task
 * are inserted with SQL; the timer, manual entries, overlap rejection, corrections with history and the over-a-day
 * flag are driven through /me/time. English, Arabic (RTL) and mobile, with axe.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const CODE = `T${MARK}`;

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
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const membershipOf = (email: string): string =>
  psql(
    `SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(email)}) LIMIT 1`,
  );

let projectId = '';
let taskId = '';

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

async function session(
  browser: Browser,
  options: { locale?: 'en' | 'ar'; mobile?: boolean } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(
    options.mobile ? { viewport: { width: 375, height: 800 }, hasTouch: true } : {},
  );
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await signIn(page, MEMBER);
  await seedPrefs(context, BASE, { locale: options.locale ?? 'en', theme: 'light' });
  return { context, page };
}

const noOverflow = async (page: Page): Promise<void> => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
};

const openTime = async (page: Page): Promise<void> => {
  await page.goto('/me/time');
  await ready(page);
  await expect(page.getByTestId('time-panel')).toBeVisible();
};

const entry = (page: Page, text: string) =>
  page.getByTestId('time-entries').locator(':scope > li').filter({ hasText: text }).first();

const actualMinutes = (): number =>
  Number(psql(`SELECT actual_minutes FROM tasks WHERE id = ${q(taskId)}`));

test.beforeAll(() => {
  const owner = membershipOf(OWNER);
  projectId = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id)
    SELECT organization_id, ${q(CODE)}, 'Time E2E ${MARK}', id, '2026-12-01', '2027-06-30', 'active', 'org', id
      FROM memberships WHERE id = ${q(owner)}
    RETURNING id`).split('\n')[0]!;
  // Nobody sees a project they are not in: the person who tracks time is on the team.
  psql(`
    INSERT INTO project_members (organization_id, project_id, membership_id, role)
    SELECT organization_id, ${q(projectId)}::uuid, id, 'contributor'::project_member_role
      FROM memberships WHERE id = ${q(membershipOf(MEMBER))}`);
  taskId = psql(`
    WITH c AS (
      INSERT INTO project_task_counters (organization_id, project_id, last_number)
      SELECT organization_id, id, 1 FROM projects WHERE id = ${q(projectId)}
      ON CONFLICT (organization_id, project_id) DO UPDATE SET last_number = project_task_counters.last_number + 1
      RETURNING organization_id, project_id, last_number
    )
    INSERT INTO tasks (organization_id, project_id, number, code, title, status, priority, created_by_membership_id)
    SELECT c.organization_id, c.project_id, c.last_number, ${q(CODE)} || '-' || c.last_number, 'Track me ${MARK}',
           'todo', 'normal', ${q(owner)} FROM c
    RETURNING id`).split('\n')[0]!;
  psql(`
    INSERT INTO task_assignees (organization_id, project_id, task_id, membership_id)
    SELECT organization_id, project_id, id, ${q(membershipOf(MEMBER))} FROM tasks WHERE id = ${q(taskId)}`);
});

test.describe('Time tracking with a real Keycloak session', () => {
  test('start and stop a timer, add manual time, and the task total follows', async ({
    browser,
  }) => {
    const { context, page } = await session(browser);
    await openTime(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My time');
    await choose(page.getByTestId('timer-task'), taskId);
    await page.getByLabel('Note').first().fill(`timer ${MARK}`);
    await page.getByTestId('timer-start').click();
    await expect(page.getByTestId('timer-running')).toBeVisible();
    // survives a reload (the timer lives in the database)
    await page.reload();
    await ready(page);
    await expect(page.getByTestId('timer-running')).toBeVisible();
    await page.getByTestId('timer-stop').click();
    await expect(page.getByTestId('timer-start')).toBeVisible();
    await expect(entry(page, `timer ${MARK}`)).toBeVisible();
    expect(actualMinutes()).toBe(1);

    await choose(page.getByTestId('manual-task'), taskId);
    await pickDate(page.getByLabel('Date', { exact: true }), '2026-12-01');
    await page.getByLabel('Minutes', { exact: true }).first().fill('30');
    await page.getByTestId('manual-add').click();
    await expect(entry(page, '0h 30m')).toBeVisible();
    await expect.poll(actualMinutes).toBe(31);
    await context.close();
  });

  test('an overlapping interval is rejected with a clear message', async ({ browser }) => {
    const { context, page } = await session(browser);
    await openTime(page);
    await choose(page.getByTestId('manual-task'), taskId);
    const add = async (from: string, to: string) => {
      await pickDateTime(page.getByLabel('Start', { exact: true }), from);
      await pickDateTime(page.getByLabel('End', { exact: true }), to);
      await page.getByTestId('manual-add').click();
    };
    await add('2026-11-01T10:00', '2026-11-01T11:00');
    await expect(entry(page, '1h 0m')).toBeVisible();
    await add('2026-11-01T10:30', '2026-11-01T11:30');
    await expect(page.getByText('This overlaps another of your time entries.')).toBeVisible();
    await expect(page.getByTestId('time-entries').locator(':scope > li')).toHaveCount(3);
    await context.close();
  });

  test('a correction keeps the original and shows the history', async ({ browser }) => {
    const { context, page } = await session(browser);
    await openTime(page);
    const row = entry(page, '1h 0m');
    await row.getByTestId('entry-edit').click();
    const form = row.getByTestId('correct-form');
    await form.getByLabel(/^Minutes/).fill('45');
    await form.getByLabel('Reason for the correction').fill('lunch break');
    await form.getByTestId('correct-save').click();
    await expect(entry(page, '0h 45m').getByTestId('entry-corrected')).toContainText(
      'Corrected (was 1h 0m)',
    );
    await entry(page, '0h 45m').getByTestId('entry-history').click();
    const list = entry(page, '0h 45m').getByTestId('entry-history-list');
    await expect(list).toContainText('Captured');
    await expect(list).toContainText('Corrected');
    await expect(list).toContainText('lunch break');
    await expect.poll(actualMinutes).toBe(76);
    await context.close();
  });

  test('a timer left running past a day keeps its real time and is flagged for review', async ({
    browser,
  }) => {
    const { context, page } = await session(browser);
    await openTime(page);
    await choose(page.getByTestId('timer-task'), taskId);
    await page.getByLabel('Note').first().fill(`long ${MARK}`);
    await page.getByTestId('timer-start').click();
    await expect(page.getByTestId('timer-running')).toBeVisible();
    psql(`UPDATE time_entries SET started_at = now() - interval '30 hours', original_started_at = now() - interval '30 hours'
          WHERE status = 'running' AND membership_id = ${q(membershipOf(MEMBER))}`);
    await page.getByTestId('timer-stop').click();
    const row = entry(page, `long ${MARK}`);
    await expect(row.getByTestId('entry-needs-review')).toBeVisible();
    await expect(row).toContainText('30h');
    expect(
      Number(psql(`SELECT duration_minutes FROM time_entries WHERE note = ${q(`long ${MARK}`)}`)),
    ).toBeGreaterThanOrEqual(1800);
    await context.close();
  });

  test('English is axe clean', async ({ browser }) => {
    const { context, page } = await session(browser);
    await openTime(page);
    await settleAnimations(page);
    await expectNoSeriousA11yViolations(page);
    await context.close();
  });

  test('Arabic is right-to-left, translated and axe clean', async ({ browser }) => {
    const { context, page } = await session(browser, { locale: 'ar' });
    await openTime(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('وقتي');
    await expect(page.getByTestId('entry-needs-review').first()).toBeVisible();
    await settleAnimations(page);
    await expectNoSeriousA11yViolations(page);
    await context.close();
  });

  test('mobile: no horizontal overflow in English and Arabic, axe clean', async ({ browser }) => {
    for (const locale of ['en', 'ar'] as const) {
      const { context, page } = await session(browser, { locale, mobile: true });
      await openTime(page);
      await settleAnimations(page);
      await noOverflow(page);
      await expectNoSeriousA11yViolations(page);
      await context.close();
    }
  });
});
