import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { settleAnimations } from '../axe-settle';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';
import { choose, pickDate } from '../ui-controls';

/**
 * Capacity and workload (task 3.10) against the REAL stack: Keycloak sign-in, web, API, Postgres. A schedule and a
 * holiday are created through /organization/schedules; tasks, leave and a project are inserted with SQL; the figures
 * on /workload are exact (a 1050 minute task over a week with 1680 available minutes is 62.50 %). English, Arabic
 * (RTL) and mobile, with axe.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'capacityA@orga.test'; // dedicated login: nothing else mutates its roles or status
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const CODE = `C${MARK}`;
const SCHEDULE = `E2E ${MARK}`;
const WEEK = '/workload?from=2027-01-04&to=2027-01-10';
const LEAVE_START = '2027-03-01';
const LEAVE_END = '2027-03-03';
const AWAY = '/workload?from=2027-01-11&to=2027-01-17';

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
let ownerId = '';
let memberId = '';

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
  options: { email?: string; locale?: 'en' | 'ar'; mobile?: boolean } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(
    options.mobile ? { viewport: { width: 375, height: 800 }, hasTouch: true } : {},
  );
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await signIn(page, options.email ?? OWNER);
  await seedPrefs(context, BASE, { locale: options.locale ?? 'en', theme: 'light' });
  return { context, page };
}

const noOverflow = async (page: Page): Promise<void> => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
};

const openSchedules = async (page: Page): Promise<void> => {
  await page.goto('/organization/schedules');
  await ready(page);
  await expect(page.getByTestId('schedules')).toBeVisible();
};
const openWorkload = async (page: Page, url = WEEK): Promise<void> => {
  await page.goto(url);
  await ready(page);
  await expect(page.getByTestId('workload')).toBeVisible();
};

const openLeave = async (page: Page): Promise<void> => {
  await page.goto('/me/leave');
  await ready(page);
  await expect(page.getByTestId('leave')).toBeVisible();
};

const task = (title: string, start: string, due: string, estimate: number): string => `
  WITH c AS (
    INSERT INTO project_task_counters (organization_id, project_id, last_number)
    SELECT organization_id, id, 1 FROM projects WHERE id = ${q(projectId)}
    ON CONFLICT (organization_id, project_id) DO UPDATE SET last_number = project_task_counters.last_number + 1
    RETURNING organization_id, project_id, last_number
  ), t AS (
    INSERT INTO tasks (organization_id, project_id, number, code, title, status, priority, created_by_membership_id, start_date, due_date, estimate_minutes)
    SELECT c.organization_id, c.project_id, c.last_number, ${q(CODE)} || '-' || c.last_number, ${q(title)},
           'todo', 'normal', ${q(memberId)}, ${q(start)}, ${q(due)}, ${estimate} FROM c
    RETURNING organization_id, project_id, id
  )
  INSERT INTO task_assignees (organization_id, project_id, task_id, membership_id)
  SELECT organization_id, project_id, id, ${q(memberId)} FROM t`;

test.beforeAll(() => {
  const owner = membershipOf(OWNER);
  ownerId = owner;
  memberId = membershipOf(MEMBER);
  psql(`DELETE FROM holidays WHERE holiday_date IN ('2027-01-06') AND schedule_id IS NULL`);
  projectId = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id)
    SELECT organization_id, ${q(CODE)}, 'Capacity E2E ${MARK}', id, '2026-12-01', '2027-06-30', 'active', 'org', id
      FROM memberships WHERE id = ${q(owner)}
    RETURNING id`).split('\n')[0]!;
  // Nobody sees a project they are not in: put the whole organization on its team.
  psql(`
    INSERT INTO project_members (organization_id, project_id, membership_id, role)
    SELECT p.organization_id, p.id, m.id, 'contributor'
      FROM projects p JOIN memberships m ON m.organization_id = p.organization_id
     WHERE p.id = '${projectId}'
    ON CONFLICT DO NOTHING`);
  // Leave requests use the default `leave_request` template every organization is provisioned with.
  psql(task(`Plan ${MARK}`, '2027-01-04', '2027-01-08', 1050));
  psql(task(`Away ${MARK}`, '2027-01-12', '2027-01-12', 120));
  psql(`
    INSERT INTO leave_entries (organization_id, membership_id, start_date, end_date, kind, created_by_membership_id)
    SELECT organization_id, id, '2027-01-11', '2027-01-17', 'annual', id FROM memberships WHERE id = ${q(memberId)}`);
});

test.afterAll(() => {
  try {
    psql(
      `UPDATE projects SET status = 'archived', archived_at = now() WHERE id = ${q(projectId)} AND status <> 'archived'`,
    );
  } catch {
    /* stack already down */
  }
});

test.describe('Capacity and workload with a real Keycloak session', () => {
  test('create a schedule and a holiday, then the workload figures follow exactly', async ({
    browser,
  }) => {
    const { context, page } = await session(browser);
    await openSchedules(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Work schedules');
    const form = page.getByTestId('schedule-form');
    await form.getByLabel('Name').fill(SCHEDULE);
    await form.getByLabel('Start').fill('09:00');
    await form.getByLabel('Start').press('Enter');
    await form.getByLabel('End').fill('17:00');
    await form.getByLabel('End').press('Enter');
    await form.getByLabel('Break (minutes)').fill('60');
    await page.getByTestId('schedule-create').click();
    const item = page.getByTestId(`schedule-${SCHEDULE}`);
    await expect(item).toBeVisible();
    await item.getByRole('button', { name: 'Make default' }).click();
    await expect(item.getByText('Default', { exact: true })).toBeVisible();

    const holiday = page.getByTestId('holiday-form');
    await pickDate(holiday.getByLabel('Date'), '2027-01-06');
    await holiday.getByLabel('Name').fill(`Midweek ${MARK}`);
    await page.getByTestId('holiday-create').click();
    await expect(page.getByTestId('holiday-list')).toContainText(`Midweek ${MARK}`);

    // 5 x 420 = 2100 scheduled, minus the Wednesday holiday = 1680 available; 1050 planned = 62.50 %.
    await openWorkload(page);
    const row = page.getByTestId(`member-${memberId}`);
    await expect(row.getByTestId('utilization')).toHaveText('62.50%');
    await expect(row).toContainText('28h 0m');
    await expect(row).toContainText('17h 30m');
    await context.close();
  });

  test('zero capacity shows as unavailable, never a percentage, and flags the planned work', async ({
    browser,
  }) => {
    const { context, page } = await session(browser);
    await openWorkload(page, AWAY);
    const row = page.getByTestId(`member-${memberId}`);
    await expect(row.getByTestId('unavailable')).toHaveText('Unavailable');
    await expect(row.getByTestId('utilization')).toHaveCount(0);
    await expect(row.getByTestId('flag-scheduled')).toBeVisible();
    await context.close();
  });

  test('a member sees only their own workload and cannot manage schedules', async ({ browser }) => {
    const { context, page } = await session(browser, { email: MEMBER });
    await openWorkload(page);
    // One row per visible person (the week breakdown is a nested table, so count member rows, not every tr).
    await expect(page.locator('[data-testid^="member-"]')).toHaveCount(1);
    await expect(page.getByTestId(`member-${memberId}`)).toBeVisible();
    await openSchedules(page);
    await expect(page.getByTestId(`schedule-${SCHEDULE}`)).toBeVisible();
    await expect(page.getByTestId('schedule-form')).toHaveCount(0);
    await expect(page.getByTestId('holiday-form')).toHaveCount(0);
    await context.close();
  });

  test('a member requests leave, a manager approves it, and only then is time taken away', async ({
    browser,
  }) => {
    const member = await session(browser, { email: MEMBER });
    await member.page.goto('/me/leave');
    await ready(member.page);
    await expect(member.page.getByTestId('leave')).toBeVisible();
    const form = member.page.getByTestId('leave-form');
    await pickDate(form.getByLabel('First day'), LEAVE_START);
    await pickDate(form.getByLabel('Last day'), LEAVE_END);
    await member.page.getByTestId('leave-request').click();
    // The list also holds the approved leave seeded for this user, so pick the request just created by its dates.
    const mine = member.page
      .getByTestId('leave-list')
      .locator('li')
      .filter({ hasText: 'Mar 1, 2027' });
    await expect(mine.getByTestId('leave-status')).toHaveText('Pending');

    // Pending leave does not reduce availability: 5 x 420 = 2100 for the week of the request.
    const week = '/workload?from=2027-03-01&to=2027-03-07';
    await openWorkload(member.page, week);
    await expect(member.page.getByTestId(`member-${memberId}`)).toContainText('35h 0m');

    const owner = await session(browser);
    await openSchedules(owner.page);
    const entry = owner.page
      .getByTestId('people-leave-list')
      .locator('li')
      .filter({ hasText: 'Mar 1, 2027' });
    await expect(entry.getByText('Pending', { exact: true })).toBeVisible();
    await entry.getByTestId('leave-approve').click();
    await expect(entry.getByText('Approved', { exact: true })).toBeVisible();

    // Three working days are gone: 2 x 420 = 840 minutes remain.
    await openWorkload(member.page, week);
    await expect(member.page.getByTestId(`member-${memberId}`)).toContainText('14h 0m');
    await member.context.close();
    await owner.context.close();
  });

  test('a manager assigns a schedule and creates an allocation in hours and in percent', async ({
    browser,
  }) => {
    const { context, page } = await session(browser);
    await openSchedules(page);
    const assign = page.getByTestId('assignment-form');
    await choose(assign.getByLabel('Person'), memberId);
    await pickDate(assign.getByLabel('Effective from'), '2027-06-01');
    await page.getByTestId('assignment-create').click();
    await expect(page.getByTestId('assignment-list')).toContainText('Jun 1, 2027');

    const allocation = page.getByTestId('allocation-form');
    await choose(allocation.getByLabel('Person'), memberId);
    await choose(allocation.getByLabel('Project'), projectId);
    await pickDate(allocation.getByLabel('First day'), '2027-06-07');
    await pickDate(allocation.getByLabel('Last day'), '2027-06-13');
    await allocation.getByRole('spinbutton', { name: 'Hours per week' }).fill('10');
    await page.getByTestId('allocation-create').click();
    await expect(page.getByTestId('allocation-list')).toContainText('10h 0m per week');
    await choose(allocation.getByLabel('Unit'), 'percent');
    await allocation.getByRole('spinbutton', { name: 'Percent', exact: true }).fill('25');
    await page.getByTestId('allocation-create').click();
    await expect(page.getByTestId('allocation-list')).toContainText('25% of available time');
    expect(ownerId).not.toBe('');
    await context.close();
  });

  test('English is axe clean on all pages', async ({ browser }) => {
    const { context, page } = await session(browser);
    for (const open of [openWorkload, openSchedules, openLeave]) {
      await open(page);
      await settleAnimations(page);
      await expectNoSeriousA11yViolations(page);
    }
    await context.close();
  });

  test('Arabic is right-to-left, translated and axe clean', async ({ browser }) => {
    const { context, page } = await session(browser, { locale: 'ar' });
    await openWorkload(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('عبء العمل');
    await settleAnimations(page);
    await expectNoSeriousA11yViolations(page);
    await openSchedules(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('جداول العمل');
    await settleAnimations(page);
    await expectNoSeriousA11yViolations(page);
    await openLeave(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('الإجازات');
    await settleAnimations(page);
    await expectNoSeriousA11yViolations(page);
    await context.close();
  });

  test('mobile: no horizontal overflow in English and Arabic, axe clean', async ({ browser }) => {
    for (const locale of ['en', 'ar'] as const) {
      const { context, page } = await session(browser, { locale, mobile: true });
      for (const open of [openWorkload, openSchedules, openLeave]) {
        await open(page);
        await settleAnimations(page);
        await noOverflow(page);
        await expectNoSeriousA11yViolations(page);
      }
      await context.close();
    }
  });
});
