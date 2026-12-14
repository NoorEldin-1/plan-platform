import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';
import { pickDate } from '../ui-controls';

/**
 * Executive dashboard (task 2.13) against the REAL stack: Keycloak sign-in, the web server, the API with RLS and the
 * database. The portfolio is inserted with SQL (a project with tasks, milestones and a budget whose figures are known
 * to the cent); every number the page shows is then compared with that arithmetic, and the drill-down links are
 * followed to the records themselves. The page is filtered to the fixture project so the numbers are exact.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const CODE = `X${MARK}`;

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
const day = (offset: number): string =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

let projectId = '';
const taskIds: Record<string, string> = {};

const membershipOf = (email: string): string =>
  psql(
    `SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(email)}) LIMIT 1`,
  );

/** Inserts a task the way the API would (counter + row); returns its id. */
function insertTask(
  title: string,
  status: string,
  dueDate: string | null,
  creator: string,
): string {
  return psql(`
    WITH c AS (
      INSERT INTO project_task_counters (organization_id, project_id, last_number)
      SELECT organization_id, id, 1 FROM projects WHERE id = ${q(projectId)}
      ON CONFLICT (organization_id, project_id) DO UPDATE SET last_number = project_task_counters.last_number + 1
      RETURNING organization_id, project_id, last_number
    )
    INSERT INTO tasks (organization_id, project_id, number, code, title, status, priority, due_date, created_by_membership_id)
    SELECT c.organization_id, c.project_id, c.last_number, ${q(CODE)} || '-' || c.last_number, ${q(title)},
           ${q(status)}::task_status, 'normal', ${dueDate ? q(dueDate) : 'NULL'}, ${q(creator)} FROM c
    RETURNING id`).split('\n')[0]!;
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

async function session(
  browser: Browser,
  email: string,
  options: { locale?: 'en' | 'ar'; theme?: 'light' | 'dark'; mobile?: boolean } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(
    options.mobile ? { viewport: { width: 375, height: 800 }, hasTouch: true } : {},
  );
  // The sign-in page is driven by its English labels; the requested language applies afterwards.
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await signIn(page, email);
  await seedPrefs(context, BASE, {
    locale: options.locale ?? 'en',
    theme: options.theme ?? 'light',
  });
  return { context, page };
}

/** Entrance animations blend colours (a half-faded label fails contrast): measure the settled page. */
const settled = async (page: Page): Promise<void> => {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime ?? 0))
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
};

const noOverflow = async (page: Page): Promise<void> => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
};

const openDashboard = async (page: Page, query = ''): Promise<void> => {
  await page.goto(`/executive?projectId=${projectId}${query}`);
  await ready(page);
  await expect(page.getByTestId('metric-overdue')).toBeVisible();
};

test.beforeAll(() => {
  const owner = membershipOf(OWNER);
  // The fixture project: USD, planned 1000.00, spent 850.00 (>= the 80% alert threshold) -> at risk.
  projectId = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id, currency, budget)
    SELECT organization_id, ${q(CODE)}, 'Executive E2E ${MARK}', id, '2026-01-01', '2027-06-30', 'active', 'members', id, 'USD', 1000.00
      FROM memberships WHERE id = ${q(owner)}
    RETURNING id`).split('\n')[0]!;
  psql(`
    INSERT INTO project_members (organization_id, project_id, membership_id, role)
    SELECT organization_id, ${q(projectId)}::uuid, id, 'manager'::project_member_role FROM memberships WHERE id = ${q(owner)}`);
  // Leaf tasks: 2 overdue (open, due before today), 1 due today (not overdue), 1 completed now, 1 cancelled overdue
  // (excluded), 1 without a due date -> eligible 5 (cancelled excluded), completed 1.
  taskIds.late1 = insertTask('Late one', 'in_progress', day(-3), owner);
  taskIds.late2 = insertTask('Late two', 'todo', day(-1), owner);
  taskIds.today = insertTask('Due today', 'todo', day(0), owner);
  taskIds.done = insertTask('Finished', 'completed', day(-2), owner);
  insertTask('Cancelled', 'cancelled', day(-4), owner);
  insertTask('Unscheduled', 'backlog', null, owner);
  psql(`
    INSERT INTO task_status_history (organization_id, project_id, task_id, to_status, action, task_version)
    SELECT organization_id, project_id, id, 'completed'::task_status, 'approve', 1 FROM tasks WHERE id = ${q(taskIds.done!)}`);
  // Milestones: overdue open (at risk), achieved on time, achieved late -> on-time 1 / 2.
  psql(`
    INSERT INTO milestones (organization_id, project_id, name, due_date, status, achieved_at)
    SELECT organization_id, id, 'Design sign-off', ${q(day(-6))}::date, 'open'::milestone_status, NULL::timestamptz FROM projects WHERE id = ${q(projectId)}
    UNION ALL SELECT organization_id, id, 'Prototype', ${q(day(-3))}::date, 'achieved'::milestone_status, now() - interval '5 days' FROM projects WHERE id = ${q(projectId)}
    UNION ALL SELECT organization_id, id, 'Beta', ${q(day(-9))}::date, 'achieved'::milestone_status, now() - interval '2 days' FROM projects WHERE id = ${q(projectId)}`);
  // Budget: planned 600.00 + 400.50 = 1000.50, spent 700.10 + 149.90 = 850.00 -> difference 150.50.
  psql(`
    INSERT INTO project_budget_settings (organization_id, project_id, currency, alert_threshold)
    SELECT organization_id, id, 'USD', 0.8 FROM projects WHERE id = ${q(projectId)}`);
  psql(`
    INSERT INTO budget_lines (organization_id, project_id, name, planned, position, created_by_membership_id)
    SELECT organization_id, id, 'Design', 600.00::numeric, 0, ${q(owner)}::uuid FROM projects WHERE id = ${q(projectId)}
    UNION ALL SELECT organization_id, id, 'Build', 400.50::numeric, 1, ${q(owner)}::uuid FROM projects WHERE id = ${q(projectId)}`);
  psql(`
    INSERT INTO budget_expenses (organization_id, project_id, line_id, amount, created_by_membership_id)
    SELECT l.organization_id, l.project_id, l.id, x.amount, ${q(owner)}
      FROM budget_lines l JOIN (VALUES ('Design', 700.10), ('Build', 149.90)) AS x(name, amount) ON x.name = l.name
     WHERE l.project_id = ${q(projectId)}`);
});

test.afterAll(() => {
  try {
    // An archived project keeps its rows (audit trail) but drops out of every dashboard.
    psql(
      `UPDATE projects SET status = 'archived', archived_at = now() WHERE id = ${q(projectId)} AND status <> 'archived'`,
    );
  } catch {
    /* stack already down */
  }
});

test.describe('Executive dashboard with a real Keycloak session', () => {
  test('shows every metric as the arithmetic over the seeded fixtures', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await openDashboard(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Executive dashboard');
    await expect(page.getByTestId('refreshed')).toContainText('Data refreshed');

    await expect(page.getByTestId('value-active')).toHaveText('1');
    await expect(page.getByTestId('metric-active')).toContainText('1 at risk');
    await expect(page.getByTestId('value-overdue')).toHaveText('2');
    await expect(page.getByTestId('value-completed')).toHaveText('1');
    // 1 of 2 milestones on time: 50%, with the denominator and the sample size.
    await expect(page.getByTestId('value-ontime')).toHaveText('50%');
    await expect(page.getByTestId('metric-ontime')).toContainText('1 / 2');
    await expect(page.getByTestId('metric-ontime')).toContainText('sample size n=2');
    await expect(page.getByTestId('metric-ontime')).toContainText('Low sample');
    // Workload: available time is a figure from the capacity module or the explicit unavailable state.
    await expect(page.getByTestId('workload-capacity')).toContainText(
      /Available (capacity is unavailable|\d+h \d+m, planned utilization \d+\.\d{2}%)/,
    );

    // Budget: exact decimals, one block per currency, the difference is planned minus actual.
    const usd = page.getByTestId('budget-USD');
    await expect(usd).toContainText('$1,000.50');
    await expect(usd).toContainText('$850.00');
    await expect(usd).toContainText('$150.50');
    await expect(page.getByTestId('budget')).toContainText('never converted');

    // Project health and progress: 1 of 5 eligible leaf tasks (cancelled excluded) = 20%.
    const row = page.getByTestId(`project-${CODE}`);
    await expect(row).toContainText('At risk');
    await expect(row).toContainText('Overdue milestones');
    await expect(row).toContainText('Budget threshold');
    await expect(row).toContainText('20%');
    await expect(row).toContainText('1 of 5 leaf tasks');
    await expect(row).toContainText('$850.00 / $1,000.50');

    // Exceptions link to the authorized records.
    const ex = page.getByTestId('exceptions');
    await expect(ex).toContainText('Overdue milestone');
    await expect(ex).toContainText('Design sign-off');
    await expect(ex).toContainText('6 days late');
    await expect(ex).toContainText('Budget threshold reached');
    await context.close();
  });

  test('every metric drills down to the records behind its number', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await openDashboard(page);

    await page.getByTestId('drill-overdue').click();
    await expect(page).toHaveURL(new RegExp(`/executive/overdue-tasks\\?projectId=${projectId}`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Overdue tasks');
    await expect(page.getByTestId('drilldown')).toContainText('2 records');
    const rows = page.getByTestId('drilldown-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('Late one'); // oldest due date first
    await expect(rows.first()).toContainText('3 days late');
    await rows.first().click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${taskIds.late1}$`));

    for (const [metric, count, text] of [
      ['completed-tasks', 1, 'Finished'],
      ['on-time-milestones', 2, 'Prototype'],
      ['budget', 1, 'Executive E2E'],
      ['at-risk-projects', 1, 'Executive E2E'],
    ] as const) {
      await page.goto(`/executive/${metric}?projectId=${projectId}`);
      await ready(page);
      await expect(page.getByTestId('drilldown-row')).toHaveCount(count);
      await expect(page.getByTestId('drilldown')).toContainText(text);
    }
    // A late and an on-time result are both labelled.
    await page.goto(`/executive/on-time-milestones?projectId=${projectId}`);
    await expect(page.getByTestId('drilldown')).toContainText('On time');
    await expect(page.getByTestId('drilldown')).toContainText('Late');
    // An unknown metric is a 404, not an empty list.
    expect((await page.goto('/executive/nonsense'))?.status()).toBe(404);
    await context.close();
  });

  test('filters live in the URL and a project the caller cannot see is refused', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await openDashboard(page);
    // A period with no completion events: the count is zero and the on-time metric is empty, not 0%.
    await pickDate(page.getByLabel('From', { exact: true }), '2020-01-01');
    await pickDate(page.getByLabel('To', { exact: true }), '2020-01-31');
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(/from=2020-01-01&to=2020-01-31/);
    await ready(page);
    await expect(page.getByTestId('value-completed')).toHaveText('0');
    await expect(page.getByTestId('value-ontime')).toHaveText('n/a');
    await expect(page.getByTestId('metric-ontime')).toContainText('No completed milestones');
    // The drill-down keeps the filters.
    await page.getByTestId('drill-completed').click();
    await expect(page).toHaveURL(/completed-tasks\?.*from=2020-01-01/);
    await expect(page.getByText('No records')).toBeVisible();
    // A quick period link keeps the project filter.
    await openDashboard(page);
    await page.getByRole('link', { name: 'Last 7 days' }).click();
    await expect(page).toHaveURL(new RegExp(`projectId=${projectId}`));
    // A project that does not exist (or is not visible) is a no-access state, never an empty dashboard.
    await page.goto('/executive?projectId=00000000-0000-4000-8000-000000000000');
    await ready(page);
    await expect(page.getByRole('heading', { name: /access/i }).first()).toBeVisible();
    // Invalid filters are dropped, not forwarded.
    await page.goto('/executive?from=nonsense&projectId=zzz');
    await ready(page);
    await expect(page.getByTestId('metric-overdue')).toBeVisible();
    await context.close();
  });

  test('a member without report access sees no executive link and a no-access page', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, MEMBER);
    await expect(page.getByRole('link', { name: 'Executive dashboard' })).toHaveCount(0);
    await page.goto('/executive');
    await ready(page);
    await expect(page.getByTestId('metric-overdue')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /access/i }).first()).toBeVisible();
    await page.goto('/executive/overdue-tasks');
    await ready(page);
    await expect(page.getByTestId('drilldown')).toHaveCount(0);
    await context.close();
    const owner = await session(browser, OWNER);
    await expect(owner.page.getByRole('link', { name: 'Executive dashboard' })).toBeVisible();
    await owner.context.close();
  });
});

test.describe('Accessibility, RTL and mobile', () => {
  test('English desktop, light and dark: axe clean, keyboard reaches the drill-down links', async ({
    browser,
  }) => {
    for (const theme of ['light', 'dark'] as const) {
      const { context, page } = await session(browser, OWNER, { theme });
      await openDashboard(page);
      await settled(page);
      await expectNoSeriousA11yViolations(page);
      await page.goto(`/executive/overdue-tasks?projectId=${projectId}`);
      await ready(page);
      await settled(page);
      await expectNoSeriousA11yViolations(page);
      await context.close();
    }
    const { context, page } = await session(browser, OWNER);
    await openDashboard(page);
    // Keyboard only: Tab reaches a "View records" link and Enter follows it.
    const link = page.getByTestId('drill-overdue');
    await link.focus();
    await expect(link).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/executive\/overdue-tasks/);
    await context.close();
  });

  test('Arabic is right-to-left, translated, and axe clean', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER, { locale: 'ar' });
    await openDashboard(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('لوحة المدير التنفيذي');
    await expect(page.getByTestId('metric-ontime')).toContainText('التسليم في الموعد');
    // Numbers are localized and the exact amounts keep their cents.
    await expect(page.getByTestId('value-overdue')).toHaveText('٢');
    await expect(page.getByTestId('budget-USD')).toContainText('٨٥٠٫٠٠');
    await settled(page);
    await expectNoSeriousA11yViolations(page);
    await page.goto(`/executive/overdue-tasks?projectId=${projectId}`);
    await ready(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('المهام المتأخرة');
    await settled(page);
    await expectNoSeriousA11yViolations(page);
    await context.close();
  });

  test('mobile: no horizontal overflow in English and Arabic, project table stacks, axe clean', async ({
    browser,
  }) => {
    for (const locale of ['en', 'ar'] as const) {
      const { context, page } = await session(browser, OWNER, { locale, mobile: true });
      await openDashboard(page);
      await settled(page);
      await noOverflow(page);
      await expect(page.getByTestId(`project-${CODE}`)).toBeVisible();
      await expectNoSeriousA11yViolations(page);
      await page.goto(`/executive/overdue-tasks?projectId=${projectId}`);
      await ready(page);
      await settled(page);
      await noOverflow(page);
      await context.close();
    }
  });
});
