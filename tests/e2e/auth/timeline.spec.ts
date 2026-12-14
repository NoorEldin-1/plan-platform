import { execFileSync } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
import { settleAnimations } from '../axe-settle';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { ready, seedPrefs } from '../shell/helpers';
import { choose } from '../ui-controls';

/**
 * Task dependencies and the project timeline (task 2.4) against the REAL stack: Keycloak sign-in, web server
 * actions, API with RLS and the database triggers (cycle guard, archive read-only), Postgres. Fixtures (a project,
 * dated tasks, a milestone) are inserted with SQL like the other auth specs; every dependency the tests then add or
 * remove goes through the real UI and API.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test';
const OTHER_ORG_OWNER = 'ownerB@orgb.test';
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const PROJECT_CODE = `L${MARK}`;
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
let taskA = ''; // Design homepage      14 -> 20 Dec
let taskB = ''; // Build homepage       21 -> 30 Dec
let taskC = ''; // Early QA             18 -> 24 Dec
const code = (n: number) => `${PROJECT_CODE}-${n}`;

const membershipOf = (email: string): string =>
  psql(
    `SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = lower(${q(email)}) LIMIT 1`,
  );
const linkCount = (): number =>
  Number(psql(`SELECT count(*) FROM task_dependencies WHERE project_id = ${q(projectId)}`));

/** Inserts a task the way the API would (counter + row); returns its id. */
function insertTask(title: string, creator: string, start: string | null, due: string | null) {
  const date = (d: string | null) => (d ? q(d) : 'NULL');
  return psql(`
    WITH c AS (
      INSERT INTO project_task_counters (organization_id, project_id, last_number)
      SELECT organization_id, id, 1 FROM projects WHERE id = ${q(projectId)}
      ON CONFLICT (organization_id, project_id) DO UPDATE SET last_number = project_task_counters.last_number + 1
      RETURNING organization_id, project_id, last_number
    )
    INSERT INTO tasks (organization_id, project_id, number, code, title, status, priority, created_by_membership_id, start_date, due_date)
    SELECT c.organization_id, c.project_id, c.last_number, ${q(PROJECT_CODE)} || '-' || c.last_number, ${q(title)},
           'todo', 'normal', ${q(creator)}, ${date(start)}, ${date(due)} FROM c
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

async function open(page: Page, id = projectId): Promise<void> {
  await page.goto(`/projects/${id}/timeline`);
  await ready(page);
}

const noOverflow = async (page: Page): Promise<void> => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
};

/** Adds "predecessor blocks successor" through the form and returns the visible error text, if any. */
async function addLink(page: Page, predecessor: string, successor: string): Promise<void> {
  const form = page.getByTestId('dependency-form');
  if (!(await form.isVisible())) await page.getByTestId('add-dependency').click();
  await choose(page.locator('#tl-pred'), predecessor);
  await choose(page.locator('#tl-succ'), successor);
  await form.locator('button[type=submit]').click();
}

test.beforeAll(() => {
  const owner = membershipOf(OWNER);
  const member = membershipOf(MEMBER);
  projectId = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id)
    SELECT organization_id, ${q(PROJECT_CODE)}, 'Timeline E2E ${MARK}', id, '2026-12-01', '2027-06-30', 'active', 'members', id
      FROM memberships WHERE id = ${q(owner)}
    RETURNING id`).split('\n')[0]!;
  psql(`
    INSERT INTO project_members (organization_id, project_id, membership_id, role)
    SELECT organization_id, ${q(projectId)}::uuid, id, 'manager'::project_member_role FROM memberships WHERE id = ${q(owner)}
    UNION ALL SELECT organization_id, ${q(projectId)}::uuid, id, 'contributor'::project_member_role FROM memberships WHERE id = ${q(member)}`);
  taskA = insertTask('Design homepage', owner, '2026-12-14', '2026-12-20');
  taskB = insertTask('Build homepage', owner, '2026-12-21', '2026-12-30');
  taskC = insertTask('Early QA', owner, '2026-12-18', '2026-12-24');
  insertTask('Unplanned research', owner, null, null);
  psql(`
    INSERT INTO milestones (organization_id, project_id, name, name_ar, due_date)
    SELECT organization_id, id, 'Beta launch', 'إطلاق بيتا', '2027-01-15' FROM projects WHERE id = ${q(projectId)}`);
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

test.describe('Timeline with a real Keycloak session', () => {
  test('the owner sees dated tasks as bars, a milestone, and unscheduled work apart', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Timeline');
    await expect(page.getByTestId('gantt')).toBeVisible();
    for (const n of [1, 2, 3]) await expect(page.getByTestId(`bar-${code(n)}`)).toBeVisible();
    await expect(page.getByTestId(`bar-${code(4)}`)).toHaveCount(0);
    await expect(page.getByRole('img', { name: /Beta launch/ })).toBeAttached();
    await expect(page.getByTestId('unscheduled')).toContainText('Unplanned research');
    await expect(page.getByTestId('conflict')).toHaveCount(0);
    await expect(page.getByTestId('conflicts')).toContainText(
      'All dependencies respect the schedule.',
    );
    await context.close();
  });

  test('adding a respected link draws an arrow, lists it, and stores it', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page);
    await addLink(page, taskA, taskB); // B starts the day A is due
    await expect(page.locator('[data-testid^="arrow-"]')).toHaveCount(1);
    await expect(page.locator('[data-testid^="arrow-"]').first()).toHaveAttribute(
      'data-violation',
      'false',
    );
    await expect(page.getByTestId(`row-${code(2)}`)).toContainText(`Waits for ${code(1)}`);
    await expect(page.getByTestId('conflict')).toHaveCount(0);
    expect(linkCount()).toBe(1);
    expect(
      psql(
        `SELECT count(*) FROM audit_logs WHERE operation = 'task.dependency.add' AND resource_id = ${q(taskB)}`,
      ),
    ).toBe('1');
    await context.close();
  });

  test('a link the schedule breaks is highlighted everywhere and can be removed', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page);
    await addLink(page, taskA, taskC); // C starts 18 Dec, A is due 20 Dec
    const conflict = page.getByTestId('conflict');
    await expect(conflict).toHaveCount(1);
    await expect(conflict).toContainText(`${code(1)} is due`);
    await expect(conflict).toContainText('2 days early');
    await expect(page.getByTestId(`flag-${code(3)}`)).toBeVisible();
    await expect(page.getByTestId(`violation-${code(3)}`)).toBeVisible();
    await expect(page.locator('[data-violation="true"]')).toHaveCount(1);
    await expect(page.locator('[data-violation="false"]')).toHaveCount(1);
    expect(linkCount()).toBe(2);

    await conflict.getByRole('button', { name: 'Remove link' }).click();
    await expect(page.getByTestId('conflict')).toHaveCount(0);
    await expect(page.getByTestId(`flag-${code(3)}`)).toHaveCount(0);
    expect(linkCount()).toBe(1);
    await context.close();
  });

  test('a cycle and a self-link are refused with a clear message and nothing is stored', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page);
    await addLink(page, taskB, taskA); // A -> B exists, so B -> A closes a cycle
    await expect(page.getByTestId('dependency-error')).toContainText(
      `dependency cycle: ${code(2)} → ${code(1)} → ${code(2)}`,
    );
    expect(linkCount()).toBe(1);
    await addLink(page, taskA, taskA);
    await expect(page.getByTestId('dependency-error')).toContainText('cannot depend on itself');
    await addLink(page, taskA, taskB); // already there
    await expect(page.getByTestId('dependency-error')).toContainText('already exists');
    expect(linkCount()).toBe(1);
    // the database refuses the same things when the API is bypassed
    expect(() =>
      psql(`INSERT INTO task_dependencies (organization_id, project_id, predecessor_id, successor_id, created_by_membership_id)
            SELECT organization_id, project_id, ${q(taskB)}::uuid, ${q(taskA)}::uuid, created_by_membership_id FROM tasks WHERE id = ${q(taskA)}`),
    ).toThrow(/task_dependency_cycle/);
    await context.close();
  });

  test('keyboard: a bar is a focusable link, the list offers the same links and buttons', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page);
    await page.getByTestId(`bar-${code(1)}`).focus();
    await expect(page.getByTestId(`bar-${code(1)}`)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/tasks/${taskA}$`));
    await open(page);

    // the schedule list is reachable and operable without a pointer
    const list = page.getByTestId('schedule-list');
    await expect(list.getByRole('list', { name: `Dependencies of ${code(2)}` })).toBeVisible();
    const remove = list.getByRole('button', { name: `Remove link ${code(1)} → ${code(2)}` });
    await remove.focus();
    await expect(remove).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(list.getByRole('button', { name: /Remove link/ })).toHaveCount(0);
    expect(linkCount()).toBe(0);
    await context.close();
  });

  test('a member without task.assign sees the schedule but cannot change it', async ({
    browser,
  }) => {
    // restore a violating link through SQL so there is something to look at
    psql(`INSERT INTO task_dependencies (organization_id, project_id, predecessor_id, successor_id, created_by_membership_id)
          SELECT organization_id, project_id, ${q(taskA)}::uuid, ${q(taskC)}::uuid, created_by_membership_id FROM tasks WHERE id = ${q(taskA)}`);
    const { context, page } = await session(browser, MEMBER);
    await open(page);
    await expect(page.getByTestId('gantt')).toBeVisible();
    await expect(page.getByTestId('conflict')).toHaveCount(1);
    await expect(page.getByTestId('add-dependency')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Remove link' })).toHaveCount(0);
    await context.close();
  });

  test('another organization cannot open the timeline; unknown ids are not found', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OTHER_ORG_OWNER);
    await open(page);
    await expect(page.getByText('Project not found')).toBeVisible();
    await expect(page.getByTestId('timeline')).toHaveCount(0);
    await open(page, uuid0);
    await expect(page.getByText('Project not found')).toBeVisible();
    await page.goto('/projects/not-a-uuid/timeline');
    await ready(page);
    await expect(page.getByText('Project not found')).toBeVisible();
    await context.close();
  });

  test('Arabic renders right-to-left, mirrors the chart, and fits a phone screen', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER, 'ar');
    await open(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('الجدول الزمني');
    await expect(page.getByTestId('conflicts')).toContainText('مبكراً');
    // time runs right to left: A (14-20 Dec) sits to the right of B (21-30 Dec)
    const a = await page.getByTestId(`bar-${code(1)}`).boundingBox();
    const b = await page.getByTestId(`bar-${code(2)}`).boundingBox();
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(b!.x).toBeLessThan(a!.x);
    await noOverflow(page);

    await page.setViewportSize({ width: 390, height: 800 });
    await page.reload();
    await ready(page);
    await expect(page.getByTestId('gantt')).toBeVisible();
    await noOverflow(page);
    const scrolls = await page
      .getByTestId('gantt')
      .evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(scrolls).toBe(true); // the chart scrolls inside its own box instead of widening the page
    await expect(page.getByTestId('schedule-list')).toBeVisible();
    await context.close();
  });

  test('no serious accessibility violations in English and Arabic, desktop and mobile', async ({
    browser,
  }) => {
    for (const locale of ['en', 'ar'] as const) {
      for (const width of [1280, 390]) {
        const { context, page } = await session(browser, OWNER, locale);
        await page.setViewportSize({ width, height: 900 });
        await open(page);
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
          `${locale} ${width}px`,
        ).toEqual([]);
        await context.close();
      }
    }
  });

  test('an archived project makes the timeline read-only, in the UI and in the database', async ({
    browser,
  }) => {
    psql(`UPDATE projects SET status = 'archived', archived_at = now() WHERE id = ${q(projectId)}`);
    const { context, page } = await session(browser, OWNER);
    await open(page);
    await expect(page.getByTestId('readonly-banner')).toBeVisible();
    await expect(page.getByTestId('add-dependency')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Remove link' })).toHaveCount(0);
    await expect(page.getByTestId('gantt')).toBeVisible();
    expect(() =>
      psql(`INSERT INTO task_dependencies (organization_id, project_id, predecessor_id, successor_id, created_by_membership_id)
            SELECT organization_id, project_id, ${q(taskA)}::uuid, ${q(taskB)}::uuid, created_by_membership_id FROM tasks WHERE id = ${q(taskA)}`),
    ).toThrow(/archived and read-only/);
    await context.close();
  });
});
