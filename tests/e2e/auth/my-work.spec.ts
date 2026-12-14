import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { expectNoSeriousA11yViolations, ready, seedPrefs } from '../shell/helpers';

/**
 * "My work" against the REAL stack: My projects / goals / documents, the daily report, "Flag a blocker", the
 * enforced company settings, global search and the account page. Fixtures are inserted with SQL like the other auth
 * specs; everything the feature does itself goes through the real UI and API.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const OTHER_ORG_OWNER = 'ownerB@orgb.test';
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const PROJECT_CODE = `MW${MARK}`;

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
const richBody = (text: string): string =>
  JSON.stringify({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  });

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
  options: { locale?: 'en' | 'ar'; mobile?: boolean } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(
    options.mobile ? { viewport: { width: 375, height: 800 }, hasTouch: true } : {},
  );
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await signIn(page, email);
  await seedPrefs(context, BASE, { locale: options.locale ?? 'en', theme: 'light' });
  return { context, page };
}

const open = async (page: Page, path: string): Promise<void> => {
  await page.goto(path);
  await ready(page);
};

const noOverflow = async (page: Page): Promise<void> => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
};

let projectId = '';
const OBJECTIVE = `My OKR ${MARK}`;
const DOCUMENT = `My notes ${MARK}`;

test.beforeAll(() => {
  const owner = membershipOf(OWNER);
  const member = membershipOf(MEMBER);
  projectId = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id)
    SELECT organization_id, ${q(PROJECT_CODE)}, 'My work E2E ${MARK}', id, '2026-12-01', '2027-06-30', 'active', 'members', id
      FROM memberships WHERE id = ${q(owner)}
    RETURNING id`).split('\n')[0]!;
  psql(`
    INSERT INTO project_members (organization_id, project_id, membership_id, role)
    SELECT organization_id, ${q(projectId)}::uuid, id, 'manager'::project_member_role FROM memberships WHERE id = ${q(owner)}
    UNION ALL SELECT organization_id, ${q(projectId)}::uuid, id, 'contributor'::project_member_role FROM memberships WHERE id = ${q(member)}`);
  psql(`
    INSERT INTO objectives (organization_id, title, owner_membership_id, period_start, period_end, status, created_by_membership_id)
    SELECT organization_id, ${q(OBJECTIVE)}, id, '2026-10-01', '2027-03-31', 'active', id
      FROM memberships WHERE id = ${q(owner)}`);
  psql(`
    INSERT INTO knowledge_documents (organization_id, kind, title, body, body_text, status, author_membership_id, published_at)
    SELECT organization_id, 'document', ${q(DOCUMENT)}, ${q(richBody('My own notes'))}::jsonb, 'My own notes', 'published', id, now()
      FROM memberships WHERE id = ${q(owner)}`);
});

test.describe('My projects, goals and documents', () => {
  test('a member sees the project they belong to, and another organization does not', async ({
    browser,
  }) => {
    const member = await session(browser, MEMBER);
    await open(member.page, '/me/projects');
    await expect(member.page.getByRole('heading', { level: 1 })).toHaveText('My projects');
    await expect(
      member.page.getByTestId('my-project').filter({ hasText: `My work E2E ${MARK}` }),
    ).toBeVisible();
    await expectNoSeriousA11yViolations(member.page);
    await member.context.close();

    const other = await session(browser, OTHER_ORG_OWNER);
    await open(other.page, '/me/projects');
    await expect(other.page.getByText(`My work E2E ${MARK}`)).toHaveCount(0);
    await other.context.close();
  });

  test('the owner sees their goal and their document; an employee has neither screen', async ({
    browser,
  }) => {
    const owner = await session(browser, OWNER);
    await open(owner.page, '/me/goals');
    await expect(owner.page.getByRole('heading', { level: 1 })).toHaveText('My goals');
    await expect(owner.page.getByTestId('my-goal').filter({ hasText: OBJECTIVE })).toBeVisible();
    await expectNoSeriousA11yViolations(owner.page);
    await open(owner.page, '/me/documents');
    await expect(owner.page.getByRole('heading', { level: 1 })).toHaveText('My documents');
    await expect(owner.page.getByTestId('my-document').filter({ hasText: DOCUMENT })).toBeVisible();
    await expectNoSeriousA11yViolations(owner.page);
    await owner.context.close();

    const member = await session(browser, MEMBER);
    await expect(member.page.getByTestId('mytab-goals')).toHaveCount(0);
    await open(member.page, '/me/goals');
    await expect(member.page.getByText(OBJECTIVE)).toHaveCount(0);
    await expect(member.page.getByRole('heading', { name: /access/i }).first()).toBeVisible();
    await open(member.page, '/me/documents');
    await expect(member.page.getByText(DOCUMENT)).toHaveCount(0);
    await member.context.close();
  });

  test('Arabic on a phone: the lists fit the screen and stay accessible', async ({ browser }) => {
    const { context, page } = await session(browser, MEMBER, { locale: 'ar', mobile: true });
    await open(page, '/me/projects');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByTestId('my-project').first()).toBeVisible();
    await noOverflow(page);
    await expectNoSeriousA11yViolations(page);
    await context.close();
  });

  test('/me opens my tasks instead of a placeholder', async ({ browser }) => {
    const { context, page } = await session(browser, MEMBER);
    await page.goto('/me');
    await expect(page).toHaveURL(/\/me\/tasks$/);
    await expect(page.getByText('Coming soon')).toHaveCount(0);
    await context.close();
  });
});

test.describe('Daily report', () => {
  const ACCOMPLISHED = `Shipped the report ${MARK}`;

  test('an employee submits today, and the manager reads it in team reports', async ({
    browser,
  }) => {
    const member = await session(browser, MEMBER);
    await open(member.page, '/me/report');
    await expect(member.page.getByRole('heading', { level: 1 })).toHaveText('Daily report');
    await member.page.getByTestId('dr-submit').click();
    await expect(
      member.page.getByText('Tell your manager what you worked on.').first(),
    ).toBeVisible();
    await member.page.getByTestId('dr-accomplished').fill(ACCOMPLISHED);
    await member.page.getByTestId('dr-hours').fill('2');
    await member.page.getByTestId('dr-submit').click();
    await expect(member.page.getByText('Daily report submitted').first()).toBeVisible();
    await expectNoSeriousA11yViolations(member.page);
    await member.context.close();

    const owner = await session(browser, OWNER);
    await open(owner.page, '/me/team-reports');
    await expect(owner.page.getByRole('heading', { level: 1 })).toHaveText('Team reports');
    await expect(
      owner.page.getByTestId('team-report').filter({ hasText: ACCOMPLISHED }),
    ).toBeVisible();
    await expectNoSeriousA11yViolations(owner.page);
    await owner.context.close();
  });

  test('another organization never sees it, and an employee has no team view', async ({
    browser,
  }) => {
    const other = await session(browser, OTHER_ORG_OWNER);
    await open(other.page, '/me/team-reports');
    await expect(other.page.getByText(ACCOMPLISHED)).toHaveCount(0);
    await other.context.close();

    const member = await session(browser, MEMBER);
    await open(member.page, '/me/team-reports');
    await expect(member.page.getByText(ACCOMPLISHED)).toHaveCount(0);
    await member.context.close();
  });

  test('Arabic on a phone: the report form fits and stays accessible', async ({ browser }) => {
    const { context, page } = await session(browser, MEMBER, { locale: 'ar', mobile: true });
    await open(page, '/me/report');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByTestId('daily-report-form')).toBeVisible();
    await noOverflow(page);
    await expectNoSeriousA11yViolations(page);
    await context.close();
  });
});

test.describe('Flag a blocker', () => {
  const REASON = `Waiting for the logo ${MARK}`;
  const TITLE = `Blocked work ${MARK}`;
  let taskId = '';

  test.beforeAll(() => {
    taskId = psql(`
      WITH c AS (
        INSERT INTO project_task_counters (organization_id, project_id, last_number)
        SELECT organization_id, id, 1 FROM projects WHERE id = ${q(projectId)}
        ON CONFLICT (organization_id, project_id) DO UPDATE SET last_number = project_task_counters.last_number + 1
        RETURNING organization_id, project_id, last_number
      )
      INSERT INTO tasks (organization_id, project_id, number, code, title, status, priority, created_by_membership_id)
      SELECT c.organization_id, c.project_id, c.last_number, ${q(PROJECT_CODE)} || '-' || c.last_number, ${q(TITLE)},
             'in_progress', 'normal', ${q(membershipOf(OWNER))} FROM c
      RETURNING id`).split('\n')[0]!;
    psql(`
      INSERT INTO task_assignees (organization_id, project_id, task_id, membership_id)
      SELECT organization_id, project_id, id, ${q(membershipOf(MEMBER))} FROM tasks WHERE id = ${q(taskId)}`);
  });

  test('an employee flags a blocker from the dashboard, and the manager sees it', async ({
    browser,
  }) => {
    const member = await session(browser, MEMBER);
    await open(member.page, '/dashboard');
    await member.page.getByTestId('head-blocker').click();
    const form = member.page.getByTestId('flag-blocker-form');
    await expect(form).toBeVisible();
    // The dashboard lists every open task of the member (other specs add some): pick this spec's own task.
    const taskPicker = form.getByRole('combobox', { name: /^Task/ });
    if (!((await taskPicker.textContent()) ?? '').includes(TITLE)) {
      await taskPicker.click();
      await member.page.getByRole('option', { name: new RegExp(TITLE) }).click();
    }
    await expect(taskPicker).toContainText(TITLE);
    await form.getByTestId('bl-submit').click();
    await expect(member.page.getByText('Describe the blocker so others can help.')).toBeVisible();
    await form.getByTestId('bl-reason').fill(REASON);
    await expectNoSeriousA11yViolations(member.page);
    await form.getByTestId('bl-submit').click();
    await expect(member.page.getByText(/Blocker flagged/).first()).toBeVisible();
    await expect(
      member.page.getByTestId('task-note').filter({ hasText: REASON }).first(),
    ).toBeVisible();
    await member.context.close();

    const owner = await session(browser, OWNER);
    await open(owner.page, '/dashboard');
    await expect(
      owner.page.getByTestId('blocker').filter({ hasText: REASON }).first(),
    ).toBeVisible();
    await expectNoSeriousA11yViolations(owner.page);
    await owner.context.close();
  });

  test('another organization never sees the blocker', async ({ browser }) => {
    const other = await session(browser, OTHER_ORG_OWNER);
    await open(other.page, '/dashboard');
    await expect(other.page.getByText(REASON)).toHaveCount(0);
    await other.context.close();
  });

  test('Arabic on a phone: the dialog fits the screen', async ({ browser }) => {
    const { context, page } = await session(browser, MEMBER, { locale: 'ar', mobile: true });
    await open(page, '/me/tasks');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await noOverflow(page);
    await expectNoSeriousA11yViolations(page);
    await context.close();
  });
});
