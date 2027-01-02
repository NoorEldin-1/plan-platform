import { execFileSync } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
import { settleAnimations } from '../axe-settle';
import {
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import { test } from '../fixtures';
import { ready, seedPrefs } from '../shell/helpers';
import { choose, expectChosen, pickDate } from '../ui-controls';

/**
 * Project views (task 2.5): board, list and calendar with URL filters and saved views, against the REAL stack:
 * Keycloak sign-in, web server actions, the API (state machine, RLS) and Postgres. Fixtures are inserted with SQL
 * like the other auth specs; every move and every saved view goes through the real UI and API.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const OTHER_ORG_OWNER = 'ownerB@orgb.test';
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const PROJECT_CODE = `V${MARK}`;
const uuid0 = '00000000-0000-4000-8000-000000000000';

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
let ownerMembership = '';
let memberMembership = '';
const ids: Record<number, string> = {};
const code = (n: number) => `${PROJECT_CODE}-${n}`;
const statusOf = (n: number): string => psql(`SELECT status FROM tasks WHERE id = ${q(ids[n]!)}`);
const versionOf = (n: number): number =>
  Number(psql(`SELECT version FROM tasks WHERE id = ${q(ids[n]!)}`));

const membershipOf = (email: string): string =>
  psql(
    `SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(email)}) LIMIT 1`,
  );

interface Fixture {
  title: string;
  status: string;
  priority: string;
  due: string | null;
  tags: string[];
  assignee: string | null;
}

/** Inserts a task the way the API would (counter + row); returns its id. */
function insertTask(f: Fixture): string {
  const tags = `ARRAY[${f.tags.map(q).join(',')}]::text[]`;
  const id = psql(`
    WITH c AS (
      INSERT INTO project_task_counters (organization_id, project_id, last_number)
      SELECT organization_id, id, 1 FROM projects WHERE id = ${q(projectId)}
      ON CONFLICT (organization_id, project_id) DO UPDATE SET last_number = project_task_counters.last_number + 1
      RETURNING organization_id, project_id, last_number
    )
    INSERT INTO tasks (organization_id, project_id, number, code, title, status, priority, created_by_membership_id, due_date, tags)
    SELECT c.organization_id, c.project_id, c.last_number, ${q(PROJECT_CODE)} || '-' || c.last_number, ${q(f.title)},
           ${q(f.status)}::task_status, ${q(f.priority)}::task_priority, ${q(ownerMembership)}, ${f.due ? q(f.due) : 'NULL'}, ${tags} FROM c
    RETURNING id`).split('\n')[0]!;
  if (f.assignee) {
    psql(`INSERT INTO task_assignees (organization_id, project_id, task_id, membership_id)
          SELECT organization_id, project_id, id, ${q(f.assignee)}::uuid FROM tasks WHERE id = ${q(id)}`);
  }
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
  // The sign-in page is driven by its English labels; the requested language applies afterwards.
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await signIn(page, email);
  if (locale !== 'en') await seedPrefs(context, BASE, { locale });
  return { context, page };
}

type Kind = 'board' | 'list' | 'calendar';
async function open(page: Page, kind: Kind, query = '', id = projectId): Promise<void> {
  await page.goto(`/projects/${id}/${kind}${query ? `?${query}` : ''}`);
  await ready(page);
}

const noOverflow = async (page: Page): Promise<void> => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
};

/** Finite animations (page transitions, dialog and toast entrances) must be over before axe reads colours. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

const card = (page: Page, n: number): Locator =>
  page.locator(`[data-testid="board-card"][data-code="${code(n)}"]`);
const column = (page: Page, status: string): Locator =>
  page.locator(`[data-testid="board-column"][data-status="${status}"]`);
const live = (page: Page): Locator => page.getByTestId('board-live');
const rowCodes = async (page: Page): Promise<string[]> =>
  (
    await page
      .getByTestId('list-row')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-code')!))
  ).sort();
/** The list renders from the URL a moment after it changes: poll instead of reading once. */
const expectRows = (page: Page, expected: string[]) =>
  expect.poll(() => rowCodes(page)).toEqual(expected);
const saveDialogButton = (page: Page, name: string): Locator =>
  page.getByRole('dialog').getByRole('button', { name, exact: true });

/** Moves the pointer like a person: down on the card, a first nudge to start the drag, then to the target. */
async function dragTo(page: Page, from: Locator, to: Locator, release = true): Promise<void> {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  const x = a.x + a.width - 10;
  const y = a.y + a.height - 8;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 12, y + 12, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + 140, { steps: 14 });
  if (release) await page.mouse.up();
}

test.beforeAll(() => {
  ownerMembership = membershipOf(OWNER);
  memberMembership = membershipOf(MEMBER);
  projectId = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id)
    SELECT organization_id, ${q(PROJECT_CODE)}, 'Views E2E ${MARK}', id, '2026-12-01', '2027-06-30', 'active', 'members', id
      FROM memberships WHERE id = ${q(ownerMembership)}
    RETURNING id`).split('\n')[0]!;
  psql(`
    INSERT INTO project_members (organization_id, project_id, membership_id, role)
    SELECT organization_id, ${q(projectId)}::uuid, id, 'manager'::project_member_role FROM memberships WHERE id = ${q(ownerMembership)}
    UNION ALL SELECT organization_id, ${q(projectId)}::uuid, id, 'contributor'::project_member_role FROM memberships WHERE id = ${q(memberMembership)}`);
  ids[1] = insertTask({
    title: 'Design homepage',
    status: 'todo',
    priority: 'normal',
    due: '2026-12-30',
    tags: ['ux'],
    assignee: ownerMembership,
  });
  ids[2] = insertTask({
    title: 'Write copy',
    status: 'todo',
    priority: 'high',
    due: '2026-12-20',
    tags: ['content'],
    assignee: memberMembership,
  });
  ids[3] = insertTask({
    title: 'Fix login',
    status: 'in_progress',
    priority: 'urgent',
    due: '2026-12-05',
    tags: [],
    assignee: null,
  });
  ids[4] = insertTask({
    title: 'Own review work',
    status: 'in_review',
    priority: 'normal',
    due: null,
    tags: [],
    assignee: ownerMembership,
  });
  ids[5] = insertTask({
    title: 'Backlog idea',
    status: 'backlog',
    priority: 'low',
    due: null,
    tags: ['ux'],
    assignee: null,
  });
  ids[6] = insertTask({
    title: 'Done thing',
    status: 'completed',
    priority: 'normal',
    due: '2026-12-02',
    tags: [],
    assignee: null,
  });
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

test.describe('Project views with a real Keycloak session', () => {
  test('the board shows every status column with its cards and the project sub-navigation', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, 'board');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Work');
    await expect(page.getByTestId('board-column')).toHaveCount(10);
    await expect(column(page, 'todo').getByTestId('board-card')).toHaveCount(2);
    await expect(column(page, 'in_progress')).toContainText('Fix login');
    await expect(column(page, 'completed')).toContainText('Done thing');
    await expect(column(page, 'todo').getByTestId('column-count')).toHaveText('2');
    await expect(
      page.getByTestId('project-subnav').getByRole('link', { name: 'Work' }),
    ).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('view-board')).toHaveAttribute('aria-current', 'page');
    // the overdue date is flagged for assistive tech as well
    await expect(card(page, 3)).toContainText('overdue');
    await page.getByTestId('hide-empty').click();
    await expect(page.getByTestId('board-column')).toHaveCount(5);
    await context.close();
  });

  test('dragging a card to a legal column moves it through the transition API', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await page.setViewportSize({ width: 3300, height: 1000 });
    await open(page, 'board');
    const before = versionOf(1);
    await dragTo(page, card(page, 1), column(page, 'in_progress'));
    await expect(live(page)).toHaveText(`${code(1)} moved to In Progress`);
    await expect(column(page, 'in_progress').getByTestId('board-card')).toHaveCount(2);
    expect(statusOf(1)).toBe('in_progress');
    expect(versionOf(1)).toBeGreaterThan(before);
    // the same history row the task page writes: the move went through the state machine
    expect(
      psql(
        `SELECT action || ':' || to_status FROM task_status_history WHERE task_id = ${q(ids[1]!)} ORDER BY seq DESC LIMIT 1`,
      ),
    ).toBe('start:in_progress');
    await page.reload();
    await ready(page);
    await expect(column(page, 'in_progress')).toContainText('Design homepage');
    // back to To Do for the next tests
    psql(`UPDATE tasks SET status = 'todo' WHERE id = ${q(ids[1]!)}`);
    await context.close();
  });

  test('a column the caller may not move to is marked while dragging and a drop there changes nothing', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await page.setViewportSize({ width: 3300, height: 1000 });
    await open(page, 'board');
    const before = versionOf(1);
    await dragTo(page, card(page, 1), column(page, 'completed'), false);
    await expect(column(page, 'completed')).toHaveAttribute('data-drop-state', 'refused');
    await expect(column(page, 'in_progress')).toHaveAttribute('data-drop-state', 'allowed');
    await page.mouse.up();
    await expect(live(page)).toContainText('You cannot move this task from To Do to Completed');
    expect(statusOf(1)).toBe('todo');
    expect(versionOf(1)).toBe(before);
    await expect(column(page, 'todo').getByTestId('board-card')).toHaveCount(2);
    await context.close();
  });

  test('keyboard: M opens the move menu, refused targets say why, a reason is asked for and announced', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, 'board');
    await card(page, 2).focus();
    await page.keyboard.press('m');
    const dialog = page.getByTestId('move-dialog');
    await expect(dialog).toBeVisible();
    const refused = dialog.getByTestId('move-to-completed');
    await expect(refused).toHaveAttribute('aria-disabled', 'true');
    await expect(dialog).toContainText('You cannot move this task from To Do to Completed');
    await expect(dialog.getByTestId('move-to-in_progress')).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await expect(dialog.getByTestId('move-to-blocked')).toContainText('Asks for a reason');
    await refused.focus();
    await page.keyboard.press('Enter');
    await expect(live(page)).toContainText(`${code(2)}: You cannot move this task`);
    expect(statusOf(2)).toBe('todo');

    await dialog.getByTestId('move-to-blocked').click();
    await page.getByTestId('move-reason').fill('Waiting for the copywriter brief');
    await page.getByRole('button', { name: 'Move task' }).click();
    await expect(live(page)).toHaveText(`${code(2)} moved to Blocked`);
    expect(statusOf(2)).toBe('blocked');
    expect(
      psql(
        `SELECT reason FROM task_status_history WHERE task_id = ${q(ids[2]!)} ORDER BY seq DESC LIMIT 1`,
      ),
    ).toBe('Waiting for the copywriter brief');
    // focus returns to the moved card
    await expect(card(page, 2)).toBeFocused();
    psql(`UPDATE tasks SET status = 'todo' WHERE id = ${q(ids[2]!)}`);
    await context.close();
  });

  test('keyboard: Shift+Arrow steps between columns, a refused step is announced and nothing is sent', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, 'board');
    await card(page, 2).focus();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(live(page)).toHaveText(`${code(2)} moved to In Progress`);
    expect(statusOf(2)).toBe('in_progress');
    await expect(card(page, 2)).toBeFocused();
    await page.keyboard.press('Shift+ArrowLeft'); // in progress -> to do is not a legal move
    await expect(live(page)).toContainText('You cannot move this task from In Progress to To Do');
    expect(statusOf(2)).toBe('in_progress');
    psql(`UPDATE tasks SET status = 'todo' WHERE id = ${q(ids[2]!)}`);
    await context.close();
  });

  test('the owner hands in work they did themselves and completes it in one move', async ({
    browser,
  }) => {
    psql(`UPDATE tasks SET status = 'in_progress' WHERE id = ${q(ids[4]!)}`);
    const { context, page } = await session(browser, OWNER);
    await open(page, 'board');
    await card(page, 4).focus();
    await page.keyboard.press('m');
    const dialog = page.getByTestId('move-dialog');
    await dialog.getByTestId('move-to-submitted').click();
    await page.getByTestId('move-reason').fill('Done');
    await page.getByRole('button', { name: 'Submit for review', exact: true }).click();
    await expect(live(page)).toHaveText(`${code(4)} moved to Submitted`);
    await expect(card(page, 4)).toBeFocused();
    await page.keyboard.press('m');
    await dialog.getByTestId('move-to-completed').click();
    await expect(live(page)).toHaveText(`${code(4)} moved to Completed`);
    expect(statusOf(4)).toBe('completed');
    psql(`UPDATE tasks SET status = 'in_review', completed_at = NULL WHERE id = ${q(ids[4]!)}`);
    await context.close();
  });

  test('a stale version is refused by the API: the move is rolled back and the board refreshes', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, 'board');
    await card(page, 5).focus();
    await page.keyboard.press('m');
    const dialog = page.getByTestId('move-dialog');
    await expect(dialog.getByTestId('move-to-todo')).not.toHaveAttribute('aria-disabled', 'true');
    // someone else edits the task after the menu loaded the allowed moves
    psql(`UPDATE tasks SET version = version + 1, priority = 'low' WHERE id = ${q(ids[5]!)}`);
    await dialog.getByTestId('move-to-todo').click();
    await expect(live(page)).toContainText('Someone changed the task');
    expect(statusOf(5)).toBe('backlog');
    await expect(column(page, 'backlog')).toContainText('Backlog idea');
    // the refreshed board carries the new version, so the same move now works
    await card(page, 5).focus();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(live(page)).toHaveText(`${code(5)} moved to To Do`);
    expect(statusOf(5)).toBe('todo');
    psql(`UPDATE tasks SET status = 'backlog' WHERE id = ${q(ids[5]!)}`);
    await context.close();
  });

  test('a member who does not own the task sees the board but every move is refused', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, MEMBER);
    await open(page, 'board');
    await expect(column(page, 'todo').getByTestId('board-card')).toHaveCount(2);
    // the member is assigned to task 2 only: a participant-only grant never reaches the others
    await card(page, 1).focus();
    await page.keyboard.press('m');
    const dialog = page.getByTestId('move-dialog');
    await expect(dialog.getByTestId('move-to-in_progress')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await dialog.getByTestId('move-to-in_progress').focus();
    await page.keyboard.press('Enter');
    await expect(live(page)).toContainText('You cannot move this task from To Do to In Progress');
    expect(statusOf(1)).toBe('todo');
    // sharing a view needs project.update: the member's save dialog has no share option
    await open(page, 'board', 'priority=high');
    await page.getByTestId('save-view').click();
    await expect(page.getByTestId('saved-view-name')).toBeVisible();
    await expect(page.getByTestId('saved-view-shared')).toHaveCount(0);
    await context.close();
  });

  test('filters live in the URL: they survive a reload and travel between board, list and calendar', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, 'list');
    await expect(page.getByTestId('filter-count')).toHaveText('6 of 6 tasks');

    await choose(page.getByTestId('filter-status'), 'todo');
    await expect(page).toHaveURL(/status=todo/);
    await expectRows(page, [code(1), code(2)]);
    await choose(page.getByTestId('filter-priority'), 'high');
    await expect(page).toHaveURL(/priority=high/);
    await expectRows(page, [code(2)]);
    await expect(page.getByTestId('filter-count')).toHaveText('1 of 6 tasks');

    await page.reload();
    await ready(page);
    await expectChosen(page.getByTestId('filter-status'), 'todo');
    await expectChosen(page.getByTestId('filter-priority'), 'high');
    await expectRows(page, [code(2)]);

    const nav = page.getByTestId('work-views');
    await nav.getByRole('link', { name: 'Board' }).click();
    await expect(page).toHaveURL(/\/board\?.*status=todo/);
    await expect(page.getByTestId('board-card')).toHaveCount(1);
    await page.getByTestId('view-calendar').click();
    await expect(page).toHaveURL(/\/calendar\?.*priority=high/);
    await expectChosen(page.getByTestId('filter-priority'), 'high');

    await page.getByTestId('filter-clear').click();
    await expect(page).toHaveURL(/\/calendar(\?month=[\d-]+)?$/);
    await context.close();
  });

  test('assignee, label, due range, search and overdue filters each narrow the list', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, 'list');
    await choose(page.getByTestId('filter-assignee'), 'me');
    await expect(page).toHaveURL(/assignee=me/);
    await expectRows(page, [code(1), code(4)]);
    await choose(page.getByTestId('filter-assignee'), 'none');
    await expect(page).toHaveURL(/assignee=none/);
    await expectRows(page, [code(3), code(5), code(6)]);
    await choose(page.getByTestId('filter-assignee'), memberMembership);
    await expect(page).toHaveURL(new RegExp(`assignee=${memberMembership}`));
    await expectRows(page, [code(2)]);
    await page.getByTestId('filter-clear').click();
    await expect(page).not.toHaveURL(/assignee=/);

    await choose(page.getByTestId('filter-label'), 'ux');
    await expect(page).toHaveURL(/label=ux/);
    await expectRows(page, [code(1), code(5)]);
    await page.getByTestId('filter-clear').click();
    await expect(page).not.toHaveURL(/label=/);

    await pickDate(page.getByTestId('filter-from'), '2026-12-29');
    await expect(page).toHaveURL(/from=2026-12-29/);
    await pickDate(page.getByTestId('filter-to'), '2026-12-31');
    await expect(page).toHaveURL(/to=2026-12-31/);
    await expectRows(page, [code(1)]);
    await page.getByTestId('filter-clear').click();
    await expect(page).not.toHaveURL(/from=/);

    await page.getByTestId('filter-q').fill('login');
    await expect(page).toHaveURL(/q=login/);
    await expectRows(page, [code(3)]);
    await page.getByTestId('filter-clear').click();
    await expect(page).not.toHaveURL(/q=/);

    await page.getByTestId('filter-overdue').click();
    await expect(page).toHaveURL(/overdue=1/);
    // Overdue depends on the day the suite runs: open tasks (1 to 3; 6 is completed) whose due day is before today.
    const today = new Date().toISOString().slice(0, 10);
    const dues: [number, string][] = [
      [1, '2026-12-30'],
      [2, '2026-12-20'],
      [3, '2026-12-05'],
    ];
    await expectRows(
      page,
      dues.filter(([, due]) => due < today).map(([n]) => code(n)),
    );
    await context.close();
  });

  test('the list groups by status, assignee or priority and keeps the grouping in the URL', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, 'list');
    await expect(page.getByTestId('list-group-body')).toHaveCount(5);
    await choose(page.getByTestId('list-group'), 'priority');
    await expect(page).toHaveURL(/group=priority/);
    await expect(page.locator('.pj-ghead b')).toHaveText(['Urgent', 'High', 'Normal', 'Low']);
    await page.reload();
    await ready(page);
    await expectChosen(page.getByTestId('list-group'), 'priority');
    await choose(page.getByTestId('list-group'), 'none');
    await expect(page.locator('.pj-ghead')).toHaveCount(0);
    await expect(page.getByTestId('list-row')).toHaveCount(6);
    await context.close();
  });

  test('the calendar puts tasks on their due day, pages by month and lists undated work', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, 'calendar', 'month=2026-12');
    await expect(page.getByTestId('cal-month')).toHaveText('December 2026');
    const day = page.locator('[data-testid="cal-day"][data-date="2026-12-30"]');
    await expect(day.getByTestId('cal-task')).toHaveAttribute('data-code', code(1));
    await expect(day).toHaveAttribute('aria-label', /December 30, 2026, 1 task/);
    await expect(page.getByTestId('cal-summary')).toContainText('4 tasks due this month');
    await expect(page.getByTestId('cal-unscheduled')).toContainText('Own review work');
    await expect(page.getByTestId('cal-unscheduled')).toContainText('Backlog idea');
    await page.getByTestId('cal-next').click();
    await expect(page).toHaveURL(/month=2027-01/);
    await expect(page.getByTestId('cal-month')).toHaveText('January 2027');
    await expect(page.getByTestId('cal-summary')).toContainText('0 tasks due this month');
    await page.getByTestId('cal-prev').click();
    await expect(page.getByTestId('cal-month')).toHaveText('December 2026');
    await page.getByTestId('cal-prev').click();
    await expect(page.getByTestId('cal-month')).toHaveText('November 2026');
    await page.getByTestId('cal-today').click();
    await expect(page.getByTestId('cal-month')).toHaveText(
      new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    );
    // a pill opens its task
    await open(page, 'calendar', 'month=2026-12');
    await page.locator('[data-testid="cal-task"]').first().click();
    await expect(page).toHaveURL(/\/tasks\//);
    await context.close();
  });

  test('a day with many tasks folds into "+N more" that expands in place', async ({ browser }) => {
    for (let i = 0; i < 4; i++) {
      insertTask({
        title: `Crowded ${i}`,
        status: 'todo',
        priority: 'low',
        due: '2026-12-28',
        tags: [],
        assignee: null,
      });
    }
    const { context, page } = await session(browser, OWNER);
    await open(page, 'calendar', 'month=2026-12');
    const day = page.locator('[data-testid="cal-day"][data-date="2026-12-28"]');
    await expect(day.getByTestId('cal-task')).toHaveCount(3);
    await day.getByTestId('cal-more').click();
    await expect(day.getByTestId('cal-task')).toHaveCount(4);
    await expect(day.getByTestId('cal-more')).toHaveAttribute('aria-expanded', 'true');
    await context.close();
    psql(
      `UPDATE tasks SET deleted_at = now() WHERE project_id = ${q(projectId)} AND title LIKE 'Crowded %'`,
    );
  });

  test('saved views: save, share, reuse from another view, member sees shared only, delete', async ({
    browser,
  }) => {
    const owner = await session(browser, OWNER);
    const page = owner.page;
    await open(page, 'list', 'priority=high');
    await page.getByTestId('save-view').click();
    await page.getByTestId('saved-view-name').fill('High priority');
    await page.getByText('Share with everyone on this project').click();
    await expect(page.getByTestId('saved-view-shared')).toBeChecked();
    await saveDialogButton(page, 'Save').click();
    const chip = page.getByTestId('saved-view').filter({ hasText: 'High priority' });
    await expect(chip).toBeVisible();
    // a duplicate name is refused
    await page.getByTestId('save-view').click();
    await page.getByTestId('saved-view-name').fill('High priority');
    await saveDialogButton(page, 'Save').click();
    await expect(page.getByRole('dialog')).toContainText('You already have a view with that name');
    await page.keyboard.press('Escape');
    expect(
      psql(
        `SELECT count(*) FROM saved_views WHERE project_id = ${q(projectId)} AND name = 'High priority'`,
      ),
    ).toBe('1');

    // a personal board view with a different filter
    await open(page, 'board', 'status=todo');
    await page.getByTestId('save-view').click();
    await page.getByTestId('saved-view-name').fill('Owner todo');
    await saveDialogButton(page, 'Save').click();
    await expect(page.getByTestId('saved-view').filter({ hasText: 'Owner todo' })).toBeVisible();

    // reuse: from the calendar with no filters, the chip restores its route and filters
    await open(page, 'calendar');
    await page
      .getByTestId('saved-view')
      .filter({ hasText: 'High priority' })
      .getByRole('link')
      .click();
    await expect(page).toHaveURL(/\/list\?priority=high/);
    await expect(
      page.getByTestId('saved-view').filter({ hasText: 'High priority' }).getByRole('link'),
    ).toHaveAttribute('aria-current', 'true');
    await expectRows(page, [code(2)]);
    await owner.context.close();

    // the member sees the shared view, not the owner's personal one, and cannot delete it
    const member = await session(browser, MEMBER);
    await open(member.page, 'list');
    const shared = member.page.getByTestId('saved-view').filter({ hasText: 'High priority' });
    await expect(shared).toBeVisible();
    await expect(shared).toContainText('Owner A');
    await expect(
      member.page.getByTestId('saved-view').filter({ hasText: 'Owner todo' }),
    ).toHaveCount(0);
    await expect(shared.getByTestId('saved-view-delete')).toHaveCount(0);
    await member.context.close();

    // the owner deletes both
    const again = await session(browser, OWNER);
    await open(again.page, 'list');
    for (const name of ['High priority', 'Owner todo']) {
      await again.page.getByRole('button', { name: `Delete view ${name}` }).click();
      await saveDialogButton(again.page, 'Delete view').click();
      await expect(again.page.getByTestId('saved-view').filter({ hasText: name })).toHaveCount(0);
    }
    expect(psql(`SELECT count(*) FROM saved_views WHERE project_id = ${q(projectId)}`)).toBe('0');
    await again.context.close();
  });

  test('another organization and unknown ids get "not found", never data', async ({ browser }) => {
    const { context, page } = await session(browser, OTHER_ORG_OWNER);
    for (const kind of ['board', 'list', 'calendar'] as const) {
      await open(page, kind);
      await expect(page.getByText('Project not found')).toBeVisible();
      await expect(page.getByTestId('board-card')).toHaveCount(0);
      await open(page, kind, '', uuid0);
      await expect(page.getByText('Project not found')).toBeVisible();
    }
    await context.close();
  });

  test('Arabic renders right-to-left on every view, Shift+ArrowLeft steps forward, and a phone fits', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER, 'ar');
    await open(page, 'board');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('العمل');
    // in RTL the next column lies to the left, so Shift+ArrowLeft moves the card forward
    await card(page, 2).focus();
    await page.keyboard.press('Shift+ArrowLeft');
    await expect.poll(() => statusOf(2)).toBe('in_progress');
    await expect(live(page)).toContainText(code(2));
    psql(`UPDATE tasks SET status = 'todo' WHERE id = ${q(ids[2]!)}`);
    await noOverflow(page);

    await open(page, 'list');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('العمل');
    await open(page, 'calendar', 'month=2026-12');
    await expect(page.getByTestId('cal-month')).toContainText('ديسمبر');

    await page.setViewportSize({ width: 390, height: 800 });
    for (const kind of ['board', 'list', 'calendar'] as const) {
      await open(page, kind, kind === 'calendar' ? 'month=2026-12' : '');
      await noOverflow(page);
    }
    await open(page, 'board');
    const scrolls = await page
      .getByTestId('board')
      .evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(scrolls).toBe(true); // the board scrolls inside its own box instead of widening the page
    await context.close();
  });

  // One test per language and width: each signs in once and checks the three views (the move dialog is open on the board).
  for (const locale of ['en', 'ar'] as const) {
    for (const width of [1280, 390]) {
      test(`no serious accessibility violations: board with move dialog, list, calendar (${locale}, ${width}px)`, async ({
        browser,
      }) => {
        const { context, page } = await session(browser, OWNER, locale);
        await page.setViewportSize({ width, height: 900 });
        for (const kind of ['board', 'list', 'calendar'] as const) {
          await open(page, kind, kind === 'calendar' ? 'month=2026-12' : '');
          if (kind === 'board') {
            await page.getByTestId('hide-empty').click();
            await card(page, 5).focus();
            await page.keyboard.press('m');
            await expect(page.getByTestId('move-to-todo')).toBeVisible();
          }
          await settle(page);
          await settleAnimations(page);
          const results = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
            .exclude('nextjs-portal')
            .analyze();
          const bad = results.violations.filter(
            (v) => v.impact === 'serious' || v.impact === 'critical',
          );
          expect(
            bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
            `${kind} ${locale} ${width}px`,
          ).toEqual([]);
        }
        await context.close();
      });
    }
  }

  test('an archived project makes the board read-only', async ({ browser }) => {
    psql(`UPDATE projects SET status = 'archived', archived_at = now() WHERE id = ${q(projectId)}`);
    const { context, page } = await session(browser, OWNER);
    await open(page, 'board');
    await expect(page.getByTestId('readonly-banner')).toBeVisible();
    await card(page, 2).focus();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(live(page)).toContainText('The project is archived, so tasks cannot be moved');
    expect(statusOf(2)).toBe('todo');
    await context.close();
  });
});
