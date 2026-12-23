import { expect, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import AxeBuilder from '@axe-core/playwright';
import { settleAnimations } from '../axe-settle';
import { ready, seedPrefs, type Locale } from '../shell/helpers';
import { choose, pickDate } from '../ui-controls';

// Dev-tools mock data (in-memory projects store following the API's rules). Every test gets its own copy through the
// `plan-mock-ns` cookie, so tests are independent, order-free and re-runnable on one server.
const uniq = () => Math.random().toString(36).slice(2, 7);

async function open(
  page: Page,
  context: BrowserContext,
  baseURL: string,
  path: string,
  opts: { role?: string; locale?: Locale } = {},
) {
  await seedPrefs(context, baseURL, {
    role: opts.role ?? 'manager',
    ...(opts.locale ? { locale: opts.locale } : {}),
  });
  if (!(await context.cookies()).some((c) => c.name === 'plan-mock-ns')) {
    await context.addCookies([
      {
        name: 'plan-mock-ns',
        value: `p${uniq()}${uniq()}`,
        domain: new URL(baseURL).hostname,
        path: '/',
      },
    ]);
  }
  await page.goto(path);
  await ready(page);
}

/** Axe on the page content (the shell chrome has its own coverage in tests/e2e/shell). */
async function expectNoSeriousA11yViolations(page: Page) {
  await settleAnimations(page);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .include('main')
    .analyze();
  const bad = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual(
    [],
  );
}

const confirmDialog = (page: Page, name: string) =>
  page.getByRole('dialog').getByRole('button', { name, exact: true });

async function fillDetails(page: Page, code: string) {
  await page.getByLabel(/Project name/).fill('Brand refresh');
  await page.getByLabel(/Project code/).fill(code);
  await pickDate(page.getByLabel(/Start date/), '2026-12-14');
  await pickDate(page.getByLabel(/Target date/), '2027-03-31');
}

test.describe('Projects list', () => {
  test('shows open projects, hides archived ones until asked, and filters', async ({
    page,
    context,
    baseURL,
  }) => {
    await open(page, context, baseURL!, '/projects');
    await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
    await expect(page.getByTestId('project-row')).toHaveCount(2);
    await expect(page.getByText('Legacy migration')).toHaveCount(0);

    await choose(page.getByLabel('Status', { exact: true }), 'all');
    await expect(page).toHaveURL(/status=all/);
    await expect(page.getByTestId('project-row')).toHaveCount(3);
    await expect(page.getByText('Read-only')).toBeVisible();

    await page.getByRole('textbox', { name: 'Search projects' }).fill('spring');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('project-row')).toHaveCount(1);
    await page.getByRole('textbox', { name: 'Search projects' }).fill('nothing-matches');
    await page.keyboard.press('Enter');
    await expect(page.getByText('No projects match')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.getByTestId('project-row')).toHaveCount(2);
  });

  test('archive from the row menu, then restore', async ({ page, context, baseURL }) => {
    await open(page, context, baseURL!, '/projects');
    await page.getByRole('button', { name: 'Actions: Spring campaign' }).click();
    await page.getByRole('menuitem', { name: 'Archive' }).click();
    await confirmDialog(page, 'Archive').click();
    await expect(page.getByRole('link', { name: /Spring campaign/ })).toHaveCount(0);

    await choose(page.getByLabel('Status', { exact: true }), 'archived');
    await expect(page.getByTestId('project-row')).toHaveCount(2);
    await page.getByRole('button', { name: 'Actions: Spring campaign' }).click();
    await page.getByRole('menuitem', { name: 'Restore' }).click();
    await confirmDialog(page, 'Restore').click();
    await choose(page.getByLabel('Status', { exact: true }), '');
    await expect(page.getByRole('link', { name: /Spring campaign/ })).toBeVisible();
  });

  test('employees can read but not create; the wizard is closed to them', async ({
    page,
    context,
    baseURL,
  }) => {
    await open(page, context, baseURL!, '/projects', { role: 'employee' });
    await expect(page.getByTestId('project-row').first()).toBeVisible();
    await expect(page.getByTestId('new-project')).toHaveCount(0);
    await page.goto('/projects/new');
    await expect(page.getByRole('heading', { name: "You don't have access" }).last()).toBeVisible();
  });

  test('renders in Arabic (RTL) with no serious a11y violations', async ({
    page,
    context,
    baseURL,
  }) => {
    await open(page, context, baseURL!, '/projects', { locale: 'ar' });
    await expect(page.getByRole('heading', { level: 1, name: 'المشاريع' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expectNoSeriousA11yViolations(page);
  });

  test('has no serious a11y violations in English', async ({ page, context, baseURL }) => {
    await open(page, context, baseURL!, '/projects');
    await expect(page.getByTestId('project-row').first()).toBeVisible();
    await expectNoSeriousA11yViolations(page);
  });
});

test.describe('New project', () => {
  test('blank project: validate, create as draft, activate', async ({ page, context, baseURL }) => {
    await open(page, context, baseURL!, '/projects/new');
    await expect(page.getByTestId('wizard-step-title')).toHaveText('How do you want to start?');
    await expectNoSeriousA11yViolations(page);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('Enter a project name.')).toBeVisible();
    await expect(
      page.getByText('Use 2 to 6 letters or digits, starting with a letter.'),
    ).toBeVisible();

    await fillDetails(page, 'brand');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Add phase' }).click();
    await page.getByLabel('Phase name', { exact: true }).fill('Research');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByTestId('review')).toContainText('BRAND');
    await page.getByRole('button', { name: 'Create project' }).click();

    await expect(page).toHaveURL(/\/projects\/[^/]+\/overview$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Brand refresh' })).toBeVisible();
    await expect(page.getByTestId('project-status')).toHaveText('Draft');
    await expect(page.getByTestId('brief-timeline')).toBeVisible();

    await page.getByTestId('transition-active').click();
    await confirmDialog(page, 'Activate').click();
    await expect(page.getByTestId('project-status')).toHaveText('Active');
  });

  test('from a template: the plan is filled in', async ({ page, context, baseURL }) => {
    await open(page, context, baseURL!, '/projects/new');
    await page.getByRole('radio', { name: /Website build/ }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await fillDetails(page, 'site');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByTestId('plan-preview')).toContainText('Discovery');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(page).toHaveURL(/\/overview$/);
    await expect(page.getByTestId('milestone-row')).toHaveCount(3);
    await expect(page.getByTestId('deliverable-row')).toHaveCount(3);
  });

  test('a code that is already used sends you back to fix it', async ({
    page,
    context,
    baseURL,
  }) => {
    await open(page, context, baseURL!, '/projects/new');
    await page.getByRole('button', { name: 'Continue' }).click();
    await fillDetails(page, 'web');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(
      page.getByText('That project code is already used. Choose another.'),
    ).toBeVisible();
    await expect(page.getByTestId('wizard-step-title')).toHaveText('Project details');
  });

  test('wizard works in Arabic', async ({ page, context, baseURL }) => {
    await open(page, context, baseURL!, '/projects/new', { locale: 'ar' });
    await expect(page.getByRole('heading', { level: 1, name: 'مشروع جديد' })).toBeVisible();
    await expect(page.getByTestId('wizard-step-title')).toHaveText('كيف تريد أن تبدأ؟');
    await expectNoSeriousA11yViolations(page);
  });
});

test.describe('Project overview', () => {
  async function openWeb(
    page: Page,
    context: BrowserContext,
    baseURL: string,
    opts: { locale?: Locale } = {},
  ) {
    await open(page, context, baseURL, '/projects', opts);
    await page
      .getByTestId('project-row')
      .filter({ hasText: 'WEB' })
      .getByRole('link')
      .first()
      .click();
    await expect(page.getByTestId('project-overview')).toBeVisible();
  }

  test('a team member gets another role in place, on a phone too', async ({
    page,
    context,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await openWeb(page, context, baseURL!);
    const list = page.getByTestId('member-list');
    const role = list.getByTestId(/^member-role-/).first();
    await role.click();
    await page.getByRole('option', { name: 'Approver', exact: true }).click();
    await expect(page.getByText(/ is now Approver$/)).toBeVisible();
    await expect(role).toContainText('Approver');
    await page.reload();
    await expect(role).toContainText('Approver');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await expectNoSeriousA11yViolations(page);
  });

  test('delivery is gated by required deliverables; delivering then archiving makes it read-only', async ({
    page,
    context,
    baseURL,
  }) => {
    await openWeb(page, context, baseURL!);
    await expect(page.getByRole('heading', { level: 1, name: 'Website redesign' })).toBeVisible();
    await expect(page.getByTestId('kpi-progress')).toContainText('—');
    await expect(page.getByTestId('delivery-gate')).toContainText(
      '1 required deliverable is still open.',
    );
    await expectNoSeriousA11yViolations(page);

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
    await expect(page.getByTestId('kpi-milestones')).toContainText('1/2');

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
  });

  test('an archived project opens read-only straight from the list', async ({
    page,
    context,
    baseURL,
  }) => {
    await open(page, context, baseURL!, '/projects?status=archived');
    await page.getByRole('link', { name: /Legacy migration/ }).click();
    await expect(page.getByTestId('readonly-banner')).toBeVisible();
    await expect(page.getByTestId('project-status')).toHaveText('Archived');
  });

  test('renders in Arabic with no serious a11y violations', async ({ page, context, baseURL }) => {
    await openWeb(page, context, baseURL!, { locale: 'ar' });
    await expect(page.getByRole('heading', { level: 1, name: 'إعادة تصميم الموقع' })).toBeVisible();
    await expectNoSeriousA11yViolations(page);
  });

  test('an unknown project shows a not-found state', async ({ page, context, baseURL }) => {
    await open(page, context, baseURL!, '/projects/00000000-0000-4000-8000-00000000dead/overview');
    await expect(page.getByRole('heading', { name: 'Project not found' })).toBeVisible();
    await page.getByRole('link', { name: 'Back to projects' }).click();
    await expect(page).toHaveURL(/\/projects$/);
  });
});
