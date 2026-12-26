import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { expectNoSeriousA11yViolations as axe, ready, seedPrefs } from '../shell/helpers';

/**
 * Audit log UI and "My workspace" (task 2.12) against the REAL stack: Keycloak sign-in, web server components,
 * API with RLS, Postgres. Fixtures (a project, assigned tasks, audit rows) are inserted with SQL like the other
 * auth specs; everything the tests then look at goes through the real UI and API.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const OP = `e2e212.${MARK.toLowerCase()}`;
const INJECTION = `=HYPERLINK("http://evil.test/${MARK}")`;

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
const day = (offset: number): string =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

let projectId = '';
let hiddenProjectId = '';

function mkProject(code: string, title: string, visibility: 'members' | 'org', ownerId: string) {
  return psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id, currency, budget)
    SELECT organization_id, ${q(code)}, ${q(title)}, id, '2026-12-01', '2027-06-30', 'active', ${q(visibility)}, id, 'USD', 1000.00
      FROM memberships WHERE id = ${q(ownerId)}
    RETURNING id`).split('\n')[0]!;
}

function mkTask(
  project: string,
  code: string,
  title: string,
  due: string | null,
  assignee: string | null,
) {
  const id = psql(`
    WITH c AS (
      INSERT INTO project_task_counters (organization_id, project_id, last_number)
      SELECT organization_id, id, 1 FROM projects WHERE id = ${q(project)}
      ON CONFLICT (organization_id, project_id) DO UPDATE SET last_number = project_task_counters.last_number + 1
      RETURNING organization_id, project_id, last_number
    )
    INSERT INTO tasks (organization_id, project_id, number, code, title, status, priority, due_date, created_by_membership_id)
    SELECT c.organization_id, c.project_id, c.last_number, ${q(code)} || '-' || c.last_number, ${q(title)},
           'todo', 'normal', ${due ? q(due) : 'NULL'}, ${q(membershipOf(OWNER))} FROM c
    RETURNING id`).split('\n')[0]!;
  if (assignee)
    psql(`
      INSERT INTO task_assignees (organization_id, project_id, task_id, membership_id)
      SELECT organization_id, project_id, id, ${q(assignee)} FROM tasks WHERE id = ${q(id)}`);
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

async function session(
  browser: Browser,
  email: string,
  locale: 'en' | 'ar' = 'en',
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await signIn(page, email);
  if (locale !== 'en') await seedPrefs(context, BASE, { locale });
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
const go = async (page: Page, path: string): Promise<void> => {
  await page.goto(path);
  await ready(page);
  await settled(page);
};

test.beforeAll(() => {
  const owner = membershipOf(OWNER);
  const member = membershipOf(MEMBER);
  projectId = mkProject(`W${MARK}`, `Workspace E2E ${MARK}`, 'members', owner);
  psql(`
    INSERT INTO project_members (organization_id, project_id, membership_id, role)
    SELECT organization_id, ${q(projectId)}::uuid, id, 'manager'::project_member_role FROM memberships WHERE id = ${q(owner)}
    UNION ALL SELECT organization_id, ${q(projectId)}::uuid, id, 'contributor'::project_member_role FROM memberships WHERE id = ${q(member)}`);
  mkTask(projectId, `W${MARK}`, `Overdue chore ${MARK}`, day(-3), member);
  mkTask(projectId, `W${MARK}`, `Soon chore ${MARK}`, day(2), member);
  mkTask(projectId, `W${MARK}`, `Undated chore ${MARK}`, null, member);
  mkTask(projectId, `W${MARK}`, `Someone elses ${MARK}`, day(1), owner);
  // A members-only project the employee does NOT belong to, with a task assigned to them: must never show up.
  hiddenProjectId = mkProject(`X${MARK}`, `Hidden project ${MARK}`, 'members', owner);
  mkTask(hiddenProjectId, `X${MARK}`, `Secret task ${MARK}`, day(1), member);
  psql(`
    INSERT INTO audit_logs (organization_id, actor_user_id, operation, resource_type, outcome, summary)
    SELECT m.organization_id, m.user_id, op, 'e2e_thing', 'success', ${q(JSON.stringify({ note: 'seed', password: 'hunter2' }))}::jsonb
      FROM memberships m, unnest(ARRAY[${q(OP)}, ${q(INJECTION)}]) AS op WHERE m.id = ${q(owner)}`);
});

test.afterAll(() => {
  try {
    psql(
      `UPDATE projects SET status = 'archived', archived_at = now() WHERE id IN (${q(projectId)}, ${q(hiddenProjectId)}) AND status <> 'archived'`,
    );
  } catch {
    /* stack already down */
  }
});

test.describe('Audit log', () => {
  test('owner filters the log, sees redacted details, exports CSV and the export is audited', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await go(page, '/admin/audit');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Audit log');
    await expect(page.getByTestId('audit-row').first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Audit log' })).toBeVisible(); // sidebar entry
    await axe(page);

    await page.getByLabel('Operation').fill(OP);
    await page.getByTestId('audit-apply').click();
    await expect(page).toHaveURL(new RegExp(`operation=${OP.replace('.', '\\.')}`));
    await expect(page.getByTestId('audit-row')).toHaveCount(1);
    await expect(page.getByTestId('audit-row')).toContainText(OP);
    await page.getByText('View details').click();
    const details = page.locator('details pre');
    await expect(details).toContainText('seed');
    await expect(details).toContainText('[redacted]');
    await expect(details).not.toContainText('hunter2');
    await settled(page);
    await axe(page);

    // no match -> filtered empty state
    await page.getByLabel('Operation').fill(`${OP}.nothing`);
    await page.getByTestId('audit-apply').click();
    await expect(page.getByText('No entries match')).toBeVisible();
    await axe(page);

    // CSV export through the web route (session cookie -> API token), filtered to the injection row
    const res = await context.request.get(
      `${BASE}/admin/audit/export?operation=${encodeURIComponent(INJECTION)}`,
    );
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('text/csv');
    expect(res.headers()['content-disposition']).toContain('attachment');
    const csv = await res.text();
    expect(csv.split('\r\n')[0]).toContain('operation');
    expect(csv).toContain(`"'=HYPERLINK(`);
    expect(csv).not.toContain('hunter2');

    await go(page, '/admin/audit?operation=audit.export');
    await expect(page.getByTestId('audit-row').first()).toContainText('audit.export');
    await context.close();
  });

  test('the export button is a real download link carrying the filters', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await go(page, `/admin/audit?operation=${OP}`);
    const link = page.getByTestId('audit-export');
    await expect(link).toHaveAttribute('href', new RegExp(`/admin/audit/export\\?operation=`));
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    expect(download.suggestedFilename()).toMatch(/^audit-log-\d{4}-\d{2}-\d{2}\.csv$/);
    await context.close();
  });

  test('an employee has no audit entry in the sidebar, no page and no export', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, MEMBER);
    await expect(page.getByRole('link', { name: 'Audit log' })).toHaveCount(0);
    await go(page, '/admin/audit');
    await expect(page.getByText("You don't have access").first()).toBeVisible();
    await expect(page.getByTestId('audit-row')).toHaveCount(0);
    const res = await context.request.get(`${BASE}/admin/audit/export`);
    expect(res.status()).toBe(403);
    await axe(page);
    await context.close();
  });

  test('Arabic RTL and a phone viewport: no overflow, no serious axe violations', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER, 'ar');
    await go(page, '/admin/audit');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('سجل التدقيق');
    await axe(page);
    await page.setViewportSize({ width: 390, height: 800 });
    await go(page, '/admin/audit');
    await noOverflow(page);
    await axe(page);
    await context.close();
  });
});

test.describe('My workspace', () => {
  test('employee home shows own work: counts, next tasks, nothing from hidden projects', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, MEMBER);
    await go(page, '/dashboard');
    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      /Good (morning|afternoon|evening), /,
    );
    await expect(page.getByTestId('kpi-overdue')).toContainText(/[1-9]/);
    await expect(page.getByText(`Overdue chore ${MARK}`)).toBeVisible();
    await expect(page.getByText(`Soon chore ${MARK}`)).toBeVisible();
    await expect(page.getByText(`Someone elses ${MARK}`)).toHaveCount(0);
    await expect(page.getByText(`Secret task ${MARK}`)).toHaveCount(0);
    await axe(page);
    await page.getByRole('link', { name: 'All my tasks' }).click();
    await expect(page).toHaveURL(/\/me\/tasks$/);
    await context.close();
  });

  test('/me/tasks lists only assigned, visible tasks, overdue first, and opens the task', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, MEMBER);
    await go(page, '/me/tasks');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My tasks');
    const titles = page.getByTestId('my-task');
    await expect(titles.filter({ hasText: `Overdue chore ${MARK}` })).toContainText('Overdue');
    await expect(titles.filter({ hasText: `Undated chore ${MARK}` })).toContainText('No due date');
    await expect(page.getByText(`Someone elses ${MARK}`)).toHaveCount(0);
    await expect(page.getByText(`Secret task ${MARK}`)).toHaveCount(0);
    const order = await titles.allInnerTexts();
    const idx = (s: string) => order.findIndex((t) => t.includes(s));
    expect(idx(`Overdue chore ${MARK}`)).toBeLessThan(idx(`Soon chore ${MARK}`));
    expect(idx(`Soon chore ${MARK}`)).toBeLessThan(idx(`Undated chore ${MARK}`));
    await axe(page);
    await titles
      .filter({ hasText: `Soon chore ${MARK}` })
      .getByRole('link')
      .click();
    await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]{36}$/);
    await context.close();
  });

  test('/me/calendar places tasks on their due day and navigates months', async ({ browser }) => {
    const { context, page } = await session(browser, MEMBER);
    const soon = day(2);
    await go(page, `/me/calendar?month=${soon.slice(0, 7)}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My calendar');
    const cell = page.locator(`[data-date="${soon}"]`);
    await expect(cell.getByTestId('cal-task')).toContainText(`Soon chore ${MARK}`);
    await axe(page);
    // Two months on: next month's grid also shows the last days of this month.
    const [y, m] = soon.split('-').map(Number) as [number, number];
    for (const ahead of [1, 2]) {
      const month = new Date(Date.UTC(y, m - 1 + ahead, 1)).toISOString().slice(0, 7);
      await page.getByTestId('cal-next').click();
      await expect(page).toHaveURL(new RegExp(`month=${month}`));
      await expect(page.locator(`[data-date="${month}-15"]`)).toBeVisible();
    }
    await expect(page.getByText(`Soon chore ${MARK}`)).toHaveCount(0);
    await page.getByTestId('cal-today').click();
    await expect(page).toHaveURL(/\/me\/calendar$/);
    await context.close();
  });

  test('/me/approvals: an employee without decide permission gets the no-access state; the owner sees the inbox', async ({
    browser,
  }) => {
    const emp = await session(browser, MEMBER);
    await go(emp.page, '/me/approvals');
    await expect(emp.page.getByText("You don't have access").first()).toBeVisible();
    await emp.context.close();

    const own = await session(browser, OWNER);
    await go(own.page, '/me/approvals');
    await expect(own.page.getByRole('heading', { level: 1 })).toHaveText('My approvals');
    await expect(own.page.getByTestId('mytab-approvals')).toHaveAttribute('aria-current', 'page');
    await axe(own.page);
    await own.context.close();
  });

  test('Arabic RTL and phone viewport for home, tasks and calendar', async ({ browser }) => {
    const { context, page } = await session(browser, MEMBER, 'ar');
    for (const path of ['/dashboard', '/me/tasks', '/me/calendar']) {
      await go(page, path);
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      await axe(page);
    }
    await page.setViewportSize({ width: 390, height: 800 });
    for (const path of ['/dashboard', '/me/tasks', `/me/calendar?month=${day(2).slice(0, 7)}`]) {
      await go(page, path);
      await noOverflow(page);
      await axe(page);
    }
    // on a phone the month grid is replaced by the agenda list
    await expect(page.getByTestId('cal-grid')).toBeHidden();
    await expect(page.getByTestId('my-task').first()).toBeVisible();
    await context.close();
  });
});
