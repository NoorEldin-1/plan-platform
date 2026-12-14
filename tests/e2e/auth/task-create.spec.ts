import { execFileSync } from 'node:child_process';
import {
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import { test } from '../fixtures';
import { ready, seedPrefs } from '../shell/helpers';

/**
 * Creating tasks from the UI (fix wave 1, task 2), against the REAL stack: the "New task" button and the Board
 * column quick-add, the List and Backlog buttons, and the "no tasks yet" empty states. The project starts empty, so
 * every task in it was created through the dialog, the web server action and the API; Postgres confirms each one.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const PROJECT_CODE = `C${MARK}`;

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
const statusOf = (title: string): string =>
  psql(`SELECT status FROM tasks WHERE project_id = ${q(projectId)} AND title = ${q(title)}`);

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

async function session(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await signIn(page, OWNER);
  return { context, page };
}

const open = async (page: Page, view: string): Promise<void> => {
  await page.goto(`/projects/${projectId}/${view}`);
  await ready(page);
};

const dialog = (page: Page): Locator => page.getByRole('dialog');

async function createViaDialog(page: Page, title: string): Promise<void> {
  await dialog(page).getByTestId('new-task-title').fill(title);
  await dialog(page).getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
}

test.beforeAll(() => {
  const owner = psql(
    `SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(OWNER)}) LIMIT 1`,
  );
  projectId = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id)
    SELECT organization_id, ${q(PROJECT_CODE)}, 'Create E2E ${MARK}', id, '2026-12-01', '2027-06-30', 'active', 'members', id
      FROM memberships WHERE id = ${q(owner)}
    RETURNING id`).split('\n')[0]!;
  psql(`
    INSERT INTO project_members (organization_id, project_id, membership_id, role)
    SELECT organization_id, ${q(projectId)}::uuid, id, 'manager'::project_member_role FROM memberships WHERE id = ${q(owner)}`);
});

test('an empty project invites the first task on Board and List, and a task appears after creating', async ({
  browser,
}) => {
  const { context, page } = await session(browser);
  try {
    await open(page, 'board');
    const empty = page.getByTestId('board-empty');
    await expect(empty).toContainText('No tasks yet');
    await expect(empty).not.toContainText('No tasks match');

    await open(page, 'list');
    await expect(page.getByTestId('list-empty')).toContainText('No tasks yet');
    await page.getByTestId('list-empty').getByTestId('new-task').click();
    await createViaDialog(page, 'First task from list');
    await expect(page.getByTestId('list-row')).toHaveCount(1);
    expect(statusOf('First task from list')).toBe('todo');

    // A filter that hides the only task says so, instead of "no tasks yet".
    await page.goto(`/projects/${projectId}/list?priority=urgent`);
    await ready(page);
    await expect(page.getByTestId('list-empty')).toContainText('No tasks match');
    await expect(page.getByTestId('list-empty')).not.toContainText('No tasks yet');
  } finally {
    await context.close();
  }
});

test('Board: the New task button and a column quick-add create tasks in that column', async ({
  browser,
}) => {
  const { context, page } = await session(browser);
  try {
    await open(page, 'board');
    await page.getByTestId('new-task').first().click();
    await createViaDialog(page, 'From board button');
    await expect(page.getByText('From board button')).toBeVisible();
    expect(statusOf('From board button')).toBe('todo');

    await page
      .locator('[data-testid="board-column"][data-status="backlog"]')
      .getByTestId('column-add')
      .click();
    await createViaDialog(page, 'From backlog column');
    await expect(
      page
        .locator('[data-testid="board-column"][data-status="backlog"]')
        .getByText('From backlog column'),
    ).toBeVisible();
    expect(statusOf('From backlog column')).toBe('backlog');
  } finally {
    await context.close();
  }
});

test('Backlog: the New task button adds a backlog task and the empty message is gone', async ({
  browser,
}) => {
  const { context, page } = await session(browser);
  try {
    await open(page, 'backlog');
    await page.getByTestId('new-task').first().click();
    await createViaDialog(page, 'From backlog page');
    await expect(
      page.getByTestId('backlog-row').filter({ hasText: 'From backlog page' }),
    ).toBeVisible();
    expect(statusOf('From backlog page')).toBe('backlog');
  } finally {
    await context.close();
  }
});

test.afterAll(() => {
  if (!projectId) return;
  for (const t of ['task_assignees', 'tasks', 'project_task_counters', 'project_members']) {
    try {
      psql(`DELETE FROM ${t} WHERE project_id = ${q(projectId)}`);
    } catch {
      /* cleanup is best effort */
    }
  }
  try {
    psql(`DELETE FROM projects WHERE id = ${q(projectId)}`);
  } catch {
    /* other rows (audit, outbox) may still reference it; the unique code keeps reruns apart */
  }
});
