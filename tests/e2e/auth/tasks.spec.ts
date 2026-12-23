import { execFileSync } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
import { settleAnimations } from '../axe-settle';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { ready, seedPrefs } from '../shell/helpers';
import { choose, pickDate } from '../ui-controls';

/**
 * Task detail (task 2.2) against the REAL stack: Keycloak sign-in, web server actions, API with RLS and the
 * database triggers, Postgres. Fixtures (a project and its tasks) are inserted with SQL like the other auth specs;
 * everything the tests then do (edits, subtasks, checklist, numbering) goes through the real API.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const OTHER_ORG_OWNER = 'ownerB@orgb.test';
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const PROJECT_CODE = `E${MARK}`;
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
let taskA = ''; // assigned to the member
let taskB = ''; // not assigned to the member

function membershipOf(email: string): string {
  return psql(
    `SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(email)}) LIMIT 1`,
  );
}

/** Inserts a task the way the API would (counter + row); returns its id. */
function insertTask(title: string, creator: string, assignee?: string): string {
  const id = psql(`
    WITH c AS (
      INSERT INTO project_task_counters (organization_id, project_id, last_number)
      SELECT organization_id, id, 1 FROM projects WHERE id = ${q(projectId)}
      ON CONFLICT (organization_id, project_id) DO UPDATE SET last_number = project_task_counters.last_number + 1
      RETURNING organization_id, project_id, last_number
    ), t AS (
      INSERT INTO tasks (organization_id, project_id, number, code, title, status, priority, created_by_membership_id, due_date)
      SELECT c.organization_id, c.project_id, c.last_number, ${q(PROJECT_CODE)} || '-' || c.last_number, ${q(title)},
             'todo', 'normal', ${q(creator)}, '2026-12-30' FROM c
      RETURNING id, organization_id, project_id
    ), a AS (
      INSERT INTO task_assignees (organization_id, project_id, task_id, membership_id)
      SELECT organization_id, project_id, id, ${q(assignee ?? creator)}::uuid FROM t WHERE ${assignee ? 'true' : 'false'}
    )
    SELECT id FROM t`);
  return id.split('\n')[0]!;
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

async function open(page: Page, id: string): Promise<void> {
  await page.goto(`/tasks/${id}`);
  await ready(page);
}

const noOverflow = async (page: Page): Promise<void> => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
};

test.beforeAll(() => {
  const owner = membershipOf(OWNER);
  const member = membershipOf(MEMBER);
  projectId = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id)
    SELECT organization_id, ${q(PROJECT_CODE)}, 'Tasks E2E ${MARK}', id, '2026-12-01', '2027-06-30', 'active', 'members', id
      FROM memberships WHERE id = ${q(owner)}
    RETURNING id`).split('\n')[0]!;
  psql(`
    INSERT INTO project_members (organization_id, project_id, membership_id, role)
    SELECT organization_id, ${q(projectId)}::uuid, id, 'manager'::project_member_role FROM memberships WHERE id = ${q(owner)}
    UNION ALL SELECT organization_id, ${q(projectId)}::uuid, id, 'contributor'::project_member_role FROM memberships WHERE id = ${q(member)}`);
  taskA = insertTask('Write the launch copy', owner, member);
  taskB = insertTask('Review the budget', owner);
});

test.afterAll(() => {
  try {
    // The audit trail and outbox keep their rows; the project data of this run is archived and left in place.
    psql(
      `UPDATE projects SET status = 'archived', archived_at = now() WHERE id = ${q(projectId)} AND status <> 'archived'`,
    );
  } catch {
    /* stack already down */
  }
});

test.describe('Task detail with a real Keycloak session', () => {
  test('the owner sees the task record and edits the title (version moves)', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, taskA);
    await expect(page.getByTestId('task-code')).toHaveText(`${PROJECT_CODE}-1`);
    await expect(page.getByTestId('task-title')).toContainText('Write the launch copy');
    await expect(page.getByTestId('task-status')).toContainText('To Do');
    await expect(page.getByTestId('task-priority')).toContainText('Normal');
    await expect(page.getByTestId('task-version')).toHaveText('v1');
    await expect(page.getByTestId('prop-assignees')).toBeVisible();

    await page.getByTestId('task-title-edit').click();
    await page.getByTestId('task-title-input').fill('Write the final launch copy');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('task-title')).toContainText('Write the final launch copy');
    await expect(page.getByTestId('task-version')).toHaveText('v2');
    expect(psql(`SELECT title || ':' || version FROM tasks WHERE id = ${q(taskA)}`)).toBe(
      'Write the final launch copy:2',
    );
    await context.close();
  });

  test('description, acceptance criteria and checklist work end to end', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, taskA);

    await page.getByTestId('description-input').fill('Landing page and email text.');
    await page.getByTestId('description-save').click();
    await expect(page.getByTestId('task-version')).toHaveText('v3');

    await page.getByTestId('criteria-add-input').fill('Reads well aloud');
    await page.getByTestId('criteria-add-submit').click();
    await expect(page.getByTestId('criteria-list')).toContainText('Reads well aloud');
    await expect(page.getByTestId('task-version')).toHaveText('v4');
    await page.getByTestId('criteria-list').getByRole('checkbox').click();
    await expect(page.getByTestId('criteria-list').getByRole('checkbox')).toBeChecked();

    // the checklist never moves the task version
    const versionBefore = await page.getByTestId('task-version').innerText();
    await page.getByTestId('checklist-add-input').fill('Proofread');
    await page.getByTestId('checklist-add-submit').click();
    await expect(page.getByTestId('checklist-list')).toContainText('Proofread');
    await page.getByTestId('checklist-list').getByRole('checkbox').click();
    await expect(page.getByTestId('checklist-count')).toHaveText('1/1');
    await expect(page.getByTestId('task-version')).toHaveText(versionBefore);
    await page.getByRole('button', { name: 'Remove Proofread' }).click();
    await expect(page.getByTestId('checklist-list')).not.toContainText('Proofread');
    await context.close();
  });

  test('subtasks get the next project code; the parent link and breadcrumb work', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, taskA);
    await page.getByTestId('subtask-add-input').fill('Draft headline options');
    await page.getByTestId('subtask-add-submit').click();
    const list = page.getByTestId('subtask-list');
    await expect(list).toContainText('Draft headline options');
    const link = list.getByRole('link', { name: /Draft headline options/ });
    await expect(link).toContainText(`${PROJECT_CODE}-3`); // tasks 1 and 2 exist already
    await link.click();
    await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]{36}$/);
    await ready(page);
    await expect(page.getByTestId('task-code')).toHaveText(`${PROJECT_CODE}-3`);
    await expect(page.locator('.crumbs')).toContainText(`${PROJECT_CODE}-1`);
    // a subtask cannot have subtasks of its own in the UI
    await expect(page.getByTestId('subtask-add-input')).toHaveCount(0);
    await context.close();
  });

  test('properties: priority, dates, estimate, tags and assignees', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, taskB);
    await page.getByTestId('props-edit').click();
    await choose(page.getByTestId('edit-priority'), 'urgent');
    await pickDate(page.getByTestId('edit-start'), '2026-12-15');
    await pickDate(page.getByTestId('edit-due'), '2026-12-18');
    await page.getByTestId('edit-estimate').fill('90');
    await page.getByTestId('edit-tags').fill('Finance, budget, finance');
    await page.getByTestId(`edit-assignee-${membershipOf(MEMBER)}`).check();
    await page.getByTestId('props-save').click();
    await expect(page.getByTestId('task-priority')).toContainText('Urgent');
    await expect(page.getByTestId('prop-tags')).toContainText('Finance');
    await expect(page.getByTestId('prop-tags')).toContainText('budget');
    await expect(page.getByTestId('prop-assignees')).toContainText('Member');
    expect(
      psql(
        `SELECT priority || ':' || due_date || ':' || estimate_minutes || ':' || cardinality(tags) FROM tasks WHERE id = ${q(taskB)}`,
      ),
    ).toBe('urgent:2026-12-18:90:2');
    // the new assignee was notified through the outbox
    expect(
      psql(
        `SELECT count(*) FROM outbox_events WHERE event_type = 'notification.requested' AND resource_id = ${q(taskB)}`,
      ),
    ).toBe('1');

    // a due date before the start date is refused without leaving the form
    await page.getByTestId('props-edit').click();
    await pickDate(page.getByTestId('edit-due'), '2026-12-01');
    await page.getByTestId('props-save').click();
    await expect(page.getByTestId('props-error')).toBeVisible();
    expect(psql(`SELECT due_date FROM tasks WHERE id = ${q(taskB)}`)).toBe('2026-12-18');
    await context.close();
  });

  test('a concurrent change shows the conflict banner, blocks actions and Refresh recovers', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page, taskB);
    const seen = (await page.getByTestId('task-version').innerText()).replace('v', '');
    psql(`UPDATE tasks SET title = 'Changed elsewhere' WHERE id = ${q(taskB)}`);
    await page.getByTestId('task-title-edit').click();
    await page.getByTestId('task-title-input').fill('My late edit');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const banner = page.getByTestId('stale-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(`v${seen}`);
    await expect(banner).toContainText(`v${Number(seen) + 1}`);
    await expect(page.getByTestId('task-title-edit')).toHaveCount(0);
    expect(psql(`SELECT title FROM tasks WHERE id = ${q(taskB)}`)).toBe('Changed elsewhere');
    await page.getByTestId('stale-refresh').click();
    await expect(banner).toHaveCount(0);
    await expect(page.getByTestId('task-title')).toContainText('Changed elsewhere');
    await expect(page.getByTestId('task-version')).toHaveText(`v${Number(seen) + 1}`);
    await context.close();
  });

  test('an employee edits the task they are assigned to, but only reads the others', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, MEMBER);
    await open(page, taskA);
    await expect(page.getByTestId('task-title-edit')).toBeVisible();
    await page.getByTestId('props-edit').click();
    await expect(page.getByTestId('edit-priority')).toBeVisible();
    // reassigning needs task.assign, which an employee does not hold
    await expect(page.locator('[data-testid^="edit-assignee-"]')).toHaveCount(0);

    // taskB: the member IS assigned now (previous test), so use a task the member has no part in
    const other = insertTask('Owner only planning', membershipOf(OWNER));
    await open(page, other);
    await expect(page.getByTestId('task-title')).toContainText('Owner only planning');
    await expect(page.getByTestId('task-title-edit')).toHaveCount(0);
    await expect(page.getByTestId('props-edit')).toHaveCount(0);
    await expect(page.getByTestId('checklist-add-input')).toHaveCount(0);
    await context.close();
  });

  test('the owner edits every detail in one form and deletes a task; an assignee is offered neither', async ({
    browser,
  }) => {
    const id = insertTask('Throwaway plan', membershipOf(OWNER), membershipOf(MEMBER));
    const member = await session(browser, MEMBER);
    await open(member.page, id);
    await expect(member.page.getByTestId('task-title')).toContainText('Throwaway plan');
    await expect(member.page.getByTestId('task-edit')).toHaveCount(0);
    await expect(member.page.getByTestId('task-delete')).toHaveCount(0);
    await member.context.close();

    const { context, page } = await session(browser, OWNER);
    await page.setViewportSize({ width: 390, height: 800 });
    await open(page, id);
    await page.getByTestId('task-edit').click();
    await page.getByTestId('task-edit-title').fill('Final plan');
    await page.getByTestId('task-edit-description').fill('All of it');
    await page.getByTestId('task-edit-estimate').fill('45');
    await noOverflow(page);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByTestId('task-title')).toContainText('Final plan');
    expect(
      psql(`SELECT description || ':' || estimate_minutes FROM tasks WHERE id = ${q(id)}`),
    ).toBe('All of it:45');

    await page.getByTestId('task-delete').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete task' }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/`));
    expect(psql(`SELECT deleted_at IS NOT NULL FROM tasks WHERE id = ${q(id)}`)).toMatch(/^t/);
    await context.close();
  });

  test('another organization cannot open the task; unknown ids are not found', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OTHER_ORG_OWNER);
    await open(page, taskA);
    await expect(page.getByText('Task not found')).toBeVisible();
    await expect(page.getByTestId('task-detail')).toHaveCount(0);
    await open(page, uuid0);
    await expect(page.getByText('Task not found')).toBeVisible();
    await page.goto('/tasks/not-a-uuid');
    await ready(page);
    await expect(page.getByText('Task not found')).toBeVisible();
    await context.close();
  });

  test('Arabic renders right-to-left with Arabic labels, on desktop and mobile, without overflow', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER, 'ar');
    await open(page, taskA);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByTestId('task-status')).toContainText('للتنفيذ');
    await expect(page.getByRole('heading', { name: 'معايير القبول' })).toBeVisible();
    await expect(page.getByText('المهام الفرعية', { exact: true })).toBeVisible();
    await noOverflow(page);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.reload();
    await ready(page);
    await expect(page.getByTestId('task-title')).toBeVisible();
    await noOverflow(page);
    await context.close();
  });

  test('has no serious accessibility violations (English and Arabic)', async ({ browser }) => {
    for (const locale of ['en', 'ar'] as const) {
      const { context, page } = await session(browser, OWNER, locale);
      await open(page, taskA);
      await page.getByTestId('props-edit').click();
      await settleAnimations(page);
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .include('main')
        .analyze();
      const bad = results.violations.filter(
        (v) => v.impact === 'serious' || v.impact === 'critical',
      );
      expect(
        bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
      ).toEqual([]);
      await context.close();
    }
  });

  test('project progress follows the tasks; an archived project makes the task read-only', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    psql(
      `UPDATE tasks SET status = 'completed' WHERE project_id = ${q(projectId)} AND code IN (${q(`${PROJECT_CODE}-3`)})`,
    );
    await page.goto(`/projects/${projectId}/overview`);
    await ready(page);
    // leaf tasks: -2 (todo), -3 (completed), -4 (todo); -1 has a subtask so it is not a leaf
    await expect(page.getByTestId('kpi-progress')).toContainText('33%');

    psql(`UPDATE projects SET status = 'archived', archived_at = now() WHERE id = ${q(projectId)}`);
    await open(page, taskA);
    await expect(page.getByTestId('readonly-banner')).toBeVisible();
    await expect(page.getByTestId('task-readonly')).toBeVisible();
    await expect(page.getByTestId('task-title-edit')).toHaveCount(0);
    await expect(page.getByTestId('props-edit')).toHaveCount(0);
    await expect(page.getByTestId('subtask-add-input')).toHaveCount(0);
    await context.close();
  });
});
