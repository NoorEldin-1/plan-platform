import { execFileSync } from 'node:child_process';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { ready, seedPrefs } from '../shell/helpers';

/**
 * Task state machine (task 2.3) against the REAL stack: Keycloak sign-in, web server actions, API with RLS, the
 * database triggers, the approval engine. Fixtures (project, task, a clean file, an approval template) are
 * inserted with SQL like the other auth specs; every transition then goes through the UI and the real API.
 *
 * Journey: submit -> request changes -> resubmit (revision 2) -> pass review into approval -> approve -> completed.
 */
const POSTGRES_CONTAINER = process.env.E2E_POSTGRES_CONTAINER ?? 'plan-postgres-1';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const OWNER = 'ownerA@orga.test';
const MEMBER = 'reviewerA@orga.test'; // dedicated login: this spec grants it Team Lead for the run
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const PROJECT_CODE = `W${MARK}`;
const SHA = 'a'.repeat(64);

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

let projectId = '';
let taskId = '';
let fileId = '';
let requestId = '';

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

async function open(page: Page): Promise<void> {
  await page.goto(`/tasks/${taskId}`);
  await ready(page);
  await expect(page.getByTestId('workflow-panel')).toBeVisible();
}

async function move(page: Page, action: string): Promise<void> {
  await page.getByTestId('wf-move').click();
  await page.getByTestId(`wf-move-${action}`).click();
}

const statuses = (): string =>
  psql(
    `SELECT string_agg(action || ':' || to_status, ',' ORDER BY seq) FROM task_status_history WHERE task_id = ${q(taskId)}`,
  );

test.beforeAll(() => {
  const owner = membershipOf(OWNER);
  const member = membershipOf(MEMBER);
  grantTeamLead(MEMBER);
  projectId = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id)
    SELECT organization_id, ${q(PROJECT_CODE)}, 'Workflow E2E ${MARK}', id, '2026-12-01', '2027-06-30', 'active', 'members', id
      FROM memberships WHERE id = ${q(owner)}
    RETURNING id`).split('\n')[0]!;
  psql(`
    INSERT INTO project_members (organization_id, project_id, membership_id, role)
    SELECT organization_id, ${q(projectId)}::uuid, id, 'manager'::project_member_role FROM memberships WHERE id = ${q(owner)}
    UNION ALL SELECT organization_id, ${q(projectId)}::uuid, id, 'contributor'::project_member_role FROM memberships WHERE id = ${q(member)}`);
  taskId = psql(`
    WITH c AS (
      INSERT INTO project_task_counters (organization_id, project_id, last_number)
      SELECT organization_id, id, 1 FROM projects WHERE id = ${q(projectId)}
      RETURNING organization_id, project_id, last_number
    ), t AS (
      INSERT INTO tasks (organization_id, project_id, number, code, title, status, priority, created_by_membership_id, due_date)
      SELECT c.organization_id, c.project_id, c.last_number, ${q(PROJECT_CODE)} || '-' || c.last_number, 'Deliver the launch banner',
             'in_progress', 'normal', ${q(owner)}, '2026-12-30' FROM c
      RETURNING id, organization_id, project_id
    ), a AS (
      INSERT INTO task_assignees (organization_id, project_id, task_id, membership_id)
      SELECT organization_id, project_id, id, ${q(member)}::uuid FROM t
    )
    SELECT id FROM t`).split('\n')[0]!;
  fileId = psql(`
    INSERT INTO files (organization_id, uploaded_by_membership_id, resource_type, resource_id, file_name, declared_mime,
                       detected_mime, size_bytes, sha256, storage_key, status, scanned_at, expires_at, completed_at)
    SELECT organization_id, ${q(member)}::uuid, 'task', ${q(taskId)}::uuid, 'banner.png', 'image/png', 'image/png', 10,
           ${q(SHA)}, ${q(`e2e/${MARK}/banner`)}, 'clean', now(), now() + interval '1 day', now()
      FROM memberships WHERE id = ${q(owner)}
    RETURNING id`).split('\n')[0]!;
  const def = JSON.stringify({
    steps: [
      {
        key: 'lead',
        name: 'Lead',
        approvers: [{ type: 'person', membershipId: member }],
        rule: { mode: 'all' },
      },
    ],
    exceptionOwner: { type: 'person', membershipId: owner },
    separationOfDuties: true,
  });
  psql(`
    WITH t AS (
      INSERT INTO approval_templates (organization_id, key, name, resource_type, latest_version, created_by_membership_id)
      SELECT organization_id, ${q(`task-${MARK.toLowerCase()}`)}, 'Task completion ${MARK}', 'task', 1, id
        FROM memberships WHERE id = ${q(owner)}
      RETURNING id, organization_id
    )
    INSERT INTO approval_template_versions (organization_id, template_id, version, definition, created_by_membership_id)
    SELECT organization_id, id, 1, ${q(def)}::jsonb, ${q(owner)}::uuid FROM t`);
});

test.afterAll(() => {
  try {
    psql(
      `UPDATE approval_templates SET archived_at = now() WHERE resource_type = 'task' AND name = ${q(`Task completion ${MARK}`)}`,
    );
    psql(
      `UPDATE projects SET status = 'archived', archived_at = now() WHERE id = ${q(projectId)} AND status <> 'archived'`,
    );
    revokeTeamLead(MEMBER);
  } catch {
    /* stack already down */
  }
});

test.describe('Task workflow with a real Keycloak session', () => {
  test('the assignee submits revision 1 with a clean file', async ({ browser }) => {
    const { context, page } = await session(browser, MEMBER);
    await open(page);
    await expect(page.getByTestId('wf-status')).toHaveText('In Progress');
    await page.getByTestId('wf-submit').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByTestId(`wf-file-${fileId}`).check();
    await dialog.getByTestId('wf-note').fill('First cut of the banner');
    await dialog.getByRole('button', { name: 'Submit revision 1', exact: true }).click();
    await expect(page.getByTestId('wf-status')).toHaveText('Submitted', { timeout: 20_000 });
    await expect(page.getByTestId('wf-rev-1')).toContainText('banner.png');
    expect(statuses()).toBe('submit:submitted');
    await context.close();
  });

  test('the owner reviews and requests changes (reason is mandatory)', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER);
    await open(page);
    await move(page, 'claim_review');
    await expect(page.getByTestId('wf-status')).toHaveText('In Review', { timeout: 20_000 });
    await move(page, 'request_changes');
    const dialog = page.getByRole('dialog');
    await expect(
      dialog.getByRole('button', { name: 'Request changes', exact: true }),
    ).toBeDisabled();
    await dialog.getByTestId('wf-reason').fill('The logo is too small');
    await dialog.getByRole('button', { name: 'Request changes', exact: true }).click();
    await expect(page.getByTestId('wf-status')).toHaveText('Changes Requested', {
      timeout: 20_000,
    });
    await context.close();
  });

  test('the assignee sees the feedback and resubmits as revision 2', async ({ browser }) => {
    const { context, page } = await session(browser, MEMBER);
    await open(page);
    await expect(page.getByTestId('wf-feedback')).toContainText('The logo is too small');
    await page.getByTestId('wf-submit').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByTestId(`wf-file-${fileId}`).check();
    await dialog.getByRole('button', { name: 'Submit revision 2', exact: true }).click();
    await expect(page.getByTestId('wf-status')).toHaveText('Submitted', { timeout: 20_000 });
    await expect(page.getByTestId('wf-rev-1')).toBeVisible();
    await expect(page.getByTestId('wf-rev-2')).toBeVisible();
    expect(statuses()).toBe(
      'submit:submitted,claim_review:in_review,request_changes:changes_requested,submit:submitted',
    );
    await context.close();
  });

  test('the owner passes the review into approval; the approver completes the task', async ({
    browser,
  }) => {
    const owner = await session(browser, OWNER);
    await open(owner.page);
    await move(owner.page, 'claim_review');
    await expect(owner.page.getByTestId('wf-status')).toHaveText('In Review', { timeout: 20_000 });
    await move(owner.page, 'pass_review');
    await expect(owner.page.getByTestId('wf-status')).toHaveText('Pending Approval', {
      timeout: 20_000,
    });
    requestId = psql(
      `SELECT id FROM approval_requests WHERE resource_type = 'task' AND resource_id = ${q(taskId)} AND status = 'pending'`,
    );
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(psql(`SELECT resource_revision FROM approval_requests WHERE id = ${q(requestId)}`)).toBe(
      '2',
    );

    const approver = await session(browser, MEMBER);
    await approver.page.goto(`/approvals/requests/${requestId}`);
    await ready(approver.page);
    await approver.page.getByTestId('decision-approve').check({ force: true });
    await approver.page.getByTestId('decision-submit').click();
    await expect(approver.page.getByTestId('request-status')).toHaveText('Approved', {
      timeout: 20_000,
    });

    await open(owner.page);
    await expect(owner.page.getByTestId('wf-status')).toHaveText('Completed');
    expect(statuses()).toBe(
      'submit:submitted,claim_review:in_review,request_changes:changes_requested,submit:submitted,claim_review:in_review,pass_review:pending_approval,approve:completed',
    );
    await owner.context.close();
    await approver.context.close();
  });

  test('Arabic: the panel and history are localized and do not overflow', async ({ browser }) => {
    const { context, page } = await session(browser, OWNER, 'ar');
    await open(page);
    await expect(page.getByTestId('workflow-panel')).toContainText('سير العمل');
    await expect(page.getByTestId('wf-history')).toContainText('طلب تعديلات');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    await context.close();
  });
});
