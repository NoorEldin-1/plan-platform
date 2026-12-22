import { execFileSync } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
import { settleAnimations } from '../axe-settle';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { ready, seedPrefs } from '../shell/helpers';
import { choose, pickDate } from '../ui-controls';

/**
 * Sprints, backlog, risks, change requests and budget (task 2.6) against the REAL stack: Keycloak sign-in, web server
 * actions, API with RLS and the database triggers, the approval engine and Postgres. Fixtures (a project, backlog
 * tasks, a role grant) are inserted with SQL like the other auth specs; everything the tests then plan, decide or
 * spend goes through the real UI and API.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'approverA@orga.test'; // dedicated login: this spec grants it roles, which must not leak into other specs
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const PROJECT_CODE = `P${MARK}`;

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

let projectId = '';

const day = (offset: number): string =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

const membershipOf = (email: string): string =>
  psql(
    `SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(email)}) LIMIT 1`,
  );

function setRole(email: string, key: string, on: boolean): void {
  if (on) {
    psql(`
      INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type)
      SELECT m.organization_id, m.id, r.id, 'organization'
        FROM memberships m JOIN users u ON u.id = m.user_id
        JOIN roles r ON r.organization_id = m.organization_id AND r.key = ${q(key)}
       WHERE lower(u.email) = lower(${q(email)})`);
  } else {
    psql(`
      DELETE FROM membership_role_grants g USING memberships m, users u, roles r
       WHERE g.membership_id = m.id AND m.user_id = u.id AND g.role_id = r.id
         AND r.key = ${q(key)} AND lower(u.email) = lower(${q(email)})`);
  }
}

/** Inserts a backlog task the way the API would (counter + row); returns its id. */
function insertTask(title: string, creator: string): string {
  return psql(`
    WITH c AS (
      INSERT INTO project_task_counters (organization_id, project_id, last_number)
      SELECT organization_id, id, 1 FROM projects WHERE id = ${q(projectId)}
      ON CONFLICT (organization_id, project_id) DO UPDATE SET last_number = project_task_counters.last_number + 1
      RETURNING organization_id, project_id, last_number
    )
    INSERT INTO tasks (organization_id, project_id, number, code, title, status, priority, created_by_membership_id)
    SELECT c.organization_id, c.project_id, c.last_number, ${q(PROJECT_CODE)} || '-' || c.last_number, ${q(title)},
           'todo', 'normal', ${q(creator)} FROM c
    RETURNING id`).split('\n')[0]!;
}

const backlogOrder = (): string =>
  psql(
    `SELECT coalesce(string_agg(code, ',' ORDER BY backlog_rank COLLATE "C"), '') FROM tasks WHERE project_id = ${q(projectId)} AND sprint_id IS NULL`,
  );
const sprintOf = (taskCode: string): string =>
  psql(
    `SELECT coalesce(s.name, 'BACKLOG') FROM tasks t LEFT JOIN sprints s ON s.id = t.sprint_id WHERE t.code = ${q(taskCode)}`,
  );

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
  // The sign-in page is driven by its English labels; the requested language applies afterwards.
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await signIn(page, email);
  if (locale !== 'en') await seedPrefs(context, BASE, { locale });
  return { context, page };
}

async function open(page: Page, section: string): Promise<void> {
  await page.goto(`/projects/${projectId}/${section}`);
  await ready(page);
}

/** Entrance animations blend colours (a half-faded label fails contrast): measure the settled page. */
const settled = async (page: Page): Promise<void> => {
  // Bounded: a paused or endlessly restarted animation must not eat the whole test budget (entrance animations
  // finish well inside it; the a11y scan that follows still measures whatever is on screen).
  await page.evaluate(() =>
    Promise.race([
      Promise.all(
        document
          .getAnimations()
          .filter(
            (a) =>
              a.playState === 'running' &&
              Number.isFinite(a.effect?.getComputedTiming().endTime ?? 0),
          )
          .map((a) => a.finished.catch(() => undefined)),
      ),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]),
  );
};

const noOverflow = async (page: Page): Promise<void> => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
};

const rowCodes = async (page: Page): Promise<string[]> =>
  page
    .getByTestId('backlog-row')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.code!));

test.beforeAll(() => {
  const owner = membershipOf(OWNER);
  const member = membershipOf(MEMBER);
  projectId = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id, currency, budget)
    SELECT organization_id, ${q(PROJECT_CODE)}, 'Planning E2E ${MARK}', id, '2026-12-01', '2027-06-30', 'active', 'members', id, 'USD', 1000.00
      FROM memberships WHERE id = ${q(owner)}
    RETURNING id`).split('\n')[0]!;
  psql(`
    INSERT INTO project_members (organization_id, project_id, membership_id, role)
    SELECT organization_id, ${q(projectId)}::uuid, id, 'manager'::project_member_role FROM memberships WHERE id = ${q(owner)}
    UNION ALL SELECT organization_id, ${q(projectId)}::uuid, id, 'contributor'::project_member_role FROM memberships WHERE id = ${q(member)}`);
  for (const title of ['Design homepage', 'Build homepage', 'Write copy', 'Launch checklist']) {
    insertTask(title, owner);
  }
  // Approver A acts as the change-request approver (the seeded template routes to the executive role).
  setRole(MEMBER, 'executive', true);
});

test.afterAll(() => {
  try {
    setRole(MEMBER, 'executive', false);
    psql(
      `UPDATE approval_templates SET archived_at = NULL WHERE resource_type = 'change_request' AND archived_at IS NOT NULL AND organization_id = (SELECT organization_id FROM projects WHERE id = ${q(projectId)})`,
    );
    // The audit trail and outbox keep their rows; the project data of this run is archived and left in place.
    psql(
      `UPDATE projects SET status = 'archived', archived_at = now() WHERE id = ${q(projectId)} AND status <> 'archived'`,
    );
  } catch {
    /* stack already down */
  }
});

test.describe('Backlog with a real Keycloak session', () => {
  test('the order is the priority: keyboard, buttons and drag all persist the new rank', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, 'backlog');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Work');
    await expect(page.getByTestId('view-backlog')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('backlog-row')).toHaveCount(4);
    const start = await rowCodes(page);
    expect(start).toHaveLength(4);
    const [a, b, c, d] = start as [string, string, string, string];

    // Keyboard: the handle's arrow keys move the focused task, the live region says where it went.
    await page.getByTestId('backlog-row').nth(3).getByTestId('drag-handle').focus();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect.poll(rowCodes.bind(null, page)).toEqual([a, d, b, c]);
    await expect(page.getByTestId('backlog-live')).toContainText(d);
    await expect.poll(backlogOrder).toBe([a, d, b, c].join(','));

    // The order survives a reload (stored, not just rendered).
    await page.reload();
    await ready(page);
    expect(await rowCodes(page)).toEqual([a, d, b, c]);

    // Buttons: the same API call from a pointer.
    await page.getByTestId('backlog-row').nth(0).getByTestId('move-down').click();
    await expect.poll(rowCodes.bind(null, page)).toEqual([d, a, b, c]);
    await expect.poll(backlogOrder).toBe([d, a, b, c].join(','));
    await expect(page.getByTestId('backlog-row').first().getByTestId('move-up')).toBeDisabled();

    // Drag and drop: drop the last task on the upper half of the first row.
    const last = page.getByTestId('backlog-row').nth(3);
    const first = page.getByTestId('backlog-row').nth(0);
    await last.dragTo(first, { targetPosition: { x: 40, y: 3 } });
    await expect.poll(rowCodes.bind(null, page)).toEqual([c, d, a, b]);
    await expect.poll(backlogOrder).toBe([c, d, a, b].join(','));
    await context.close();
  });

  test('story points are stored per task and totalled in the header', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, 'backlog');
    const rows = page.getByTestId('backlog-row');
    const points = [5, 3, 8, 13];
    for (let i = 0; i < 4; i++) {
      const input = rows.nth(i).getByTestId('story-points');
      await input.fill(String(points[i]));
      await input.press('Enter');
    }
    await expect(page.getByTestId('backlog-totals')).toContainText('29 points', {
      timeout: 15_000,
    });
    await expect
      .poll(() =>
        psql(`SELECT coalesce(sum(story_points), 0) FROM tasks WHERE project_id = ${q(projectId)}`),
      )
      .toBe('29');
    // out of range is refused in the browser, nothing is stored
    const input = rows.nth(0).getByTestId('story-points');
    await input.fill('40');
    await input.press('Enter');
    await expect(
      psql(`SELECT max(story_points) FROM tasks WHERE project_id = ${q(projectId)}`),
    ).toBe('13');
    await context.close();
  });
});

test.describe('Sprints', () => {
  test('plan two sprints, start one, close it: unfinished work moves to the next sprint', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, 'sprints');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sprints');
    await expect(page.getByText('No sprints yet')).toBeVisible();

    const create = async (name: string, start: string, end: string, goal: string) => {
      await page.getByTestId('new-sprint').click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel(/^Name/).fill(name);
      await dialog.getByLabel('Goal').fill(goal);
      await pickDate(dialog.getByLabel('Start', { exact: true }), start);
      await pickDate(dialog.getByLabel('End', { exact: true }), end);
      await dialog.getByTestId('create-sprint').click();
      await expect(dialog).toHaveCount(0);
    };
    await create(`S1 ${MARK}`, day(0), day(6), 'Ship the homepage');
    await create(`S2 ${MARK}`, day(7), day(13), 'Polish');
    await expect(page.getByTestId('sprint-planned')).toHaveCount(2);

    // Plan the backlog into sprint 1 from the backlog page.
    await open(page, 'backlog');
    const tasks = await rowCodes(page);
    for (const task of tasks.slice(0, 3)) {
      const row = page
        .getByTestId('backlog-row')
        .filter({ has: page.locator(`[aria-label$="${task}"]`) });
      await choose(row.first().getByTestId('add-to-sprint'), { label: `S1 ${MARK}` });
      await expect.poll(() => sprintOf(task)).toBe(`S1 ${MARK}`);
    }
    await expect(page.getByTestId('backlog-row')).toHaveCount(1);

    // Start sprint 1: only one sprint may be active, so sprint 2 can no longer start.
    await open(page, 'sprints');
    await page
      .getByTestId('sprint-planned')
      .filter({ hasText: `S1 ${MARK}` })
      .getByTestId('start-sprint')
      .click();
    await expect(page.getByTestId('sprint-active')).toContainText(`S1 ${MARK}`);
    await expect(
      page
        .getByTestId('sprint-planned')
        .filter({ hasText: `S2 ${MARK}` })
        .getByTestId('start-sprint'),
    ).toBeDisabled();

    // One task is finished (the state machine belongs to 2.3: set directly here), two are not.
    psql(`UPDATE tasks SET status = 'completed' WHERE code = ${q(tasks[0]!)}`);
    await page.reload();
    await ready(page);
    await page.getByTestId('close-sprint').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByTestId('close-summary')).toContainText('2 tasks are unfinished');
    await dialog.getByRole('radio', { name: new RegExp(`S2 ${MARK}`) }).check();
    await dialog.getByTestId('confirm-close-sprint').click();
    await expect(dialog).toHaveCount(0);

    await expect(page.getByTestId('sprint-closed')).toContainText(`S1 ${MARK}`);
    expect(sprintOf(tasks[0]!)).toBe(`S1 ${MARK}`); // finished work stays with the closed sprint
    expect(sprintOf(tasks[1]!)).toBe(`S2 ${MARK}`);
    expect(sprintOf(tasks[2]!)).toBe(`S2 ${MARK}`);
    expect(
      psql(
        `SELECT count(*) FROM sprint_task_events WHERE reason = 'carried_over' AND task_id IN (SELECT id FROM tasks WHERE project_id = ${q(projectId)})`,
      ),
    ).toBe('2');
    expect(
      psql(
        `SELECT count(*) FROM audit_logs WHERE operation = 'sprint.close' AND resource_type = 'sprint'`,
      ),
    ).not.toBe('0');

    // Start sprint 2 and close it to the backlog: the work returns to the backlog list.
    await page.getByTestId('start-sprint').click();
    await expect(page.getByTestId('sprint-active')).toContainText(`S2 ${MARK}`);
    await page.getByTestId('close-sprint').click();
    await page.getByRole('dialog').getByTestId('confirm-close-sprint').click();
    await expect(page.getByTestId('sprint-closed')).toHaveCount(2);
    expect(sprintOf(tasks[1]!)).toBe('BACKLOG');
    expect(sprintOf(tasks[2]!)).toBe('BACKLOG');
    await open(page, 'backlog');
    await expect(page.getByTestId('backlog-row')).toHaveCount(3);
    await context.close();
  });
});

test.describe('Risks', () => {
  test('add a risk: score from likelihood and impact, heat matrix filters the register', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, 'risks');
    await expect(page.getByRole('heading', { level: 1, name: 'Risks' })).toBeVisible();

    await page.getByTestId('new-risk').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(/^Title/).fill('Vendor delays the payment gateway');
    await choose(dialog.getByLabel('Probability'), '5');
    await choose(dialog.getByLabel('Impact'), '4');
    await dialog.getByLabel('Response plan').fill('Fall back to the second provider');
    await pickDate(dialog.getByLabel('Response due'), day(5));
    await dialog.getByLabel('Blocks delivery').check();
    await dialog.getByTestId('save-risk').click();
    await expect(dialog).toHaveCount(0);

    const row = page.getByTestId('risk-row').filter({ hasText: 'Vendor delays' });
    await expect(row).toContainText('5 × 4 = 20');
    await expect(row).toContainText('Blocking');
    await expect(row).toContainText('Fall back to the second provider');
    expect(
      psql(
        `SELECT probability || 'x' || impact || '=' || score FROM risks WHERE project_id = ${q(projectId)} AND title LIKE 'Vendor%'`,
      ),
    ).toBe('5x4=20');
    await expect(page.getByTestId('risk-stats')).toContainText('1');

    // A low risk elsewhere on the matrix; selecting a cell filters the register to it.
    await page.getByTestId('new-risk').click();
    await dialog.getByLabel(/^Title/).fill('Minor copy changes');
    await choose(dialog.getByLabel('Probability'), '2');
    await choose(dialog.getByLabel('Impact'), '2');
    await dialog.getByTestId('save-risk').click();
    await expect(page.getByTestId('risk-row')).toHaveCount(2);
    await page.getByTestId('heat-5-4').click();
    await expect(page.getByTestId('heat-5-4')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('risk-row')).toHaveCount(1);
    await expect(page.getByTestId('risk-row')).toContainText('Vendor delays');
    await page.getByTestId('clear-cell').click();
    await expect(page.getByTestId('risk-row')).toHaveCount(2);

    // Closing a risk takes it out of the open view and the matrix.
    await page
      .getByTestId('risk-row')
      .filter({ hasText: 'Minor copy' })
      .getByTestId('edit-risk')
      .click();
    await choose(dialog.getByLabel('Status'), 'closed');
    await dialog.getByTestId('save-risk').click();
    await expect(page.getByTestId('risk-row')).toHaveCount(1);
    await context.close();
  });
});

test.describe('Change requests and budget', () => {
  const requestIds: string[] = [];

  async function draftRequest(page: Page, title: string, cost: string): Promise<void> {
    await page.getByTestId('new-change-request').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(/^Title/).fill(title);
    await dialog.getByLabel(/Time impact/).fill('7');
    await dialog.getByLabel(/^Cost impact/).fill(cost);
    await dialog.getByLabel('Deliverables').fill('Checkout flow\nGuest sessions');
    await dialog.getByTestId('save-cr-submit').click();
    await expect(dialog).toHaveCount(0);
  }

  test('submit a change request, the approver decides it in Approvals, the budget grows', async ({
    browser,
  }) => {
    const owner = await session(browser, OWNER);
    await open(owner.page, 'risks');
    await draftRequest(owner.page, `Guest checkout ${MARK}`, '0.10');
    const card = owner.page.getByTestId('cr-card').filter({ hasText: `Guest checkout ${MARK}` });
    await expect(card).toHaveAttribute('data-status', 'pending');
    await expect(card.getByTestId('cr-cost')).toHaveText('$0.10');
    await expect(card).toContainText('Checkout flow');
    const href = await card.getByTestId('cr-decision-link').getAttribute('href');
    expect(href).toMatch(/^\/approvals\/requests\/[0-9a-f-]{36}$/);
    requestIds.push(href!.split('/').pop()!);

    // The requester cannot approve their own request; Approver A (executive) does.
    const member = await session(browser, MEMBER);
    await member.page.goto(href!);
    await ready(member.page);
    await expect(member.page.getByTestId('decision-panel')).toBeVisible();
    await member.page.getByTestId('decision-approve').check({ force: true });
    await member.page.getByTestId('decision-submit').click();
    await expect(member.page.getByTestId('request-status')).toHaveText('Approved', {
      timeout: 20_000,
    });

    await owner.page.reload();
    await ready(owner.page);
    await expect(card).toHaveAttribute('data-status', 'approved');
    await expect(card).toContainText('Added to budget');
    await expect(card.getByTestId('withdraw-cr')).toHaveCount(0);

    // Second request: refused with a reason, nothing reaches the budget.
    await draftRequest(owner.page, `Rejected idea ${MARK}`, '999.00');
    const second = owner.page.getByTestId('cr-card').filter({ hasText: `Rejected idea ${MARK}` });
    const href2 = await second.getByTestId('cr-decision-link').getAttribute('href');
    await member.page.goto(href2!);
    await ready(member.page);
    await member.page.getByTestId('decision-reject').check({ force: true });
    await member.page.getByTestId('decision-reason').fill('Out of scope');
    await member.page.getByTestId('decision-submit').click();
    await expect(member.page.getByTestId('request-status')).toHaveText('Rejected', {
      timeout: 20_000,
    });
    await owner.page.reload();
    await ready(owner.page);
    await expect(second).toHaveAttribute('data-status', 'rejected');
    await expect(second).toContainText('Out of scope');

    // Third request (0.20) approved: the planned budget is exactly 0.30, not 0.30000000000000004.
    await draftRequest(owner.page, `Analytics ${MARK}`, '0.20');
    const third = owner.page.getByTestId('cr-card').filter({ hasText: `Analytics ${MARK}` });
    const href3 = await third.getByTestId('cr-decision-link').getAttribute('href');
    await member.page.goto(href3!);
    await ready(member.page);
    await member.page.getByTestId('decision-approve').check({ force: true });
    await member.page.getByTestId('decision-submit').click();
    await expect(member.page.getByTestId('request-status')).toHaveText('Approved', {
      timeout: 20_000,
    });
    expect(
      psql(`SELECT sum(planned)::text FROM budget_lines WHERE project_id = ${q(projectId)}`),
    ).toBe('0.30');
    await member.context.close();
    await owner.context.close();
  });

  test('budget shows planned, actual and variance exactly', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, 'budget');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Budget');
    await expect(page.getByTestId('kpi-planned')).toHaveText('$0.30');
    await expect(page.getByTestId('kpi-actual')).toHaveText('$0.00');
    await expect(page.getByTestId('kpi-variance')).toHaveText('$0.30');
    await expect(page.getByTestId('budget-row')).toHaveCount(2);

    const logExpense = async (name: string, amount: string) => {
      await page
        .getByTestId('budget-row')
        .filter({ hasText: name })
        .getByTestId('log-expense')
        .click();
      const dialog = page.getByRole('dialog');
      await dialog.getByTestId('expense-amount').fill(amount);
      await dialog.getByTestId('save-expense').click();
      await expect(dialog).toHaveCount(0);
    };
    // 0.30 - 0.10 is 0.19999999999999998 in floating point; the page must say 0.20.
    await logExpense(`Guest checkout ${MARK}`, '0.10');
    await expect(page.getByTestId('kpi-actual')).toHaveText('$0.10');
    await expect(page.getByTestId('kpi-variance')).toHaveText('$0.20');

    // 0.1 + 0.2 spent on the second line: exact 0.30 in total, variance exactly zero.
    await logExpense(`Analytics ${MARK}`, '0.20');
    await expect(page.getByTestId('kpi-actual')).toHaveText('$0.30');
    await expect(page.getByTestId('kpi-variance')).toHaveText('$0.00');
    await expect(page.getByTestId('kpi-utilization')).toHaveText('100%');

    // One more cent over: negative variance, flagged.
    await logExpense(`Analytics ${MARK}`, '0.01');
    await expect(page.getByTestId('kpi-variance')).toHaveText('-$0.01');
    await expect(page.getByTestId('budget-status')).toHaveText('Over budget');
    await expect(
      page
        .getByTestId('budget-row')
        .filter({ hasText: `Analytics ${MARK}` })
        .getByTestId('line-variance'),
    ).toHaveText('-$0.01');
    expect(
      psql(`SELECT sum(amount)::text FROM budget_expenses WHERE project_id = ${q(projectId)}`),
    ).toBe('0.31');

    // Too many decimals are refused before anything is sent.
    await page.getByTestId('budget-row').first().getByTestId('log-expense').click();
    await page.getByTestId('expense-amount').fill('0.105');
    await page.getByTestId('save-expense').click();
    await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
    await page.keyboard.press('Escape');

    // A manual line, and the alert threshold.
    await page.getByTestId('new-budget-line').click();
    await page.getByRole('dialog').getByLabel(/^Name/).fill('Hosting');
    await page
      .getByRole('dialog')
      .getByLabel(/^Planned amount/)
      .fill('1250.50');
    await page.getByTestId('save-line').click();
    await expect(page.getByTestId('kpi-planned')).toHaveText('$1,250.80');
    await choose(page.getByTestId('threshold'), '0.9000');
    await expect
      .poll(() =>
        psql(
          `SELECT alert_threshold::text FROM project_budget_settings WHERE project_id = ${q(projectId)}`,
        ),
      )
      .toBe('0.9000');
    await context.close();
  });

  test('without an approval template the page explains it and links to the templates', async ({
    browser,
  }) => {
    psql(
      `UPDATE approval_templates SET archived_at = now() WHERE resource_type = 'change_request' AND archived_at IS NULL AND organization_id = (SELECT organization_id FROM projects WHERE id = ${q(projectId)})`,
    );
    const { context, page } = await session(browser, OWNER);
    await open(page, 'risks');
    await page.getByTestId('new-change-request').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(/^Title/).fill(`No template ${MARK}`);
    await dialog.getByTestId('save-cr-submit').click();
    await expect(dialog.getByTestId('cr-not-configured')).toBeVisible();
    await expect(dialog.getByTestId('cr-templates-link')).toHaveAttribute(
      'href',
      '/approvals/templates',
    );
    await dialog.getByTestId('save-cr-draft').click(); // a draft can still be saved
    await expect(dialog).toHaveCount(0);
    const card = page.getByTestId('cr-card').filter({ hasText: `No template ${MARK}` });
    await expect(card).toHaveAttribute('data-status', 'draft');
    await card.getByTestId('submit-cr').click();
    await expect(page.getByTestId('cr-not-configured')).toBeVisible();
    psql(
      `UPDATE approval_templates SET archived_at = NULL WHERE resource_type = 'change_request' AND archived_at IS NOT NULL AND organization_id = (SELECT organization_id FROM projects WHERE id = ${q(projectId)})`,
    );
    await card.getByTestId('submit-cr').click();
    await expect(card).toHaveAttribute('data-status', 'pending');
    await card.getByTestId('withdraw-cr').click();
    await expect(card).toHaveAttribute('data-status', 'cancelled');
    await context.close();
  });
});

test.describe('Permissions', () => {
  test('an executive reads the budget but cannot change it; an employee has no budget page', async ({
    browser,
  }) => {
    const exec = await session(browser, MEMBER);
    await open(exec.page, 'budget');
    await expect(exec.page.getByTestId('kpi-planned')).toBeVisible();
    await expect(exec.page.getByTestId('log-expense')).toHaveCount(0);
    await expect(exec.page.getByTestId('new-budget-line')).toHaveCount(0);
    await open(exec.page, 'risks');
    await expect(exec.page.getByTestId('new-risk')).toHaveCount(0);
    await expect(exec.page.getByTestId('new-change-request')).toHaveCount(0);
    await open(exec.page, 'backlog');
    await expect(exec.page.getByTestId('drag-handle')).toHaveCount(0);
    await exec.context.close();

    setRole(MEMBER, 'executive', false);
    const emp = await session(browser, MEMBER);
    await open(emp.page, 'budget');
    await expect(emp.page.getByTestId('budget')).toHaveCount(0);
    await expect(emp.page.getByTestId('kpi-planned')).toHaveCount(0);
    await open(emp.page, 'risks'); // can read the register, not change it
    await expect(emp.page.getByTestId('risks')).toBeVisible();
    await expect(emp.page.getByTestId('new-risk')).toHaveCount(0);
    await emp.context.close();
    setRole(MEMBER, 'executive', true);
  });
});

test.describe('Arabic, mobile and accessibility', () => {
  const headings: Record<string, string> = {
    sprints: 'السبرنتات',
    backlog: 'المتأخرات',
    risks: 'المخاطر',
    budget: 'الميزانية',
  };

  test('Arabic renders right-to-left and every page fits a phone screen', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER, 'ar');
    for (const [section, title] of Object.entries(headings)) {
      await open(page, section);
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText(title);
      await noOverflow(page);
      await page.setViewportSize({ width: 390, height: 800 });
      await page.reload();
      await ready(page);
      await noOverflow(page);
      await page.setViewportSize({ width: 1280, height: 900 });
    }
    // exact money in Arabic digits: 1250.80 planned - 0.31 spent = 1250.49
    await open(page, 'budget');
    await expect(page.getByTestId('kpi-variance')).toContainText('١٬٢٥٠٫٤٩');
    await context.close();
  });

  for (const locale of ['en', 'ar'] as const) {
    for (const width of [1280, 390]) {
      test(`no serious accessibility violations: ${locale} at ${width}px`, async ({ browser }) => {
        const { context, page } = await session(browser, OWNER, locale);
        await page.setViewportSize({ width, height: 900 });
        for (const section of Object.keys(headings)) {
          await open(page, section);
          await settled(page);
          await settleAnimations(page);
          const results = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
            .include('main')
            .analyze();
          const bad = results.violations.filter(
            (v) => v.impact === 'serious' || v.impact === 'critical',
          );
          expect(
            bad.map(
              (v) =>
                `${v.id}: ${v.nodes
                  .map(
                    (n) =>
                      `${n.target.join(' ')} ${JSON.stringify(n.any[0]?.data ?? {}).slice(0, 160)}`,
                  )
                  .join(' | ')}`,
            ),
            `${section} ${locale} ${width}px`,
          ).toEqual([]);
        }
        await context.close();
      });
    }
  }

  test('the modals have no serious violations either', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    for (const [section, trigger] of [
      ['sprints', 'new-sprint'],
      ['risks', 'new-risk'],
      ['risks', 'new-change-request'],
      ['budget', 'new-budget-line'],
    ] as const) {
      await open(page, section);
      await page.getByTestId(trigger).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await settled(page);
      await settleAnimations(page);
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .include('[role=dialog]')
        .analyze();
      const bad = results.violations.filter(
        (v) => v.impact === 'serious' || v.impact === 'critical',
      );
      expect(
        bad.map((v) => v.id),
        `${trigger}`,
      ).toEqual([]);
      await page.keyboard.press('Escape');
    }
    await context.close();
  });
});

test.describe('Archived project', () => {
  test('planning data becomes read-only in the UI and in the database', async ({ browser }) => {
    psql(`UPDATE projects SET status = 'archived', archived_at = now() WHERE id = ${q(projectId)}`);
    const { context, page } = await session(browser, OWNER);
    await open(page, 'backlog');
    await expect(page.getByTestId('readonly-banner')).toBeVisible();
    await expect(page.getByTestId('drag-handle')).toHaveCount(0);
    await open(page, 'sprints');
    await expect(page.getByTestId('new-sprint')).toHaveCount(0);
    await expect(page.getByTestId('start-sprint')).toHaveCount(0);
    await open(page, 'risks');
    await expect(page.getByTestId('readonly-banner')).toBeVisible();
    await expect(page.getByTestId('new-risk')).toHaveCount(0);
    await expect(page.getByTestId('new-change-request')).toHaveCount(0);
    await open(page, 'budget');
    await expect(page.getByTestId('readonly-banner')).toBeVisible();
    await expect(page.getByTestId('log-expense')).toHaveCount(0);

    // The database refuses writes even for a superuser session (trigger).
    for (const statement of [
      `UPDATE sprints SET name = 'x' WHERE project_id = ${q(projectId)}`,
      `UPDATE risks SET title = 'x' WHERE project_id = ${q(projectId)}`,
      `UPDATE budget_lines SET name = 'x' WHERE project_id = ${q(projectId)}`,
    ]) {
      expect(() => psql(statement), statement).toThrow();
    }
    await context.close();
  });
});
