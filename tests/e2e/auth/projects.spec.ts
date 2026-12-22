import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { ready, seedPrefs } from '../shell/helpers';
import { settledAxe } from '../journey-helpers';
import { choose, pickDate } from '../ui-controls';

/**
 * Projects (task 2.1) against the REAL stack: Keycloak sign-in, web server actions, the API with RLS and the
 * database triggers. This is the real-API counterpart of tests/e2e/projects/projects.spec.ts (which runs on the
 * dev-tools mock): the same scenarios, but every list, wizard step, transition and refusal comes from the API.
 * Fixtures that the UI cannot create (an archived project, a project template) are inserted with SQL.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'memberA@orga.test'; // an Employee
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const code = (prefix: string) => `${prefix}${MARK}`;
const TEMPLATE = `Website build ${MARK}`;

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

function mkProject(c: string, title: string, status: 'active' | 'archived'): string {
  const id = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id, archived_at)
    SELECT organization_id, ${q(c)}, ${q(title)}, id, '2026-12-01', '2027-06-30', ${q(status)}::project_status, 'org', id,
           ${status === 'archived' ? 'now()' : 'NULL'}
      FROM memberships WHERE id = ${q(membershipOf(OWNER))}
    RETURNING id`).split('\n')[0]!;
  // Nobody sees a project they are not in: the employee is on the team. An archived project takes no new members.
  if (status === 'active') {
    psql(`
      INSERT INTO project_members (organization_id, project_id, membership_id, role)
      SELECT organization_id, ${q(id)}::uuid, id, 'contributor'::project_member_role
        FROM memberships WHERE id = ${q(membershipOf(MEMBER))}`);
  }
  return id;
}

async function session(
  browser: Browser,
  email: string,
  locale: 'en' | 'ar' = 'en',
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await page.goto('/login');
  await ready(page);
  await page.getByRole('button', { name: /Continue with SSO/ }).click();
  await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill(email);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(/\/dashboard$/);
  if (locale !== 'en') await seedPrefs(context, BASE, { locale });
  return { context, page };
}

const confirmDialog = (page: Page, name: string) =>
  page.getByRole('dialog').getByRole('button', { name, exact: true });

async function fillDetails(page: Page, title: string, projectCode: string) {
  await page.getByLabel(/Project name/).fill(title);
  await page.getByLabel(/Project code/).fill(projectCode);
  await pickDate(page.getByLabel(/Start date/), '2026-12-14');
  await pickDate(page.getByLabel(/Target date/), '2027-03-31');
}

test.beforeAll(() => {
  mkProject(code('S'), `Spring campaign ${MARK}`, 'active');
  mkProject(code('M'), `Mobile app ${MARK}`, 'active');
  mkProject(code('L'), `Legacy migration ${MARK}`, 'archived');
  psql(`
    INSERT INTO project_templates (organization_id, name, name_ar, description, definition)
    SELECT organization_id, ${q(TEMPLATE)}, 'بناء موقع ${MARK}', 'Phases, milestones and deliverables for a site', ${q(
      JSON.stringify({
        phases: [
          { name: 'Discovery' },
          { name: 'Design' },
          { name: 'Build' },
          { name: 'Test' },
          { name: 'Launch' },
        ],
        milestones: [
          { name: 'Kick-off', offsetDays: 0, phaseIndex: 0 },
          { name: 'Design approved', offsetDays: 14, phaseIndex: 1 },
          { name: 'Go live', offsetDays: 60, phaseIndex: 4 },
        ],
        deliverables: [
          { name: 'Final design package', required: true },
          { name: 'Brand guide', required: false },
          { name: 'Handover notes', required: false },
        ],
      }),
    )}::jsonb
      FROM memberships WHERE id = ${q(membershipOf(OWNER))}`);
});

test.afterAll(() => {
  try {
    psql(
      `UPDATE projects SET status = 'archived', archived_at = coalesce(archived_at, now()) WHERE code LIKE '%${MARK}' AND status <> 'archived'`,
    );
    psql(`DELETE FROM project_templates WHERE name = ${q(TEMPLATE)}`);
  } catch {
    /* stack already down */
  }
});

test.describe('Projects list (real API)', () => {
  test('shows open projects, hides archived ones until asked, and filters', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await page.goto(`/projects?q=${MARK}`);
    await ready(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
    await expect(page.getByTestId('project-row')).toHaveCount(2);
    await expect(page.getByText(`Legacy migration ${MARK}`)).toHaveCount(0);

    await choose(page.getByLabel('Status', { exact: true }), 'all');
    await expect(page).toHaveURL(/status=all/);
    await expect(page.getByTestId('project-row')).toHaveCount(3);
    await expect(page.getByText('Read-only').first()).toBeVisible();

    await page.getByRole('textbox', { name: 'Search projects' }).fill(`Spring campaign ${MARK}`);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('project-row')).toHaveCount(1);
    await page.getByRole('textbox', { name: 'Search projects' }).fill(`nothing-matches-${MARK}`);
    await page.keyboard.press('Enter');
    await expect(page.getByText('No projects match')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.getByRole('textbox', { name: 'Search projects' })).toHaveValue('');
    await context.close();
  });

  test('archive from the row menu, then restore', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await page.goto(`/projects?q=${MARK}`);
    await ready(page);
    const title = `Spring campaign ${MARK}`;
    await page.getByRole('button', { name: `Actions: ${title}` }).click();
    await page.getByRole('menuitem', { name: 'Archive' }).click();
    await confirmDialog(page, 'Archive').click();
    await expect(page.getByRole('link', { name: new RegExp(title) })).toHaveCount(0);
    expect(psql(`SELECT status FROM projects WHERE code = ${q(code('S'))}`)).toBe('archived');

    await choose(page.getByLabel('Status', { exact: true }), 'archived');
    await expect(page.getByTestId('project-row')).toHaveCount(2);
    await page.getByRole('button', { name: `Actions: ${title}` }).click();
    await page.getByRole('menuitem', { name: 'Restore' }).click();
    // the restore is a server action: wait for its response before the status filter changes and the DB is read
    const restored = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.request().headers()['next-action'] !== undefined,
    );
    await confirmDialog(page, 'Restore').click();
    expect((await restored).ok()).toBe(true);
    await choose(page.getByLabel('Status', { exact: true }), '');
    await expect(page.getByRole('link', { name: new RegExp(title) })).toBeVisible();
    expect(psql(`SELECT status FROM projects WHERE code = ${q(code('S'))}`)).toBe('active');
    await context.close();
  });

  test('employees can read but not create; the wizard is closed to them', async ({ browser }) => {
    const { context, page } = await session(browser, MEMBER);
    await page.goto('/projects');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
    await expect(page.getByTestId('new-project')).toHaveCount(0);
    await page.goto('/projects/new');
    await expect(page.getByRole('heading', { name: "You don't have access" }).last()).toBeVisible();
    await context.close();
  });

  test('renders in Arabic (RTL) and in English with no serious a11y violations', async ({
    browser,
  }) => {
    const ar = await session(browser, OWNER, 'ar');
    await ar.page.goto(`/projects?q=${MARK}`);
    await ready(ar.page);
    await expect(ar.page.getByRole('heading', { level: 1, name: 'المشاريع' })).toBeVisible();
    await expect(ar.page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(ar.page.getByTestId('project-row').first()).toBeVisible();
    await settledAxe(ar.page);
    await ar.context.close();

    const en = await session(browser, OWNER);
    await en.page.goto(`/projects?q=${MARK}`);
    await ready(en.page);
    await expect(en.page.getByTestId('project-row').first()).toBeVisible();
    await settledAxe(en.page);
    await en.context.close();
  });
});

test.describe('New project (real API)', () => {
  test('blank project: validate, create as draft, activate', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await page.goto('/projects/new');
    await ready(page);
    await expect(page.getByTestId('wizard-step-title')).toHaveText('How do you want to start?');
    await settledAxe(page);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('Enter a project name.')).toBeVisible();
    await expect(
      page.getByText('Use 2 to 6 letters or digits, starting with a letter.'),
    ).toBeVisible();

    await fillDetails(page, `Brand refresh ${MARK}`, code('B'));
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Add phase' }).click();
    await page.getByLabel('Phase name', { exact: true }).fill('Research');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByTestId('review')).toContainText(code('B'));
    await page.getByRole('button', { name: 'Create project' }).click();

    await expect(page).toHaveURL(/\/projects\/[^/]+\/overview$/);
    await expect(
      page.getByRole('heading', { level: 1, name: `Brand refresh ${MARK}` }),
    ).toBeVisible();
    await expect(page.getByTestId('project-status')).toHaveText('Draft');
    await expect(page.getByTestId('brief-timeline')).toBeVisible();
    expect(psql(`SELECT status FROM projects WHERE code = ${q(code('B'))}`)).toBe('draft');

    await page.getByTestId('transition-active').click();
    await confirmDialog(page, 'Activate').click();
    await expect(page.getByTestId('project-status')).toHaveText('Active');
    expect(psql(`SELECT status FROM projects WHERE code = ${q(code('B'))}`)).toBe('active');
    await context.close();
  });

  test('from a template: the plan is filled in', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await page.goto('/projects/new');
    await ready(page);
    await page.getByRole('radio', { name: new RegExp(TEMPLATE) }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await fillDetails(page, `Site ${MARK}`, code('W'));
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByTestId('plan-preview')).toContainText('Discovery');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(page).toHaveURL(/\/overview$/);
    expect(
      psql(
        `SELECT count(*) FROM project_phases f JOIN projects p ON p.id = f.project_id WHERE p.code = ${q(code('W'))}`,
      ),
    ).toBe('5');
    await expect(page.getByTestId('milestone-row')).toHaveCount(3);
    await expect(page.getByTestId('deliverable-row')).toHaveCount(3);
    await context.close();
  });

  test('a code that is already used sends you back to fix it', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await page.goto('/projects/new');
    await ready(page);
    await page.getByRole('button', { name: 'Continue' }).click();
    await fillDetails(page, `Duplicate ${MARK}`, code('W')); // taken by the previous test
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(
      page.getByText('That project code is already used. Choose another.'),
    ).toBeVisible();
    await expect(page.getByTestId('wizard-step-title')).toHaveText('Project details');
    await context.close();
  });

  test('wizard works in Arabic', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER, 'ar');
    await page.goto('/projects/new');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1, name: 'مشروع جديد' })).toBeVisible();
    await expect(page.getByTestId('wizard-step-title')).toHaveText('كيف تريد أن تبدأ؟');
    await settledAxe(page);
    await context.close();
  });
});

test.describe('Project overview (real API)', () => {
  async function openSite(page: Page) {
    const id = psql(`SELECT id FROM projects WHERE code = ${q(code('W'))}`);
    await page.goto(`/projects/${id}/overview`);
    await ready(page);
    await expect(page.getByTestId('project-overview')).toBeVisible();
  }

  test('delivery is gated by required deliverables; delivering then archiving makes it read-only', async ({
    browser,
  }) => {
    const { context, page } = await session(browser, OWNER);
    await openSite(page);
    await expect(page.getByRole('heading', { level: 1, name: `Site ${MARK}` })).toBeVisible();
    await page.getByTestId('transition-active').click();
    await confirmDialog(page, 'Activate').click();
    await expect(page.getByTestId('project-status')).toHaveText('Active');
    await expect(page.getByTestId('delivery-gate')).toContainText(
      '1 required deliverable is still open.',
    );
    await settledAxe(page);

    await page.getByTestId('project-actions').click();
    await page.getByTestId('transition-delivered').click();
    await confirmDialog(page, 'Mark delivered').click();
    await expect(
      page.getByText('It cannot be delivered while required deliverables are open.'),
    ).toBeVisible();
    await expect(page.getByTestId('project-status')).toHaveText('Active');

    await page.getByRole('checkbox', { name: 'Mark Final design package done' }).click();
    await expect(page.getByTestId('delivery-gate')).toContainText(
      'All required deliverables are done.',
    );
    await page.getByRole('checkbox', { name: 'Mark Design approved achieved' }).click();
    await expect(page.getByTestId('kpi-milestones')).toContainText('1/3');

    await page.getByTestId('project-actions').click();
    await page.getByTestId('transition-delivered').click();
    await confirmDialog(page, 'Mark delivered').click();
    await expect(page.getByTestId('project-status')).toHaveText('Delivered');

    await page.getByTestId('project-actions').click();
    await page.getByTestId('transition-archived').click();
    await confirmDialog(page, 'Archive').click();
    await expect(page.getByTestId('readonly-banner')).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /Final design package/ })).toBeDisabled();

    await page.getByTestId('transition-active').click();
    await confirmDialog(page, 'Restore').click();
    await expect(page.getByTestId('readonly-banner')).toHaveCount(0);
    await expect(page.getByTestId('project-status')).toHaveText('Active');
    await context.close();
  });

  test('an archived project opens read-only straight from the list', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await page.goto(`/projects?status=archived&q=${MARK}`);
    await ready(page);
    await page.getByRole('link', { name: new RegExp(`Legacy migration ${MARK}`) }).click();
    await expect(page.getByTestId('readonly-banner')).toBeVisible();
    await expect(page.getByTestId('project-status')).toHaveText('Archived');
    await context.close();
  });

  test('the budget tab is offered only with budget or report access', async ({ browser }) => {
    // The organization-visible project: an Employee may read it, the owner may also see its budget.
    const id = psql(`SELECT id FROM projects WHERE code = ${q(code('S'))}`);
    const overview = async (page: Page) => {
      await page.goto(`/projects/${id}/overview`);
      await ready(page);
      await expect(page.getByTestId('project-overview')).toBeVisible();
    };
    const owner = await session(browser, OWNER);
    await overview(owner.page);
    await expect(owner.page.getByTestId('subnav-budget')).toBeVisible();
    await owner.context.close();

    const member = await session(browser, MEMBER);
    await overview(member.page);
    await expect(member.page.getByTestId('subnav-risks')).toBeVisible();
    await expect(member.page.getByTestId('subnav-budget')).toHaveCount(0);
    await member.context.close();
  });

  test('renders in Arabic with no serious a11y violations', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER, 'ar');
    await openSite(page);
    await expect(page.getByRole('heading', { level: 1, name: `Site ${MARK}` })).toBeVisible();
    await settledAxe(page);
    await context.close();
  });

  test('an unknown project shows a not-found state', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await page.goto('/projects/00000000-0000-4000-8000-00000000dead/overview');
    await ready(page);
    await expect(page.getByRole('heading', { name: 'Project not found' })).toBeVisible();
    await page.getByRole('link', { name: 'Back to projects' }).click();
    await expect(page).toHaveURL(/\/projects$/);
    await context.close();
  });
});
