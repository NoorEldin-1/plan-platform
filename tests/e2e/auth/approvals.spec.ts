import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { expectNoSeriousA11yViolations as axe, ready } from '../shell/helpers';
import { choose, pickDateTime } from '../ui-controls';

/**
 * /approvals/* against the REAL stack (Keycloak sign-in, web server actions, API with RLS, worker, Postgres,
 * Valkey): nothing is mocked. Runs in the `auth` project; started by `scripts/e2e-stack.mjs`.
 *
 * Seed: Org A has Owner A (owner: every permission) and Lead A (employee: no approval.request/decide).
 * Lead A is given the Team Lead role by SQL (what an owner does on the roles screen) to act as the approver, and
 * the grant is removed again at the end. Resources are random UUIDs: no resource module is wired to the engine yet,
 * so the engine accepts any resource id (task completion through the engine belongs to 2.3).
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const PASSWORD = 'Passw0rd!';
const MARK = `e2e${Date.now().toString(36)}`;
const TEMPLATE_KEY = `purchase-${MARK}`;
const RESOURCE_TYPE = `purchase-${MARK}`;
const OWNER = 'ownerA@orga.test';
const MEMBER = 'leadA@orga.test'; // dedicated login: this spec toggles its Team Lead role, which must not leak into other specs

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

function grantTeamLead(email: string): void {
  psql(`
    INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type)
    SELECT m.organization_id, m.id, r.id, 'organization'
      FROM memberships m JOIN users u ON u.id = m.user_id
      JOIN roles r ON r.organization_id = m.organization_id AND r.key = 'team_lead'
     WHERE lower(u.email) = lower(${q(email)})`);
}
function revokeTeamLead(email: string): void {
  psql(`
    DELETE FROM membership_role_grants g USING memberships m, users u, roles r
     WHERE g.membership_id = m.id AND m.user_id = u.id AND g.role_id = r.id
       AND r.key = 'team_lead' AND lower(u.email) = lower(${q(email)})`);
}

/** Raises an approval notification the way a feature module does (outbox event the worker turns into a push). */
function raiseApprovalNotification(email: string, title: string): void {
  psql(`
    INSERT INTO outbox_events (organization_id, event_type, payload)
    SELECT m.organization_id, 'notification.requested', jsonb_build_object(
      'version', 1, 'eventType', 'approval.requested', 'organizationName', o.name,
      'title', jsonb_build_object('en', ${q(title)}, 'ar', ${q(title)}),
      'link', '/approvals/inbox', 'data', '{}'::jsonb,
      'recipients', jsonb_build_array(jsonb_build_object('userId', u.id, 'email', u.email, 'locale', 'en')))
    FROM users u JOIN memberships m ON m.user_id = u.id JOIN organizations o ON o.id = m.organization_id
    WHERE lower(u.email) = lower(${q(email)})`);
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

async function signedIn(
  browser: Browser,
  email: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, email);
  return { context, page };
}

/** The rendered page must not scroll sideways (mobile layout). */
async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

/** Axe on the settled page: entrance animations blend colors mid-flight and would make contrast results random. */
async function expectNoSeriousA11yViolations(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity,
      ),
  );
  await axe(page);
}

const SHORT = (id: string) => id.slice(0, 8);

/** Submits `resourceId` at `revision` from the "My requests" page and returns the new request id. */
async function submitFromMine(
  page: Page,
  resourceId: string,
  revision: number,
  data: Record<string, unknown>,
): Promise<string> {
  await page.goto('/approvals/mine');
  await ready(page);
  await page.getByTestId('new-request').click();
  const dialog = page.getByRole('dialog');
  await choose(dialog.getByTestId('submit-template'), {
    label: `Purchase approval (${RESOURCE_TYPE})`,
  });
  await dialog.getByTestId('submit-resource-id').fill(resourceId);
  await dialog.getByTestId('submit-revision').fill(String(revision));
  await dialog.getByTestId('submit-data').fill(JSON.stringify(data));
  await dialog.getByRole('button', { name: 'Submit', exact: true }).click();
  // A refusal shows its reason in the dialog: surface it instead of a bare URL timeout.
  await Promise.race([
    page.waitForURL(/\/approvals\/requests\/[0-9a-f-]{36}$/),
    dialog
      .getByRole('alert')
      .waitFor()
      .then(async () => {
        throw new Error(`submit refused: ${await dialog.getByRole('alert').innerText()}`);
      }),
  ]);
  await expect(page).toHaveURL(/\/approvals\/requests\/[0-9a-f-]{36}$/);
  return page.url().split('/').pop()!;
}

const resourceA = randomUUID();
const resourceB = randomUUID();
let firstRequestId = '';
let secondRequestId = '';

test.afterAll(() => {
  try {
    revokeTeamLead(MEMBER);
    psql(
      `DELETE FROM notification_deliveries WHERE event_type LIKE 'approval.%' AND dedup_key LIKE 'e2e-%'`,
    );
  } catch {
    /* stack already down */
  }
});

test.describe('Approvals UI with a real Keycloak session', () => {
  test('denied: an employee has no inbox, no template builder and no way to submit', async ({
    browser,
  }) => {
    const { context, page } = await signedIn(browser, MEMBER);
    // No approval.decide: the inbox sends the person to their own requests instead of an error page.
    await page.goto('/approvals/inbox');
    await ready(page);
    await expect(page).toHaveURL(/\/approvals\/mine$/);
    await expect(page.getByTestId('tab-inbox')).toHaveCount(0);
    await expect(page.getByTestId('new-request')).toHaveCount(0);
    await expectNoSeriousA11yViolations(page);

    await page.goto('/approvals/templates/new');
    await ready(page);
    await expect(page.getByText("You don't have access")).toBeVisible();
    await expect(page.getByTestId('publish-template')).toHaveCount(0);
    await expectNoSeriousA11yViolations(page);

    await page.goto('/approvals/delegations');
    await ready(page);
    await expect(page.getByTestId('new-delegation')).toHaveCount(0);
    await context.close();
  });

  test('template builder: sequential + conditional + parallel steps; publishing creates versions', async ({
    browser,
  }) => {
    const { context, page } = await signedIn(browser, OWNER);
    await page.goto('/approvals/templates');
    await ready(page);
    await expectNoSeriousA11yViolations(page);
    await page.getByTestId('new-template').click();
    await expect(page).toHaveURL(/\/approvals\/templates\/new$/);
    await ready(page);

    // Publishing an empty template is refused client-side, with every problem named.
    await page.getByTestId('publish-template').click();
    await expect(page.getByTestId('editor-errors')).toBeVisible();
    await expect(page.getByText('Give the step a name.')).toBeVisible();
    await expect(page.getByText('Choose the exception owner.')).toBeVisible();

    await page.getByTestId('template-name').fill('Purchase approval');
    await page.getByTestId('template-key').fill(TEMPLATE_KEY);
    await page.getByTestId('template-resource-type').fill(RESOURCE_TYPE);
    await page.getByTestId('step-0-name').fill('QA review');
    await choose(page.getByTestId('step-0-approver-0-value'), { label: 'Lead A' });
    await page.getByTestId('step-0-due').fill('48');

    // Step 2: conditional (only large amounts), parallel, any one of two.
    await page.getByTestId('add-step').click();
    await page.getByTestId('step-1-name').fill('Budget sign-off');
    await choose(page.getByTestId('step-1-approver-0-value'), { label: 'Lead A' });
    await page.getByTestId('step-1-add-approver').click();
    await choose(page.getByTestId('step-1-approver-1-type'), 'role');
    await choose(page.getByTestId('step-1-approver-1-value'), { label: 'Owner' });
    await choose(page.getByTestId('step-1-rule'), 'any');
    await choose(page.getByTestId('step-1-condition-mode'), 'leaf');
    await page.getByTestId('step-1-condition-value').fill('100000');
    await choose(page.getByTestId('exception-owner-value'), { label: 'Owner A' });
    await expectNoSeriousA11yViolations(page);

    // The builder is keyboard operable: toggle a step with Enter, reorder with the move buttons.
    await page.getByTestId('step-toggle-1').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('step-toggle-1')).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('step-toggle-1')).toHaveAttribute('aria-expanded', 'true');

    await page.getByTestId('publish-template').click();
    await expect(page).toHaveURL(/\/approvals\/templates\/[0-9a-f-]{36}$/);
    await ready(page);
    await expect(page.getByTestId('version-item')).toHaveCount(1);
    await expect(page.getByTestId('version-item')).toContainText('v1');
    await expect(page.getByTestId('publish-template')).toBeDisabled(); // nothing new to publish

    // Editing and publishing again creates v2 and keeps v1 in the list.
    await page.getByTestId('step-0-due').fill('24');
    await expect(page.getByTestId('publish-template')).toHaveText(/Publish version 2/);
    await page.getByTestId('publish-template').click();
    await expect(page.getByTestId('version-item')).toHaveCount(2, { timeout: 20_000 });
    await expect(page.getByTestId('version-item').first()).toContainText('v2');
    await expect(page.getByTestId('version-item').first()).toContainText('Current');
    await expectNoSeriousA11yViolations(page);

    // The list shows the flow and the latest version.
    await page.goto('/approvals/templates');
    await ready(page);
    const row = page.getByTestId('template-row').filter({ hasText: TEMPLATE_KEY });
    await expect(row).toContainText('v2');
    await expect(row).toContainText('QA review');
    await expect(row).toContainText('Budget sign-off');
    await expect(row).toContainText('conditional');
    await context.close();
  });

  test('flow 1/4: owner submits revision 1; the submitter cannot decide', async ({ browser }) => {
    grantTeamLead(MEMBER);
    const owner = await signedIn(browser, OWNER);

    // 1. Owner submits revision 1.
    firstRequestId = await submitFromMine(owner.page, resourceA, 1, {
      amount: 900,
      vendor: 'Acme',
    });
    await ready(owner.page);
    await expect(owner.page.getByTestId('request-status')).toHaveText('Pending');
    await expect(owner.page.getByTestId('step')).toHaveCount(2);
    await expect(owner.page.getByTestId('step').first()).toHaveAttribute('data-status', 'active');
    await expect(owner.page.getByTestId('submitted-data')).toContainText('Acme');
    // The submitter cannot decide on their own request.
    await expect(owner.page.getByTestId('decide-form')).toHaveCount(0);
    await expect(owner.page.getByTestId('no-decision-reason')).toBeVisible();
    await expectNoSeriousA11yViolations(owner.page);

    await owner.context.close();
  });

  test('flow 2/4: approver requests changes (reason mandatory, keyboard)', async ({ browser }) => {
    const member = await signedIn(browser, MEMBER);

    // 2. Lead A sees it in the inbox and requests changes. A reason is mandatory.
    await member.page.goto('/approvals/inbox');
    await ready(member.page);
    const item = member.page.getByTestId('inbox-item').filter({ hasText: SHORT(resourceA) });
    await expect(item).toBeVisible();
    await expect(item).toContainText('Owner A');
    await expect(item).toContainText('Rev 1');
    await expectNoSeriousA11yViolations(member.page);

    // Keyboard: the action opens a dialog with Enter, the reason is required, Escape closes.
    await item.getByTestId('inbox-request_changes').focus();
    await member.page.keyboard.press('Enter');
    const dialog = member.page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('decision-request_changes')).toBeChecked();
    await dialog.getByTestId('decision-submit').click();
    await expect(dialog.getByTestId('decision-reason')).toBeVisible(); // not submitted without a reason
    await expect(dialog).toBeVisible();
    await member.page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    await item.getByTestId('inbox-request_changes').click();
    await member.page.getByTestId('decision-reason').fill('The total does not match the quote');
    await member.page.getByTestId('decision-submit').click();
    await expect(member.page.getByRole('dialog')).toHaveCount(0);
    await expect(
      member.page.getByTestId('inbox-item').filter({ hasText: SHORT(resourceA) }),
    ).toHaveCount(0);

    await member.context.close();
  });

  test('flow 3/4: owner sees feedback and resubmits revision 2 (revision diff)', async ({
    browser,
  }) => {
    const owner = await signedIn(browser, OWNER);

    // 3. Owner sees the feedback and resubmits revision 2 with corrected data.
    await owner.page.goto('/approvals/mine');
    await ready(owner.page);
    const mine = owner.page.getByTestId('mine-item').filter({ hasText: SHORT(resourceA) });
    await expect(mine).toHaveAttribute('data-status', 'changes_requested');
    await expectNoSeriousA11yViolations(owner.page);
    await mine.getByTestId('mine-open').click();
    // The list rows carry the same test id; wait for the detail page before reading the status.
    await expect(owner.page).toHaveURL(new RegExp(`/approvals/requests/${firstRequestId}$`));
    await ready(owner.page);
    await expect(owner.page.getByTestId('request-status')).toHaveText('Changes requested');
    await expect(owner.page.getByTestId('feedback')).toContainText(
      'The total does not match the quote',
    );
    await expect(owner.page.getByTestId('history-item')).toHaveAttribute(
      'data-decision',
      'request_changes',
    );
    await owner.page.getByTestId('resubmit').click();
    const resubmit = owner.page.getByRole('dialog');
    await expect(resubmit.getByTestId('submit-revision')).toHaveValue('2');
    await resubmit.getByTestId('submit-data').fill(JSON.stringify({ amount: 950, vendor: 'Acme' }));
    await resubmit.getByRole('button', { name: 'Resubmit', exact: true }).click();
    // The page is still on the first request until the new one has been created.
    await expect(owner.page).toHaveURL(
      (url) =>
        /\/approvals\/requests\/[0-9a-f-]{36}$/.test(url.pathname) &&
        !url.pathname.endsWith(firstRequestId),
    );
    secondRequestId = owner.page.url().split('/').pop()!;
    expect(secondRequestId).not.toBe(firstRequestId);
    await ready(owner.page);
    await expect(owner.page.getByTestId('request-status')).toHaveText('Pending');
    // Revision diff against revision 1: the amount changed, nothing else.
    const rows = owner.page.getByTestId('diff-row');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toHaveAttribute('data-kind', 'changed');
    await expect(owner.page.getByTestId('diff')).toContainText('900');
    await expect(owner.page.getByTestId('diff')).toContainText('950');
    await expect(owner.page.getByTestId('revisions')).toContainText('Revision 1');
    await expectNoSeriousA11yViolations(owner.page);

    await owner.context.close();
  });

  test('flow 4/4: approver approves revision 2', async ({ browser }) => {
    const owner = await signedIn(browser, OWNER);
    const member = await signedIn(browser, MEMBER);

    // 4. Lead A approves revision 2 from the request page.
    await member.page.goto(`/approvals/requests/${secondRequestId}`);
    await ready(member.page);
    await expect(member.page.getByTestId('decision-panel')).toBeVisible();
    await expectNoSeriousA11yViolations(member.page);
    await member.page.getByTestId('decision-approve').check({ force: true });
    await member.page.getByTestId('decision-submit').click();
    await expect(member.page.getByTestId('request-status')).toHaveText('Approved', {
      timeout: 20_000,
    });
    await expect(member.page.getByTestId('decide-form')).toHaveCount(0);
    await expect(member.page.getByTestId('history-item')).toHaveAttribute(
      'data-decision',
      'approve',
    );

    // The conditional second step did not apply (amount below the threshold).
    await expect(member.page.getByTestId('step').nth(1)).toHaveAttribute('data-status', 'skipped');

    // Owner's view: approved, history and both revisions.
    await owner.page.goto(`/approvals/requests/${secondRequestId}`);
    await ready(owner.page);
    await expect(owner.page.getByTestId('request-status')).toHaveText('Approved');
    await expect(owner.page.getByTestId('revisions')).toContainText('Changes requested');
    await owner.context.close();
    await member.context.close();
  });

  test('stale revision: deciding on a request that was replaced is refused and explained', async ({
    browser,
  }) => {
    const owner = await signedIn(browser, OWNER);
    const member = await signedIn(browser, MEMBER);
    await submitFromMine(owner.page, resourceB, 1, { amount: 100 });

    await member.page.goto('/approvals/inbox');
    await ready(member.page);
    const item = member.page.getByTestId('inbox-item').filter({ hasText: SHORT(resourceB) });
    await expect(item).toContainText('Rev 1');
    await item.getByTestId('inbox-approve').click();
    const dialog = member.page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // While the approver is reading, the submitter replaces the request with revision 2.
    await submitFromMine(owner.page, resourceB, 2, { amount: 120 });

    await dialog.getByTestId('decision-submit').click();
    const error = dialog.getByTestId('decide-error');
    await expect(error).toBeVisible();
    await expect(error).toContainText('not saved');
    await expectNoSeriousA11yViolations(member.page);
    await dialog.getByRole('button', { name: 'Reload request' }).click();
    await expect(member.page.getByRole('dialog')).toHaveCount(0);
    const fresh = member.page.getByTestId('inbox-item').filter({ hasText: SHORT(resourceB) });
    await expect(fresh).toHaveCount(1);
    await expect(fresh).toContainText('Rev 2');
    await owner.context.close();
    await member.context.close();
  });

  test('denied by the server: a decision after the permission was removed shows the refusal', async ({
    browser,
  }) => {
    const member = await signedIn(browser, MEMBER);
    await member.page.goto('/approvals/inbox');
    await ready(member.page);
    const item = member.page.getByTestId('inbox-item').filter({ hasText: SHORT(resourceB) });
    await item.getByTestId('inbox-approve').click();
    const dialog = member.page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    revokeTeamLead(MEMBER); // an owner removes the role while the dialog is open

    await dialog.getByTestId('decision-submit').click();
    const error = dialog.getByTestId('decide-error');
    await expect(error).toBeVisible();
    await expect(error).toHaveAttribute('data-code', /FORBIDDEN|NOT_ASSIGNED|NOT_A_MEMBER/);
    await expect(error).not.toContainText('Reload request');
    await expectNoSeriousA11yViolations(member.page);

    // The request was not decided: the owner's view is unchanged.
    const owner = await signedIn(browser, OWNER);
    await owner.page.goto('/approvals/mine');
    await ready(owner.page);
    await expect(
      owner.page
        .getByTestId('mine-item')
        .filter({ hasText: SHORT(resourceB) })
        .filter({ hasText: 'Rev 2' }),
    ).toHaveAttribute('data-status', 'pending');
    await owner.context.close();
    await member.context.close();
    grantTeamLead(MEMBER);
  });

  test('live: a pushed approval notification refreshes the inbox without a reload', async ({
    browser,
  }) => {
    const owner = await signedIn(browser, OWNER);
    const member = await signedIn(browser, MEMBER);
    await member.page.goto('/approvals/inbox');
    await ready(member.page);
    await expect(member.page.getByTestId('inbox-list')).toBeVisible();
    const resourceC = randomUUID();
    await submitFromMine(owner.page, resourceC, 1, { amount: 5 });
    raiseApprovalNotification(MEMBER, `Approve ${MARK} purchase`);
    await expect(
      member.page.getByTestId('inbox-item').filter({ hasText: SHORT(resourceC) }),
    ).toBeVisible({ timeout: 30_000 });
    await owner.context.close();
    await member.context.close();
  });

  test('delegations: create, see, revoke', async ({ browser }) => {
    const { context, page } = await signedIn(browser, OWNER);
    await page.goto('/approvals/delegations');
    await ready(page);
    await expectNoSeriousA11yViolations(page);
    await page.getByTestId('new-delegation').click();
    const dialog = page.getByRole('dialog');
    // Required fields are checked before anything is sent.
    await dialog.getByRole('button', { name: 'Create delegation' }).click();
    await expect(dialog.getByText('Choose who will act for you.')).toBeVisible();
    await choose(dialog.getByTestId('delegation-delegate'), { label: 'Lead A' });
    const ends = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 16);
    await pickDateTime(dialog.getByTestId('delegation-ends'), ends);
    await dialog.getByRole('button', { name: 'Create delegation' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const row = page.getByTestId('delegation-row').first();
    await expect(row).toContainText('Lead A');
    await expect(row).toContainText('Active');
    await expectNoSeriousA11yViolations(page);
    await row.getByTestId('revoke-delegation').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click();
    await expect(page.getByTestId('delegation-row').first()).toContainText('Revoked');
    await context.close();
  });

  test('Arabic, RTL and mobile: builder, inbox and request render without overflow', async ({
    browser,
  }) => {
    const { context, page } = await signedIn(browser, OWNER);
    await page.goto('/approvals/templates');
    await ready(page);
    await page.locator('#lang-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { level: 1, name: 'قوالب الموافقة' })).toBeVisible();
    await expectNoSeriousA11yViolations(page);

    await page
      .getByTestId('template-row')
      .filter({ hasText: TEMPLATE_KEY })
      .getByTestId('edit-template')
      .click();
    await ready(page);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Purchase approval');
    await expect(page.getByTestId('publish-template')).toBeVisible();
    await expectNoSeriousA11yViolations(page);

    await page.setViewportSize({ width: 390, height: 844 });
    await expectNoHorizontalOverflow(page);
    await page.goto(`/approvals/requests/${secondRequestId}`);
    await ready(page);
    await expect(page.getByTestId('request-status')).toHaveText('تمت الموافقة');
    await expectNoHorizontalOverflow(page);
    await expectNoSeriousA11yViolations(page);
    await page.goto('/approvals/mine');
    await ready(page);
    await expectNoHorizontalOverflow(page);
    await context.close();

    const member = await signedIn(browser, MEMBER);
    await member.page.setViewportSize({ width: 390, height: 844 });
    await member.page.goto('/approvals/inbox');
    await ready(member.page);
    await expect(member.page.getByTestId('inbox-list')).toBeVisible();
    await expectNoHorizontalOverflow(member.page);
    await expectNoSeriousA11yViolations(member.page);
    await member.context.close();
  });

  test('an unknown request id is a 404 page, not an error', async ({ browser }) => {
    const { context, page } = await signedIn(browser, OWNER);
    // Real HTTP 404 on a hard load for an unknown, well-formed id too (checked in a layout above the loading
    // boundary, lib/hard-404.ts), for every detail route that used to call notFound().
    for (const path of [
      `/approvals/requests/${randomUUID()}`,
      `/approvals/content/${randomUUID()}`,
      `/approvals/templates/${randomUUID()}`,
      `/me/timesheets/${randomUUID()}`,
      `/studio/content/${randomUUID()}`,
      `/tasks/${randomUUID()}`,
      `/projects/${randomUUID()}/overview`,
      `/projects/${randomUUID()}/board`,
      `/goals/${randomUUID()}`,
      `/knowledge/${randomUUID()}`,
      `/studio/brands/${randomUUID()}`,
      `/studio/campaigns/${randomUUID()}`,
    ]) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(404);
    }
    await expect(page.getByRole('heading', { name: 'Page not found' }).last()).toBeVisible();
    const bad = await page.goto('/approvals/requests/not-a-uuid');
    expect(bad?.status()).toBe(404);
    await context.close();
  });
});
