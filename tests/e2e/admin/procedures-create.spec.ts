import { expect } from '@playwright/test';
import { test } from '../fixtures';
import { DESKTOP, psql, q, signInContext } from '../journey-helpers';
import { ready } from '../shell/helpers';
import { pickDate } from '../ui-controls';

/**
 * Delivery procedures (v1.2, task 4) against the real stack: the owner creates a project through the wizard with the
 * T2 procedure, merges S4 into S3 with a reason, and lands on the new project. The stages are checked in the database.
 */
const OWNER = 'ownerA@orga.test';

test('create a T2 project with the wizard and merge S4 into S3', async ({ browser }) => {
  const context = await signInContext(browser, OWNER, 'en', DESKTOP);
  const page = await context.newPage();
  const code = `W${Math.random()
    .toString(36)
    .slice(2, 6)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, 'X')}`;
  await page.goto('/projects/new');
  await ready(page);

  // The switch input is visually hidden behind its styled label: click the label, then check the state.
  await page.locator('label.x-switch', { has: page.getByTestId('use-procedure') }).click();
  await expect(page.getByTestId('use-procedure')).toBeChecked();
  await page.getByRole('button', { name: 'Continue' }).click();

  await page.getByLabel(/Project name/).fill('Partner portal');
  await page.getByLabel(/Project code/).fill(code);
  await pickDate(page.getByLabel(/Start date/), '2027-01-04');
  await pickDate(page.getByLabel(/Target date/), '2027-05-28');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByTestId('wizard-step-title')).toHaveText('Delivery procedure');
  await page
    .getByTestId('procedure-brief')
    .fill('A partner portal with a dashboard and a small website.');
  // The ranking (AI when it answers usefully, keyword rules otherwise) offers the top three with their scores.
  await page.getByTestId('procedure-suggest').click();
  await expect(page.getByTestId('ranking-item')).toHaveCount(3);
  await expect(page.getByTestId('ranking-source')).toBeVisible();
  await page.locator('[data-testid="procedure-option"][data-code="T2"]').click();
  await page.getByTestId('procedure-reason').fill('A web portal for partners');
  await page.locator('label.x-switch', { has: page.getByTestId('procedure-merge-S4') }).click();
  await expect(page.getByTestId('procedure-merge-S4')).toBeChecked();
  await page.getByTestId('procedure-merge-S4-reason').fill('Small site, one service');
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByTestId('review-template')).toContainText('T2');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}\/overview$/);

  const projectId = psql(`SELECT id FROM projects WHERE code = ${q(code)}`);
  // The ranking that was shown is stored with the choice and its reason.
  expect(
    psql(
      `SELECT chosen_code || ':' || chosen_reason FROM template_recommendations WHERE project_id = ${q(projectId)}`,
    ),
  ).toBe('T2:A web portal for partners');
  expect(psql(`SELECT procedure_primary_code FROM projects WHERE id = ${q(projectId)}`)).toBe('T2');
  expect(
    psql(
      `SELECT status || ':' || weight FROM project_stages WHERE project_id = ${q(projectId)} AND code = 'S4'`,
    ),
  ).toBe('merged:0');
  expect(
    psql(`SELECT weight FROM project_stages WHERE project_id = ${q(projectId)} AND code = 'S7'`),
  ).toBe('36'); // 31 for the build + 5 from the merged S4
  expect(
    psql(
      `SELECT reason FROM tailoring_logs WHERE project_id = ${q(projectId)} AND action = 'merge'`,
    ),
  ).toBe('Small site, one service');
  await context.close();
});
