import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { settleAnimations } from '../axe-settle';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';

/**
 * Timesheets (task 3.9) against the REAL stack: Keycloak sign-in, web, API, Postgres. Time entries and an approved
 * week are inserted with SQL (the approval decision itself is covered by the API integration tests); the member's
 * week, the missing-policy refusal, the locked approved week, the manager's correction (reopen with a reason) and the
 * unlocked week afterwards are driven through /me/timesheets. English, Arabic (RTL) and mobile, with axe.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const CODE = `S${MARK}`;
const N = parseInt(MARK, 36) % 250;

const addDays = (d: string, n: number): string =>
  new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
// Mondays far in the past, unique per run
const WEEK_OPEN = addDays('2018-01-01', 7 * N);
const WEEK_APPROVED = addDays('2018-01-01', 7 * (N + 300));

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
let timesheetId = '';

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
  await signIn(page, options.email ?? MEMBER);
  await seedPrefs(context, BASE, { locale: options.locale ?? 'en', theme: 'light' });
  return { context, page };
}

const noOverflow = async (page: Page): Promise<void> => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
};

const openWeek = async (page: Page, week: string): Promise<void> => {
  await page.goto(`/me/timesheets?week=${week}`);
  await ready(page);
  await expect(page.getByTestId('timesheet-panel')).toBeVisible();
};

const insertEntry = (member: string, date: string, minutes: number, link: string | null): void => {
  psql(`
    INSERT INTO time_entries (organization_id, membership_id, project_id, source, status, duration_minutes,
                              original_duration_minutes, work_date, time_zone, note, timesheet_id)
    SELECT organization_id, ${q(member)}, ${q(projectId)}, 'manual', 'recorded', ${minutes}, ${minutes},
           ${q(date)}::date, 'UTC', 'E2E ${MARK}', ${link ? q(link) : 'NULL'}
      FROM projects WHERE id = ${q(projectId)}`);
};

test.beforeAll(() => {
  const owner = membershipOf(OWNER);
  const member = membershipOf(MEMBER);
  projectId = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id)
    SELECT organization_id, ${q(CODE)}, 'Timesheet E2E ${MARK}', id, '2026-12-01', '2027-06-30', 'active', 'org', id
      FROM memberships WHERE id = ${q(owner)}
    RETURNING id`).split('\n')[0]!;
  // an open week with time, and an approved (locked) week
  insertEntry(member, addDays(WEEK_OPEN, 1), 90, null);
  insertEntry(member, addDays(WEEK_APPROVED, 2), 120, null);
  timesheetId = psql(`
    INSERT INTO timesheets (organization_id, membership_id, period_start, period_end, status, revision, total_minutes,
                            entry_count, submitted_at)
    SELECT organization_id, ${q(member)}, ${q(WEEK_APPROVED)}::date, ${q(addDays(WEEK_APPROVED, 6))}::date, 'submitted',
           1, 120, 1, now()
      FROM projects WHERE id = ${q(projectId)}
    RETURNING id`).split('\n')[0]!;
  // the entry exists before the week is submitted; the database refuses new entries in a submitted period
  psql(`
    UPDATE time_entries SET timesheet_id = ${q(timesheetId)}
     WHERE membership_id = ${q(member)} AND work_date = ${q(addDays(WEEK_APPROVED, 2))}::date AND note = 'E2E ${MARK}'`);
  psql(`
    UPDATE timesheets SET status = 'approved', decided_at = now(), decided_by_membership_id = ${q(owner)}
     WHERE id = ${q(timesheetId)}`);
  psql(`
    INSERT INTO timesheet_events (organization_id, timesheet_id, revision, kind, actor_membership_id, snapshot)
    SELECT organization_id, id, 1, 'submitted', membership_id, '{"totalMinutes":120,"entries":[]}'::jsonb
      FROM timesheets WHERE id = ${q(timesheetId)}`);
});

test.describe('Timesheets with a real Keycloak session', () => {
  test('an open week shows its time; submitting without an approval policy is refused clearly', async ({
    browser,
  }) => {
    const { context, page } = await session(browser);
    await openWeek(page, WEEK_OPEN);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My timesheets');
    await expect(page.getByTestId('timesheet-status')).toContainText('Open');
    await expect(page.getByTestId('timesheet-entries')).toContainText(`${CODE}`);
    await page.getByTestId('timesheet-submit').click();
    await expect(
      page.getByText('No approval policy for timesheets exists yet. Ask an administrator.'),
    ).toBeVisible();
    await expect(page.getByTestId('timesheet-status')).toContainText('Open');
    await context.close();
  });

  test('an approved week is locked and offers no submit', async ({ browser }) => {
    const { context, page } = await session(browser);
    await openWeek(page, WEEK_APPROVED);
    await expect(page.getByTestId('timesheet-status')).toContainText('Approved');
    await expect(page.getByTestId('timesheet-locked')).toBeVisible();
    await expect(page.getByTestId('timesheet-submit')).toHaveCount(0);
    await expect(page.getByTestId('timesheet-history')).toContainText('Submitted');
    await context.close();
  });

  test('a manager reopens the approved week with a reason and the member can edit it again', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, { email: OWNER });
    await page.goto('/me/timesheets/review?status=approved');
    await ready(page);
    await expect(page.getByTestId('timesheet-review')).toBeVisible();
    await expect(page.getByTestId('period-kind')).toBeVisible();
    await page.getByTestId('timesheet-review-link').first().click();
    await ready(page);
    await expect(page.getByTestId('timesheet-panel')).toBeVisible();
    await page.goto(`/me/timesheets/${timesheetId}`);
    await ready(page);
    await expect(page.getByTestId('timesheet-status')).toContainText('Approved');
    await page.getByTestId('reopen-reason').fill('Hours booked on the wrong day');
    await page.getByTestId('timesheet-reopen').click();
    await expect(page.getByTestId('timesheet-status')).toContainText('Reopened for correction');
    await expect(page.getByTestId('timesheet-history')).toContainText('Reopened');
    await expect(page.getByTestId('timesheet-history')).toContainText(
      'Hours booked on the wrong day',
    );
    await context.close();

    expect(psql(`SELECT status FROM timesheets WHERE id = ${q(timesheetId)}`)).toBe('reopened');
    expect(psql(`SELECT count(*) FROM time_entries WHERE timesheet_id = ${q(timesheetId)}`)).toBe(
      '0',
    );

    const member = await session(browser);
    await openWeek(member.page, WEEK_APPROVED);
    await expect(member.page.getByTestId('timesheet-status')).toContainText('Reopened');
    await expect(member.page.getByTestId('timesheet-locked')).toHaveCount(0);
    await expect(member.page.getByTestId('timesheet-submit')).toBeVisible();
    await member.context.close();
  });

  test('English is axe clean', async ({ browser }) => {
    const { context, page } = await session(browser);
    await openWeek(page, WEEK_OPEN);
    await settleAnimations(page);
    await expectNoSeriousA11yViolations(page);
    await page.goto('/me/timesheets/review');
    await ready(page);
    await settleAnimations(page);
    await expectNoSeriousA11yViolations(page);
    await context.close();
  });

  test('Arabic is right-to-left, translated and axe clean', async ({ browser }) => {
    const { context, page } = await session(browser, { locale: 'ar' });
    await openWeek(page, WEEK_OPEN);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('جداول الوقت');
    await expect(page.getByTestId('timesheet-status')).toContainText('مفتوح');
    await settleAnimations(page);
    await expectNoSeriousA11yViolations(page);
    await context.close();
  });

  test('mobile: no horizontal overflow in English and Arabic, axe clean', async ({ browser }) => {
    for (const locale of ['en', 'ar'] as const) {
      const { context, page } = await session(browser, { locale, mobile: true });
      await openWeek(page, WEEK_OPEN);
      await settleAnimations(page);
      await noOverflow(page);
      await expectNoSeriousA11yViolations(page);
      await context.close();
    }
  });
});
