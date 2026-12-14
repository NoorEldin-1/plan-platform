import { expect, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
import { ready, seedPrefs } from '../shell/helpers';
import {
  BASE,
  DESKTOP,
  PASSWORD,
  PHONE,
  expectNoOverflow,
  membershipOf,
  msg,
  newContext,
  psql,
  q,
  settledAxe,
  signInContext,
  type Locale,
  type Viewport,
} from '../journey-helpers';

/**
 * Phase 2 gate journey (Phase 2 gate), against the REAL stack (Keycloak, API, worker, Postgres, Valkey, Mailpit, production
 * web build): the owner INVITES a new person from the members page, the person accepts, the owner ASSIGNS them a task,
 * they SUBMIT a deliverable, the reviewer REQUESTS CHANGES, they RESUBMIT revision 2, the reviewer passes it into approval
 * and the approver APPROVES. Along the way every move must reach the right person LIVE (the notification centre is open
 * before the move and is never reloaded) and by e-mail, and the audit trail names the people.
 *
 * Four runs of the same journey: English and Arabic, on a desktop viewport and on a 390px phone. Fixtures the UI cannot
 * create (project, task, approval template, a scanned file) are inserted with SQL, like the other real-stack specs.
 */
const MAILPIT = `http://localhost:${process.env.MAILPIT_UI_PORT ?? '8025'}`;
const ISSUER = process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/plan';
const KEYCLOAK = new URL(ISSUER).origin;
const OWNER = 'ownerA@orga.test';
const APPROVER = 'journeyA@orga.test'; // dedicated login: Team Lead is granted for the run
const STAMP = Date.now().toString(36);
const MARK = STAMP.toUpperCase().slice(-4);
const SHA = 'a'.repeat(64);

interface Variant {
  idx: number;
  locale: Locale;
  viewport: Viewport;
  label: string;
}
const VARIANTS: Variant[] = [
  { idx: 1, locale: 'en', viewport: DESKTOP, label: 'English, desktop' },
  { idx: 2, locale: 'ar', viewport: DESKTOP, label: 'Arabic (RTL), desktop' },
  { idx: 3, locale: 'en', viewport: PHONE, label: 'English, 390px phone' },
  { idx: 4, locale: 'ar', viewport: PHONE, label: 'Arabic (RTL), 390px phone' },
];

test.describe.configure({ mode: 'serial' });

async function kcToken(): Promise<string> {
  const res = await fetch(`${KEYCLOAK}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'admin-cli',
      username: process.env.KEYCLOAK_ADMIN ?? 'admin',
      password: process.env.KEYCLOAK_ADMIN_PASSWORD ?? 'admin',
    }),
  });
  expect(res.ok, `Keycloak admin login failed (HTTP ${res.status})`).toBe(true);
  return ((await res.json()) as { access_token: string }).access_token;
}

async function createKeycloakUser(email: string, first: string, last: string): Promise<string> {
  const token = await kcToken();
  const res = await fetch(`${KEYCLOAK}/admin/realms/plan/users`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      username: email,
      email,
      firstName: first,
      lastName: last,
      enabled: true,
      emailVerified: true,
      credentials: [{ type: 'password', value: PASSWORD, temporary: false }],
    }),
  });
  expect(res.status, await res.text()).toBe(201);
  return res.headers.get('location')!.split('/').pop()!;
}

async function deleteKeycloakUser(id: string): Promise<void> {
  const token = await kcToken();
  await fetch(`${KEYCLOAK}/admin/realms/plan/users/${id}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}` },
  });
}

interface Mail {
  subject: string;
  text: string;
}
async function mailsTo(address: string): Promise<Mail[]> {
  const found = (await (
    await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${address}`)}`)
  ).json()) as { messages?: { ID: string }[] };
  const out: Mail[] = [];
  for (const m of found.messages ?? []) {
    const full = (await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()) as {
      Subject: string;
      Text: string;
    };
    out.push({ subject: full.Subject, text: full.Text });
  }
  return out;
}

/** The notification centre, opened BEFORE the move and never reloaded: what it shows arrived over the socket. */
async function openLive(context: BrowserContext, locale: Locale): Promise<Page> {
  const page = await context.newPage();
  await page.goto('/notifications');
  await ready(page);
  await expect(page.getByTestId('live-status')).toHaveText(msg(locale, 'notifications.live'), {
    timeout: 30_000,
  });
  return page;
}

const titleOf = {
  assigned: (l: Locale, code: string) =>
    l === 'en' ? `You were assigned ${code}` : `تم تكليفك بالمهمة ${code}`,
  submitted: (l: Locale, code: string) =>
    l === 'en' ? `${code} was submitted for review` : `تم تسليم المهمة ${code} للمراجعة`,
  changes: (l: Locale, code: string) =>
    l === 'en' ? `Changes requested on ${code}` : `مطلوب تعديلات على المهمة ${code}`,
  passed: (l: Locale, code: string) =>
    l === 'en'
      ? `${code} passed review and awaits approval`
      : `اجتازت المهمة ${code} المراجعة وتنتظر الموافقة`,
  approved: (l: Locale, code: string) =>
    l === 'en' ? `${code} was approved and completed` : `تمت الموافقة على المهمة ${code} واكتملت`,
};

async function expectLive(live: Page, title: string): Promise<void> {
  await expect(live.getByTestId('notification-item').filter({ hasText: title })).toBeVisible({
    timeout: 30_000,
  });
}

test.beforeAll(() => {
  // The approver holds the Team Lead role for the run (approval.decide), exactly like the task-workflow spec.
  psql(`
    INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type)
    SELECT m.organization_id, m.id, r.id, 'organization'
      FROM memberships m JOIN users u ON u.id = m.user_id
      JOIN roles r ON r.organization_id = m.organization_id AND r.key = 'team_lead'
     WHERE lower(u.email) = lower(${q(APPROVER)})
       AND NOT EXISTS (SELECT 1 FROM membership_role_grants g WHERE g.membership_id = m.id AND g.role_id = r.id)`);
});

test.afterAll(() => {
  try {
    psql(`
      DELETE FROM membership_role_grants g USING memberships m, users u, roles r
       WHERE g.membership_id = m.id AND m.user_id = u.id AND g.role_id = r.id
         AND r.key = 'team_lead' AND lower(u.email) = lower(${q(APPROVER)})`);
    psql(
      `UPDATE approval_templates SET archived_at = now() WHERE name LIKE ${q(`Journey task completion ${MARK}%`)}`,
    );
    psql(
      `UPDATE projects SET status = 'archived', archived_at = now() WHERE code LIKE ${q(`J${MARK}%`)} AND status <> 'archived'`,
    );
  } catch {
    /* stack already down */
  }
});

for (const v of VARIANTS) {
  test.describe(`MVP journey: ${v.label}`, () => {
    const L = v.locale;
    const email = `journey.${STAMP}.${v.idx}@orga.test`;
    const first = 'Journey';
    const last = `Person ${STAMP} ${v.idx}`;
    const displayName = `${first} ${last}`;
    const projectCode = `J${MARK}${v.idx}`;
    const taskCode = `${projectCode}-1`;
    let kcUserId = '';
    let inviteLink = '';
    let projectId = '';
    let taskId = '';
    let fileId = '';
    let requestId = '';
    let owner: BrowserContext | undefined;
    let ownerLive: Page | undefined;
    let invitee: BrowserContext | undefined;
    let inviteeLive: Page | undefined;
    let approver: BrowserContext | undefined;

    const statuses = () =>
      psql(
        `SELECT string_agg(action || ':' || to_status, ',' ORDER BY seq) FROM task_status_history WHERE task_id = ${q(taskId)}`,
      );
    const status = (s: string) => msg(L, `tasks.status.${s}`);
    const taskPage = async (page: Page) => {
      await page.goto(`/tasks/${taskId}`);
      await ready(page);
      await expect(page.getByTestId('workflow-panel')).toBeVisible();
    };
    const move = async (page: Page, action: string) => {
      await page.getByTestId('wf-move').click();
      await page.getByTestId(`wf-move-${action}`).click();
    };
    const submitModal = (page: Page) => page.getByRole('dialog').locator('button[type=submit]');

    test.beforeAll(async () => {
      kcUserId = await createKeycloakUser(email, first, last);
    });
    test.afterAll(async () => {
      for (const c of [owner, invitee, approver]) await c?.close().catch(() => undefined);
      try {
        // One active completion policy at a time: a second one would make every later review ambiguous.
        psql(
          `UPDATE approval_templates SET archived_at = now() WHERE name = ${q(`Journey task completion ${MARK} ${v.idx}`)}`,
        );
        if (kcUserId) await deleteKeycloakUser(kcUserId);
      } catch {
        /* stack already down */
      }
    });

    test('1. the owner invites a new person from the members page; the worker e-mails the link', async ({
      browser,
    }) => {
      owner = await signInContext(browser, OWNER, L, v.viewport);
      const page = await owner.newPage();
      await page.goto('/organization/members');
      await ready(page);
      await page.locator('#invite-member').click();
      const dialog = page.getByRole('dialog');
      await dialog.locator('input').first().fill(email);
      await dialog.getByRole('combobox').nth(0).click();
      await page
        .getByRole('option', { name: msg(L, 'invites.roles.employee'), exact: true })
        .click();
      await dialog.getByRole('combobox').nth(2).click();
      await page.getByRole('option').first().click();
      await dialog.locator('button[type=submit]').click();
      inviteLink = await dialog.getByTestId('invite-link').inputValue();
      expect(inviteLink).toMatch(/\/invites\/[A-Za-z0-9_-]{43,}$/);
      if (v.viewport.width <= 480) await expectNoOverflow(page);

      await expect
        .poll(async () => (await mailsTo(email)).length, { timeout: 30_000 })
        .toBeGreaterThan(0);
      expect((await mailsTo(email))[0]!.text).toContain(inviteLink);
      await page.close();
      ownerLive = await openLive(owner, L);
    });

    test('2. the invitee signs in through Keycloak and accepts; they are an Employee', async ({
      browser,
    }) => {
      invitee = await newContext(browser, v.viewport);
      await seedPrefs(invitee, BASE, { locale: L });
      const page = await invitee.newPage();
      await page.goto(inviteLink);
      await ready(page);
      await page.locator('#sign-in-to-accept').click();
      await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
      await page.locator('#username').fill(email);
      await page.locator('#password').fill(PASSWORD);
      await page.locator('#kc-login').click();
      await page.waitForURL(/\/invites\//);
      await ready(page);
      await page.locator('#accept-invite').click();
      await expect(page).toHaveURL(/\/dashboard$/);
      expect(
        psql(
          `SELECT r.key FROM membership_role_grants g JOIN roles r ON r.id = g.role_id WHERE g.membership_id = ${q(membershipOf(email))}`,
        ),
      ).toBe('employee');
      await page.close();
    });

    test('3. the owner assigns the task; the invitee hears about it live and ', async () => {
      // Fixtures the UI does not create: the project (people on it), a task in progress with no assignee, a scanned
      // file the assignee uploaded, and the approval policy for task completion.
      const ownerM = membershipOf(OWNER);
      const inviteeM = membershipOf(email);
      const approverM = membershipOf(APPROVER);
      const dept = psql(
        `SELECT scope_id FROM membership_role_grants WHERE membership_id = ${q(inviteeM)} AND scope_type = 'department'`,
      );
      projectId = psql(`
        INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id, department_id)
        SELECT organization_id, ${q(projectCode)}, ${q(`Journey ${MARK} ${v.idx}`)}, id, '2026-12-01', '2027-06-30', 'active', 'members', id, ${dept ? q(dept) : 'NULL'}
          FROM memberships WHERE id = ${q(ownerM)}
        RETURNING id`).split('\n')[0]!;
      psql(`
        INSERT INTO project_members (organization_id, project_id, membership_id, role)
        SELECT organization_id, ${q(projectId)}::uuid, id, 'manager'::project_member_role FROM memberships WHERE id = ${q(ownerM)}
        UNION ALL SELECT organization_id, ${q(projectId)}::uuid, id, 'contributor'::project_member_role FROM memberships WHERE id = ${q(inviteeM)}
        UNION ALL SELECT organization_id, ${q(projectId)}::uuid, id, 'contributor'::project_member_role FROM memberships WHERE id = ${q(approverM)}`);
      taskId = psql(`
        WITH c AS (
          INSERT INTO project_task_counters (organization_id, project_id, last_number)
          SELECT organization_id, id, 1 FROM projects WHERE id = ${q(projectId)}
          RETURNING organization_id, project_id, last_number
        )
        INSERT INTO tasks (organization_id, project_id, number, code, title, status, priority, created_by_membership_id, due_date)
        SELECT c.organization_id, c.project_id, c.last_number, ${q(taskCode)}, 'Deliver the launch banner',
               'in_progress', 'normal', ${q(ownerM)}, '2026-12-30' FROM c
        RETURNING id`).split('\n')[0]!;
      fileId = psql(`
        INSERT INTO files (organization_id, uploaded_by_membership_id, resource_type, resource_id, file_name, declared_mime,
                           detected_mime, size_bytes, sha256, storage_key, status, scanned_at, expires_at, completed_at)
        SELECT organization_id, ${q(inviteeM)}::uuid, 'task', ${q(taskId)}::uuid, 'banner.png', 'image/png', 'image/png', 10,
               ${q(SHA)}, ${q(`e2e/journey/${STAMP}/${v.idx}`)}, 'clean', now(), now() + interval '1 day', now()
          FROM memberships WHERE id = ${q(ownerM)}
        RETURNING id`).split('\n')[0]!;
      const def = JSON.stringify({
        steps: [
          {
            key: 'lead',
            name: 'Lead',
            approvers: [{ type: 'person', membershipId: approverM }],
            rule: { mode: 'all' },
          },
        ],
        exceptionOwner: { type: 'person', membershipId: ownerM },
        separationOfDuties: true,
      });
      psql(`
        WITH t AS (
          INSERT INTO approval_templates (organization_id, key, name, resource_type, latest_version, created_by_membership_id)
          SELECT organization_id, ${q(`journey-${STAMP}-${v.idx}`)}, ${q(`Journey task completion ${MARK} ${v.idx}`)}, 'task', 1, id
            FROM memberships WHERE id = ${q(ownerM)}
          RETURNING id, organization_id
        )
        INSERT INTO approval_template_versions (organization_id, template_id, version, definition, created_by_membership_id)
        SELECT organization_id, id, 1, ${q(def)}::jsonb, ${q(ownerM)}::uuid FROM t`);

      inviteeLive = await openLive(invitee!, L);
      const page = await owner!.newPage();
      await taskPage(page);
      await page.getByTestId('props-edit').click();
      await page.getByTestId(`edit-assignee-${inviteeM}`).check();
      await page.getByTestId('props-save').click();
      await expect(page.getByTestId('prop-assignees')).toContainText(displayName);
      await page.close();

      await expectLive(inviteeLive, titleOf.assigned(L, taskCode));
      await expect(inviteeLive.getByTestId('notification-badge')).toHaveText(/^[1-9]/);
    });

    test('4. the assignee submits revision 1; the reviewer is told live', async () => {
      const page = await invitee!.newPage();
      await taskPage(page);
      await expect(page.getByTestId('wf-status')).toHaveText(status('in_progress'));
      await page.getByTestId('wf-submit').click();
      const dialog = page.getByRole('dialog');
      await dialog.getByTestId(`wf-file-${fileId}`).check();
      await dialog.getByTestId('wf-note').fill('First cut of the banner');
      await submitModal(page).click();
      await expect(page.getByTestId('wf-status')).toHaveText(status('submitted'), {
        timeout: 20_000,
      });
      await expect(page.getByTestId('wf-rev-1')).toContainText('banner.png');
      if (v.viewport.width <= 480) await expectNoOverflow(page);
      await page.close();
      expect(statuses()).toBe('submit:submitted');
      await expectLive(ownerLive!, titleOf.submitted(L, taskCode));
    });

    test('5. the reviewer requests changes with a mandatory reason; the assignee is told live', async () => {
      const page = await owner!.newPage();
      await taskPage(page);
      await move(page, 'claim_review');
      await expect(page.getByTestId('wf-status')).toHaveText(status('in_review'), {
        timeout: 20_000,
      });
      await move(page, 'request_changes');
      const dialog = page.getByRole('dialog');
      await expect(submitModal(page)).toBeDisabled(); // no reason yet
      await dialog.getByTestId('wf-reason').fill('The logo is too small');
      await submitModal(page).click();
      await expect(page.getByTestId('wf-status')).toHaveText(status('changes_requested'), {
        timeout: 20_000,
      });
      await page.close();
      await expectLive(inviteeLive!, titleOf.changes(L, taskCode));
    });

    test('6. the assignee sees the feedback and resubmits revision 2', async () => {
      const page = await invitee!.newPage();
      await taskPage(page);
      await expect(page.getByTestId('wf-feedback')).toContainText('The logo is too small');
      await page.getByTestId('wf-submit').click();
      const dialog = page.getByRole('dialog');
      await dialog.getByTestId(`wf-file-${fileId}`).check();
      await submitModal(page).click();
      await expect(page.getByTestId('wf-status')).toHaveText(status('submitted'), {
        timeout: 20_000,
      });
      await expect(page.getByTestId('wf-rev-1')).toBeVisible();
      await expect(page.getByTestId('wf-rev-2')).toBeVisible();
      await page.close();
      expect(statuses()).toBe(
        'submit:submitted,claim_review:in_review,request_changes:changes_requested,submit:submitted',
      );
      // Revision 2 is announced to the reviewer as well (a second notification for the same task).
      await expect(
        ownerLive!
          .getByTestId('notification-item')
          .filter({ hasText: titleOf.submitted(L, taskCode) }),
      ).toHaveCount(2, { timeout: 30_000 });
    });

    test('7. the reviewer passes it into approval; the approver approves; everyone is told', async ({
      browser,
    }) => {
      const page = await owner!.newPage();
      await taskPage(page);
      await move(page, 'claim_review');
      await expect(page.getByTestId('wf-status')).toHaveText(status('in_review'), {
        timeout: 20_000,
      });
      const approverMailsBefore = (await mailsTo(APPROVER)).length;
      await move(page, 'pass_review');
      await expect(page.getByTestId('wf-status')).toHaveText(status('pending_approval'), {
        timeout: 20_000,
      });
      await expectLive(inviteeLive!, titleOf.passed(L, taskCode));
      requestId = psql(
        `SELECT id FROM approval_requests WHERE resource_type = 'task' AND resource_id = ${q(taskId)} AND status = 'pending'`,
      );
      expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
      expect(
        psql(`SELECT resource_revision FROM approval_requests WHERE id = ${q(requestId)}`),
      ).toBe('2'); // the approval is bound to the revision under review: the resubmission
      await page.close();
      // The approver is asked by e-mail as well (the approval category is e-mailed by default).
      await expect
        .poll(async () => (await mailsTo(APPROVER)).length, { timeout: 30_000 })
        .toBeGreaterThan(approverMailsBefore);

      approver = await signInContext(browser, APPROVER, L, v.viewport);
      const ap = await approver.newPage();
      await ap.goto(`/approvals/requests/${requestId}`);
      await ready(ap);
      await ap.getByTestId('decision-approve').check({ force: true });
      await ap.getByTestId('decision-submit').click();
      await expect(ap.getByTestId('request-status')).toBeVisible({ timeout: 20_000 });
      await expect
        .poll(() => psql(`SELECT status FROM approval_requests WHERE id = ${q(requestId)}`), {
          timeout: 20_000,
        })
        .toBe('approved');
      await ap.close();

      await expectLive(inviteeLive!, titleOf.approved(L, taskCode));
      await expectLive(ownerLive!, titleOf.approved(L, taskCode));
    });

    test('8. the task is completed, history is complete, and the audit trail names the people', async () => {
      const page = await owner!.newPage();
      await taskPage(page);
      await expect(page.getByTestId('wf-status')).toHaveText(status('completed'));
      expect(statuses()).toBe(
        'submit:submitted,claim_review:in_review,request_changes:changes_requested,submit:submitted,claim_review:in_review,pass_review:pending_approval,approve:completed',
      );
      if (v.viewport.width <= 480) await expectNoOverflow(page);
      await settledAxe(page);

      await page.goto('/admin/audit');
      await ready(page);
      // The audit table names the actor (display name), not a truncated id.
      await expect(
        page.getByTestId('audit-row').filter({ hasText: displayName }).first(),
      ).toBeVisible();
      await expect(
        page.getByTestId('audit-row').filter({ hasText: 'Owner A' }).first(),
      ).toBeVisible();
      if (v.viewport.width <= 480) await expectNoOverflow(page);
      await page.close();
    });
  });
}
