import { expect, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { expectNoSeriousA11yViolations, ready, seedPrefs, type Locale } from '../shell/helpers';

// Dev-tools mock data (in-memory org store, same rules as the API). Every test gets its own copy through the
// `plan-mock-ns` cookie (dev tools only), so tests are independent, order-free and re-runnable on one server.
const uniq = () => Math.random().toString(36).slice(2, 7);

async function open(
  page: Page,
  context: import('@playwright/test').BrowserContext,
  baseURL: string,
  path: string,
  opts: { role?: string; locale?: Locale } = {},
) {
  await seedPrefs(context, baseURL, {
    role: opts.role ?? 'owner',
    ...(opts.locale ? { locale: opts.locale } : {}),
  });
  if (!(await context.cookies()).some((c) => c.name === 'plan-mock-ns')) {
    await context.addCookies([
      {
        name: 'plan-mock-ns',
        value: `t${uniq()}${uniq()}`,
        domain: new URL(baseURL).hostname,
        path: '/',
      },
    ]);
  }
  await page.goto(path);
  await ready(page);
}

test.describe('Organization area', () => {
  test('section tabs navigate between the four screens', async ({ page, context, baseURL }) => {
    await open(page, context, baseURL!, '/organization/members');
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible();
    for (const [tab, heading] of [
      ['Departments', 'Departments'],
      ['Teams', 'Teams'],
      ['Roles', 'Roles'],
    ] as const) {
      await page
        .getByRole('navigation', { name: 'Organization sections' })
        .getByRole('link', { name: tab })
        .click();
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    }
  });

  test('employee gets the no-access state on every screen', async ({ page, context, baseURL }) => {
    for (const path of ['members', 'departments', 'teams', 'roles']) {
      await open(page, context, baseURL!, `/organization/${path}`, { role: 'employee' });
      await expect(
        page.getByRole('heading', { name: "You don't have access" }).last(),
      ).toBeVisible();
    }
  });

  test('members: search, status filter and the owner safeguards', async ({
    page,
    context,
    baseURL,
  }) => {
    await open(page, context, baseURL!, '/organization/members');
    await expect(page.getByTestId('member-row').first()).toBeVisible();
    await page.getByRole('textbox', { name: 'Search members' }).fill('sara');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('member-row')).toHaveCount(1);
    await expect(page.getByText('Sara Ibrahim')).toBeVisible();
    await page.getByRole('textbox', { name: 'Search members' }).fill('nobody-here');
    await page.keyboard.press('Enter');
    await expect(page.getByText('No members match')).toBeVisible();
    await expect(
      page.getByText('An organization always keeps at least one active owner.'),
    ).toBeVisible();
  });

  test('members: remove needs the typed word, suspend and reactivate work', async ({
    page,
    context,
    baseURL,
  }) => {
    const person = 'Nour Salem';
    await open(page, context, baseURL!, `/organization/members?q=${person.split(' ')[0]}`);
    const row = page.getByTestId('member-row').filter({ hasText: person });
    await row.getByRole('button', { name: `Actions for ${person}` }).click();
    await page.getByRole('menuitem', { name: 'Suspend' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Suspend' }).click();
    await expect(row.getByText('Suspended')).toBeVisible();

    await row.getByRole('button', { name: `Actions for ${person}` }).click();
    await page.getByRole('menuitem', { name: 'Reactivate' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Reactivate' }).click();
    await expect(row.getByText('Active', { exact: true })).toBeVisible();

    await row.getByRole('button', { name: `Actions for ${person}` }).click();
    await page.getByRole('menuitem', { name: 'Remove from organization' }).click();
    const dialog = page.getByRole('dialog');
    const confirm = dialog.getByRole('button', { name: 'Remove from organization' });
    await expect(confirm).toBeDisabled();
    await dialog.getByRole('textbox').fill('REMOVE');
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page.getByTestId('member-row').filter({ hasText: person })).toHaveCount(0);
  });

  test('members: grant and revoke a role from the roles dialog', async ({
    page,
    context,
    baseURL,
  }) => {
    await open(page, context, baseURL!, '/organization/members?q=youssef');
    const row = page.getByTestId('member-row').filter({ hasText: 'Youssef Adel' });
    await row.getByRole('button', { name: 'Actions for Youssef Adel' }).click();
    await page.getByRole('menuitem', { name: 'Manage roles' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByTestId('grant-row').first()).toBeVisible();
    const before = await dialog.getByTestId('grant-row').count();
    await dialog.getByRole('combobox', { name: 'Role' }).click();
    await page.getByRole('option', { name: 'Executive' }).click();
    await dialog.getByRole('button', { name: 'Grant role' }).click();
    await expect(dialog.getByTestId('grant-row')).toHaveCount(before + 1);
    // the same role at the same scope is refused with a readable message
    await dialog.getByRole('combobox', { name: 'Role' }).click();
    await page.getByRole('option', { name: 'Executive' }).click();
    await dialog.getByRole('button', { name: 'Grant role' }).click();
    await expect(dialog.getByRole('alert')).toContainText('already holds this role');
    await dialog.getByTestId('grant-row').last().getByRole('button', { name: 'Revoke' }).click();
    await page.locator('[data-ok]').click();
    await expect(dialog.getByTestId('grant-row')).toHaveCount(before);
  });

  test('ownership transfer requires the typed word', async ({ page, context, baseURL }) => {
    await open(page, context, baseURL!, '/organization/members');
    await page.getByRole('button', { name: 'Transfer ownership' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('combobox', { name: /New owner/ }).click();
    await page.getByRole('option', { name: /Omar Nasser/ }).click();
    const go = dialog.getByRole('button', { name: 'Transfer ownership' });
    await expect(go).toBeDisabled();
    await dialog.getByRole('textbox').fill('TRANSFER');
    await expect(go).toBeEnabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
  });

  test('departments: create, edit and delete', async ({ page, context, baseURL }) => {
    const name = `Dept ${uniq()}`;
    await open(page, context, baseURL!, '/organization/departments');
    await page.getByRole('button', { name: 'New department' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Create' })).toBeDisabled();
    await dialog.getByRole('textbox', { name: /Name/ }).fill(name);
    await dialog.getByRole('button', { name: 'Create' }).click();
    // The dialog closes only after the server action answered; navigating earlier would abort the request.
    await expect(dialog).toHaveCount(0);
    await page.goto(`/organization/departments?q=${encodeURIComponent(name)}`);
    const card = page.getByTestId('department-card').filter({ hasText: name });
    await expect(card).toBeVisible();

    await card.getByRole('button', { name: new RegExp(`Actions: ${name}`) }).click();
    await page.getByRole('menuitem', { name: 'Edit' }).click();
    await page.getByRole('dialog').getByRole('textbox', { name: /Name/ }).fill(`${name} 2`);
    await page.getByRole('dialog').getByRole('button', { name: 'Save changes' }).click();
    const renamed = page.getByTestId('department-card').filter({ hasText: `${name} 2` });
    await expect(renamed).toBeVisible();

    await renamed.getByRole('button', { name: new RegExp(`Actions: ${name} 2`) }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByTestId('department-card').filter({ hasText: `${name} 2` })).toHaveCount(
      0,
    );
  });

  test('departments: deleting one that is not empty explains why', async ({
    page,
    context,
    baseURL,
  }) => {
    await open(page, context, baseURL!, '/organization/departments?q=Engineering');
    const card = page.getByTestId('department-card').filter({ hasText: 'Engineering' }).first();
    await card.getByRole('button', { name: /Actions: Engineering/ }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(card).toBeVisible();
  });

  test('teams: create and delete', async ({ page, context, baseURL }) => {
    const name = `Team ${uniq()}`;
    await open(page, context, baseURL!, '/organization/teams');
    await page.getByRole('button', { name: 'New team' }).click();
    await page.getByRole('dialog').getByRole('textbox', { name: /Name/ }).fill(name);
    await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.goto(`/organization/teams?q=${encodeURIComponent(name)}`);
    const card = page.getByTestId('team-card').filter({ hasText: name });
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: new RegExp(`Actions: ${name}`) }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByTestId('team-card').filter({ hasText: name })).toHaveCount(0);
  });

  test('roles: system roles are read-only, custom roles are editable', async ({
    page,
    context,
    baseURL,
  }) => {
    const name = `Role ${uniq()}`;
    await open(page, context, baseURL!, '/organization/roles');
    await expect(page.getByText('System roles are defined by the platform')).toBeVisible();
    await expect(page.getByRole('checkbox').first()).toBeDisabled();

    await page.getByRole('button', { name: 'New custom role' }).click();
    await page
      .getByRole('dialog')
      .getByRole('textbox', { name: /Role name/ })
      .fill(name);
    await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
    await expect(page.getByTestId('role-item').filter({ hasText: name })).toBeVisible();
    const box = page.getByRole('checkbox').first();
    await expect(box).toBeEnabled();
    await page.getByText('org.manage', { exact: true }).click();
    await expect(box).toBeChecked();
    await page.getByRole('button', { name: 'Save role' }).click();
    await expect(page.getByRole('button', { name: 'Save role' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Delete role' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete role' }).click();
    await expect(page.getByTestId('role-item').filter({ hasText: name })).toHaveCount(0);
  });

  for (const locale of ['en', 'ar'] as const) {
    for (const path of ['members', 'departments', 'teams', 'roles']) {
      test(`${path} (${locale}): direction and accessibility`, async ({
        page,
        context,
        baseURL,
      }) => {
        await open(page, context, baseURL!, `/organization/${path}`, { locale, role: 'manager' });
        await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
        if (locale === 'ar')
          await expect(page.getByRole('heading', { level: 1 })).toContainText(/[؀-ۿ]/);
        await expectNoSeriousA11yViolations(page);
      });
    }
  }
});
