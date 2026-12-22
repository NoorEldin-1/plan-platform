import { expect, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { DESKTOP, PHONE, expectNoOverflow, psql, q, signInContext } from '../journey-helpers';
import { ready } from '../shell/helpers';
import { pickDate } from '../ui-controls';

/**
 * Delivery procedures (v1.2, task 7): tailoring a running project from the Work page becomes a change request;
 * the stages stay as they are until it is approved. Approval applying the merge (S10 merged, its weight on S7, the
 * log row linked to the change request) is covered by the API integration tests. Runs in organization B, whose
 * change-request approval template no other spec archives.
 */
const OWNER = 'ownerB@orgb.test';

test.describe.serial('procedure tailoring', () => {
  let projectId = '';
  const code = `TL${Math.random()
    .toString(36)
    .slice(2, 6)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, 'X')}`;

  async function openTab(page: Page): Promise<void> {
    await page.goto(`/projects/${projectId}/procedure`);
    await expect(page).toHaveURL(/\/board/); // the old address opens the Work page
    await ready(page);
    await expect(page.getByTestId('work')).toBeVisible();
  }

  test('create a T1 project with the wizard', async ({ browser }) => {
    const context = await signInContext(browser, OWNER, 'en', DESKTOP);
    const page = await context.newPage();
    await page.goto('/projects/new');
    await ready(page);
    await page.locator('label.x-switch', { has: page.getByTestId('use-procedure') }).click();
    await expect(page.getByTestId('use-procedure')).toBeChecked();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByLabel(/Project name/).fill('Internal helpdesk agent');
    await page.getByLabel(/Project code/).fill(code);
    await pickDate(page.getByLabel(/Start date/), '2027-01-04');
    await pickDate(page.getByLabel(/Target date/), '2027-05-28');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByTestId('wizard-step-title')).toHaveText('Delivery procedure');
    await page
      .getByTestId('procedure-brief')
      .fill('An internal AI helpdesk agent for our own support team, no public launch.');
    await page.locator('[data-testid="procedure-option"][data-code="T1"]').click();
    await page.getByTestId('procedure-reason').fill('An internal AI agent');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}\/overview$/);
    projectId = psql(`SELECT id FROM projects WHERE code = ${q(code)}`);
    expect(projectId).toMatch(/^[0-9a-f-]{36}$/);
    await context.close();
  });

  test('request a merge of S10 into an internal demo: a pending change request, stages unchanged', async ({
    browser,
  }) => {
    const context = await signInContext(browser, OWNER, 'en', DESKTOP);
    const page = await context.newPage();
    await openTab(page);
    const s10Before = await page.getByTestId('stage-S10').getAttribute('data-status');
    await page.getByTestId('request-tailoring').click();
    const drawer = page.getByTestId('tailoring-drawer');
    await expect(drawer).toBeVisible();
    await expect(page.getByTestId('tailoring-submit')).toBeDisabled();
    const box = drawer.getByTestId('tailor-S10');
    await drawer.locator('label.x-check', { has: page.getByTestId('tailor-S10') }).click();
    await expect(box).toBeChecked();
    await drawer
      .getByTestId('tailoring-reason')
      .fill('Internal project: an internal demo replaces the launch');
    await page.getByTestId('tailoring-submit').click();
    await expect(page.getByText('Tailoring sent for approval as a change request.')).toBeVisible();
    await expect(drawer).toHaveCount(0);

    expect(
      psql(`SELECT kind || ':' || status FROM change_requests WHERE project_id = ${q(projectId)}`),
    ).toBe('procedure_tailoring:pending');
    // Nothing changes before the approval.
    await expect(page.getByTestId('stage-S10')).toHaveAttribute('data-status', s10Before!);
    expect(
      psql(`SELECT status FROM project_stages WHERE project_id = ${q(projectId)} AND code = 'S10'`),
    ).not.toBe('merged');

    // The change request is listed with the project's change requests, marked as procedure tailoring.
    await page.goto(`/projects/${projectId}/risks`);
    await ready(page);
    await expect(page.getByTestId('cr-kind-tailoring')).toHaveCount(1);
    await context.close();
  });

  test('a required stage cannot be offered; the drawer fits a phone in Arabic', async ({
    browser,
  }) => {
    const context = await signInContext(browser, OWNER, 'ar', PHONE);
    const page = await context.newPage();
    await openTab(page);
    await page.getByTestId('request-tailoring').click();
    const drawer = page.getByTestId('tailoring-drawer');
    await expect(drawer).toBeVisible();
    await expect(drawer.getByTestId('tailor-S4')).toHaveCount(1);
    await expect(drawer.getByTestId('tailor-S10')).toHaveCount(1);
    await expect(drawer.getByTestId('tailor-S11')).toHaveCount(0);
    await expectNoOverflow(page);
    await context.close();
  });
});
