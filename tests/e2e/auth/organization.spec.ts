import { execFileSync } from 'node:child_process';
import { expect, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { ready } from '../shell/helpers';

/**
 * /organization/* against the REAL stack: Keycloak session -> web server actions -> API with RLS -> Postgres.
 * Nothing is mocked and no mock cookie is involved. Runs in the `auth` project (E2E_STACK=1, started by
 * `node scripts/e2e-stack.mjs --only=auth`). Seed: Org A has Owner A (owner) and Member A (employee).
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const PASSWORD = 'Passw0rd!';
const MAILPIT = `http://localhost:${process.env.MAILPIT_UI_PORT ?? '8025'}`;
/** Every address the invite-dialog test creates ends with this, so cleanup is a precise DELETE. */
const MARK = '@dialog-e2e.test';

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
      '-v',
      'ON_ERROR_STOP=1',
      '-t',
      '-A',
      '-c',
      statement,
    ],
    { stdio: 'pipe' },
  )
    .toString()
    .trim();
}
const auditCount = (operation: string) =>
  Number(
    psql(
      `SELECT count(*) FROM audit_logs WHERE operation='${operation}' AND actor_user_id=(SELECT id FROM users WHERE email='ownera@orga.test')`,
    ),
  );
const memberStatus = (email: string) =>
  psql(
    `SELECT status FROM memberships WHERE user_id=(SELECT id FROM users WHERE email='${email}')`,
  );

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

function restore(): void {
  psql(
    `UPDATE memberships SET status='active' WHERE user_id=(SELECT id FROM users WHERE email='membera@orga.test')`,
  );
  psql(
    `DELETE FROM membership_role_grants WHERE membership_id=(SELECT m.id FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.email='membera@orga.test') AND role_id IN (SELECT id FROM roles WHERE key='executive')`,
  );
}
test.beforeAll(restore);
test.afterAll(() => {
  try {
    psql(`DELETE FROM invitations WHERE email LIKE '%${MARK}'`);
    restore();
  } catch {
    /* stack already down */
  }
});

const rowOf = (page: Page, name: string) =>
  page.getByTestId('member-row').filter({ hasText: name });

test.describe('Organization area with a real Keycloak session', () => {
  test('owner lists the real members of their organization only', async ({ page }) => {
    await signIn(page, 'ownerA@orga.test');
    await page.goto('/organization/members');
    await ready(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible();
    await expect(rowOf(page, 'Owner A')).toContainText('Owner');
    await expect(rowOf(page, 'Member A')).toContainText('Employee');
    await expect(page.getByText('Owner B')).toHaveCount(0); // Org B never leaks
    await expect(page.getByText('layla@acme.test')).toHaveCount(0); // and this is not the dev mock data
    await page.context().clearCookies();
  });

  test('changing a role works and is audited; revoking it is audited too', async ({ page }) => {
    const grants = auditCount('grant.create');
    const revokes = auditCount('grant.revoke');
    await signIn(page, 'ownerA@orga.test');
    await page.goto('/organization/members');
    await ready(page);
    await rowOf(page, 'Member A').getByRole('button', { name: 'Actions for Member A' }).click();
    await page.getByRole('menuitem', { name: 'Manage roles' }).click();
    const dialog = page.getByRole('dialog', { name: /Roles of Member A/ });
    await expect(dialog.getByTestId('grant-row')).toHaveCount(1);
    await dialog.getByRole('combobox', { name: 'Role' }).click();
    await page.getByRole('option', { name: 'Executive' }).click();
    await dialog.getByRole('button', { name: 'Grant role' }).click();
    await expect(dialog.getByTestId('grant-row')).toHaveCount(2);
    expect(auditCount('grant.create')).toBe(grants + 1);
    expect(
      psql(`SELECT count(*) FROM outbox_events WHERE event_type='member.grant_created'`),
    ).not.toBe('0');

    await dialog
      .getByTestId('grant-row')
      .filter({ hasText: 'Executive' })
      .getByRole('button', { name: 'Revoke' })
      .click();
    await page.locator('[data-ok]').click();
    await expect(dialog.getByTestId('grant-row')).toHaveCount(1);
    expect(auditCount('grant.revoke')).toBe(revokes + 1);
    await page.context().clearCookies();
  });

  test('suspending needs a confirmation and takes effect in the database', async ({ page }) => {
    const before = auditCount('member.suspend');
    await signIn(page, 'ownerA@orga.test');
    await page.goto('/organization/members');
    await ready(page);
    await rowOf(page, 'Member A').getByRole('button', { name: 'Actions for Member A' }).click();
    await page.getByRole('menuitem', { name: 'Suspend' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Suspend Member A?');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(memberStatus('membera@orga.test')).toBe('active'); // cancelling changes nothing

    await rowOf(page, 'Member A').getByRole('button', { name: 'Actions for Member A' }).click();
    await page.getByRole('menuitem', { name: 'Suspend' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Suspend' }).click();
    await expect(rowOf(page, 'Member A').getByText('Suspended')).toBeVisible();
    expect(memberStatus('membera@orga.test')).toBe('suspended');
    expect(auditCount('member.suspend')).toBe(before + 1);

    await rowOf(page, 'Member A').getByRole('button', { name: 'Actions for Member A' }).click();
    await page.getByRole('menuitem', { name: 'Reactivate' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Reactivate' }).click();
    await expect(rowOf(page, 'Member A').getByText('Active', { exact: true })).toBeVisible();
    expect(memberStatus('membera@orga.test')).toBe('active');
    await page.context().clearCookies();
  });

  test('the owner invites a member from the members page through the dialog', async ({ page }) => {
    const invites = auditCount('member.invite');
    const typed = `Dialog.Invitee${MARK}`;
    const stored = typed.toLowerCase();
    await signIn(page, 'ownerA@orga.test');
    await page.goto('/organization/members');
    await ready(page);
    await page.getByRole('button', { name: 'Invite member' }).click();
    const dialog = page.getByRole('dialog', { name: 'Invite a member' });

    // Scope follows the role: Executive may be granted organization-wide, Employee only within one department.
    await dialog.getByRole('combobox', { name: /^Role/ }).click();
    await page.getByRole('option', { name: 'Executive' }).click();
    await expect(dialog.getByRole('combobox', { name: 'Access to' })).toContainText(
      'Whole organization',
    );
    await dialog.getByRole('combobox', { name: /^Role/ }).click();
    await page.getByRole('option', { name: 'Employee' }).click();
    await expect(dialog.getByRole('combobox', { name: 'Access to' })).toContainText(
      'One department',
    );
    await dialog.getByRole('combobox', { name: /Choose a department/ }).click();
    await page.getByRole('option').first().click();

    // Typed in mixed case: e-mail addresses are normalized to lowercase where they enter the system.
    await dialog.getByLabel(/Email address/).fill(typed);
    await dialog.getByRole('button', { name: 'Send invitation' }).click();
    const link = await dialog.getByTestId('invite-link').inputValue();
    expect(link).toMatch(/\/invites\/[A-Za-z0-9_-]{43,}$/);

    expect(
      psql(
        `SELECT count(*) FROM invitations WHERE email = '${stored}' AND accepted_at IS NULL AND revoked_at IS NULL`,
      ),
    ).toBe('1');
    expect(
      psql(
        `SELECT count(*) FROM invitations WHERE lower(email) = '${stored}' AND email <> '${stored}'`,
      ),
    ).toBe('0');
    expect(auditCount('member.invite')).toBe(invites + 1);

    // The real worker delivers it (outbox -> queue -> SMTP -> Mailpit) with the very link the owner saw.
    const deadline = Date.now() + 30_000;
    let text = '';
    while (!text && Date.now() < deadline) {
      const found = (await (
        await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${stored}`)}`)
      ).json()) as {
        messages?: { ID: string }[];
      };
      const id = found.messages?.[0]?.ID;
      if (id)
        text = ((await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json()) as { Text: string })
          .Text;
      else await new Promise((r) => setTimeout(r, 500));
    }
    expect(text, `no invitation e-mail for ${stored} in Mailpit`).toContain(link);
    await dialog.getByRole('button', { name: 'Done' }).click();

    // An existing member is refused inline and nothing is stored.
    await page.getByRole('button', { name: 'Invite member' }).click();
    const again = page.getByRole('dialog', { name: 'Invite a member' });
    await again.getByLabel(/Email address/).fill('MemberA@orga.test');
    await again.getByRole('combobox', { name: /^Role/ }).click();
    await page.getByRole('option', { name: 'Employee' }).click();
    await again.getByRole('combobox', { name: /Choose a department/ }).click();
    await page.getByRole('option').first().click();
    await again.getByRole('button', { name: 'Send invitation' }).click();
    await expect(again.getByRole('alert')).toContainText('This person is already a member.');
    expect(psql(`SELECT count(*) FROM invitations WHERE email = 'membera@orga.test'`)).toBe('0');
    await page.context().clearCookies();
  });

  test('a non-owner cannot see members, and a read-only role cannot transfer ownership', async ({
    page,
  }) => {
    await signIn(page, 'memberA@orga.test');
    await page.goto('/organization/members');
    await ready(page);
    await expect(page.getByRole('heading', { name: "You don't have access" }).last()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Transfer ownership' })).toHaveCount(0);
    await page.context().clearCookies();

    // Give Member A an Executive role (can read members, cannot own): the page opens but transfer is denied.
    psql(
      `INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type) SELECT m.organization_id, m.id, r.id, 'organization' FROM memberships m JOIN users u ON u.id=m.user_id JOIN roles r ON r.organization_id=m.organization_id AND r.key='executive' WHERE u.email='membera@orga.test'`,
    );
    await signIn(page, 'memberA@orga.test');
    await page.goto('/organization/members');
    await ready(page);
    await expect(rowOf(page, 'Owner A')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Transfer ownership' })).toBeDisabled();
    await expect(page.getByText('Only an owner can transfer ownership.').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Actions for Owner A' })).toHaveCount(0); // no suspend/remove rights
    await page.context().clearCookies();
  });
});
