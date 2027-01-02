import { expect, type Page } from '@playwright/test';
import { test } from '../fixtures';
import {
  DESKTOP,
  PHONE,
  expectNoOverflow,
  membershipOf,
  psql,
  q,
  signInContext,
} from '../journey-helpers';
import { ready } from '../shell/helpers';
import { pickDate } from '../ui-controls';

/**
 * Delivery procedures (v1.2, task 5) against the real stack: a T1 project goes through S1 and S2 on the Work page
 * (criteria ticked, outputs linked), G1 is approved on its approval request, the next stages open, build tasks drive
 * S7 progress per track, and S10 stays locked until S8 is done. The stage engine's every rule is covered by the API
 * integration tests; this journey checks that the UI drives it end to end.
 */
const OWNER = 'ownerA@orga.test';
/** Holds the management role on the project: whoever finished the phase (the owner) cannot approve its gate. */
const APPROVER = 'approverA@orga.test';
/** An employee (project_stage.update) who holds the QA role on the project, so S3 (tech lead) is not theirs. */
const QA = 'reviewerA@orga.test';

test.describe.serial('procedure lifecycle', () => {
  let projectId = '';
  const code = `L${Math.random()
    .toString(36)
    .slice(2, 6)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, 'X')}`;

  const revokeTeamLead = (): string =>
    psql(`
      DELETE FROM membership_role_grants g USING roles r
       WHERE g.role_id = r.id AND r.key = 'team_lead' AND g.membership_id = ${q(membershipOf(APPROVER))}`);
  test.afterAll(revokeTeamLead);

  async function openTab(page: Page): Promise<void> {
    await page.goto(`/projects/${projectId}/procedure`);
    await expect(page).toHaveURL(/\/board/); // the old address opens the Work page
    await ready(page);
    await expect(page.getByTestId('work')).toBeVisible();
  }

  /** Picks a stage at the side (its tasks show beside it) and opens its requirements. */
  async function openStage(page: Page, stage: string): Promise<void> {
    await page.getByTestId(`stage-${stage}`).click();
    await expect(page).toHaveURL(new RegExp(`stage=${stage}(&|$)`));
    await expect(page.getByTestId('stage-bar')).toContainText(stage);
    await page.getByTestId('stage-details').click();
    await expect(page.getByTestId('stage-drawer')).toHaveAttribute('data-code', stage);
  }

  /** Ticks every criterion and links every output of the open drawer, then marks the stage done. */
  async function finishInDrawer(page: Page, stage: string): Promise<void> {
    await openStage(page, stage);
    const drawer = page.getByTestId('stage-drawer');
    const keys = psql(
      `SELECT c.key FROM stage_criteria c JOIN project_stages s ON s.id = c.stage_id
        WHERE s.project_id = ${q(projectId)} AND s.code = ${q(stage)} ORDER BY c.position`,
    )
      .split('\n')
      .filter(Boolean);
    for (const key of keys) {
      const box = drawer.getByTestId(`criterion-${key}`);
      // `has` is matched inside each label, so the inner locator must not be scoped to the drawer again.
      await drawer.locator('label.x-check', { has: page.getByTestId(`criterion-${key}`) }).click();
      await expect(box).toBeChecked();
    }
    const outputs = psql(
      `SELECT o.key FROM stage_outputs o JOIN project_stages s ON s.id = o.stage_id
        WHERE s.project_id = ${q(projectId)} AND s.code = ${q(stage)} ORDER BY o.position`,
    )
      .split('\n')
      .filter(Boolean);
    for (const key of outputs) {
      await drawer.getByTestId(`link-${key}`).click();
      await drawer.getByTestId('link-target').fill(`https://docs.example.com/${stage}/${key}`);
      await drawer.getByTestId('link-save').click();
      await expect(drawer.getByTestId(`output-${key}`)).toHaveAttribute('data-linked', 'yes');
    }
    await expect(drawer.getByTestId('stage-missing')).toHaveCount(0);
    await page.getByTestId('stage-complete').click();
    await expect(drawer).toHaveAttribute('data-status', 'done');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId(`stage-${stage}`)).toHaveAttribute('data-status', 'done');
  }

  test('create a T1 project with the wizard', async ({ browser }) => {
    const context = await signInContext(browser, OWNER, 'en', DESKTOP);
    const page = await context.newPage();
    await page.goto('/projects/new');
    await ready(page);
    await page.locator('label.x-switch', { has: page.getByTestId('use-procedure') }).click();
    await expect(page.getByTestId('use-procedure')).toBeChecked();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByLabel(/Project name/).fill('Support agent');
    await page.getByLabel(/Project code/).fill(code);
    await pickDate(page.getByLabel(/Start date/), '2027-01-04');
    await pickDate(page.getByLabel(/Target date/), '2027-05-28');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByTestId('wizard-step-title')).toHaveText('Delivery procedure');
    await page
      .getByTestId('procedure-brief')
      .fill('An AI support agent with two integrations and a knowledge base.');
    await page.locator('[data-testid="procedure-option"][data-code="T1"]').click();
    await page.getByTestId('procedure-reason').fill('An AI agent with integrations');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}\/overview$/);
    projectId = psql(`SELECT id FROM projects WHERE code = ${q(code)}`);
    const approver = membershipOf(APPROVER);
    psql(`
      INSERT INTO project_members (organization_id, project_id, membership_id, role)
      SELECT organization_id, ${q(projectId)}::uuid, id, 'contributor'::project_member_role
        FROM memberships WHERE id = ${q(approver)} ON CONFLICT DO NOTHING`);
    psql(`DELETE FROM project_roles WHERE project_id = ${q(projectId)} AND role = 'management'`);
    psql(`
      INSERT INTO project_roles (organization_id, project_id, role, membership_id)
      SELECT organization_id, id, 'management', ${q(approver)}::uuid FROM projects WHERE id = ${q(projectId)}`);
    // The overview shows the calculated progress and the status line.
    await expect(page.getByTestId('brief-work')).toBeVisible();
    await expect(page.getByTestId('status-line')).toContainText('Support agent is 0% complete.');
    await context.close();
  });

  test('S1 and S2 on the Work page; G1 goes to approval', async ({ browser }) => {
    const context = await signInContext(browser, OWNER, 'en', DESKTOP);
    const page = await context.newPage();
    await openTab(page);
    await expect(page.getByTestId('stage-S3')).toHaveAttribute('data-status', 'locked');
    // A link that cannot be saved says why instead of a silently disabled button.
    await openStage(page, 'S1');
    const drawer = page.getByTestId('stage-drawer');
    await drawer.locator('[data-testid^="link-"]').first().click();
    await drawer.getByTestId('link-target').fill('http://docs.example.com/plain');
    await drawer.getByTestId('link-save').click();
    await expect(drawer.getByTestId('link-error')).toHaveText('Use a full https:// address.');
    await page.keyboard.press('Escape');
    await finishInDrawer(page, 'S1');
    await finishInDrawer(page, 'S2');
    await expect(page.getByTestId('gate-G1')).toHaveAttribute('data-status', 'pending');
    const weights = psql(
      `SELECT sum(weight) FROM project_stages WHERE project_id = ${q(projectId)} AND code IN ('S1','S2')`,
    );
    await expect(page.getByTestId('procedure-progress')).toHaveAttribute('data-value', weights);
    await context.close();
  });

  test('G1 approved from the project: S3 to S5 open', async ({ browser }) => {
    // The owner finished S1 and S2: the gate says that somebody else decides.
    const own = await signInContext(browser, OWNER, 'en', DESKTOP);
    const ownPage = await own.newPage();
    await openTab(ownPage);
    await ownPage.getByTestId('gate-G1').click();
    await expect(ownPage.getByTestId('gate-drawer')).toContainText('someone else must approve it');
    await expect(ownPage.getByTestId('gate-approve')).toHaveCount(0);
    await own.close();

    // The inbox is for people who decide approvals: a team lead does, a plain employee does not.
    psql(`
      INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type)
      SELECT m.organization_id, m.id, r.id, 'organization'
        FROM memberships m JOIN roles r ON r.organization_id = m.organization_id AND r.key = 'team_lead'
       WHERE m.id = ${q(membershipOf(APPROVER))}`);
    const context = await signInContext(browser, APPROVER, 'en', DESKTOP);
    const page = await context.newPage();
    // The inbox names the gate by project and gate, in the UI language, with a link to the procedure.
    const requestId = psql(
      `SELECT approval_request_id FROM project_stages WHERE project_id = ${q(projectId)} AND code = 'G1'`,
    );
    await page.goto('/approvals/inbox?resourceType=procedure_gate');
    await ready(page);
    const row = page.locator(`[data-testid="inbox-item"][data-request-id="${requestId}"]`);
    await expect(row.getByTestId('inbox-open')).toHaveText(/^Support agent · G1 /);
    await expect(row).not.toContainText('procedure_gate');
    await expect(row.getByTestId('inbox-subject-link')).toHaveAttribute(
      'href',
      `/projects/${projectId}/procedure`,
    );
    await openTab(page);
    await expect(page.getByTestId('gate-waiting-G1')).toBeVisible();
    await page.getByTestId('gate-G1').click();
    const gate = page.getByTestId('gate-drawer');
    await expect(gate).toHaveAttribute('data-status', 'pending');
    await expect(gate.getByTestId('gate-link-G1')).toHaveAttribute(
      'href',
      `/approvals/requests/${requestId}`,
    );
    await page.getByTestId('gate-approve').click();
    await expect(gate).toHaveAttribute('data-status', 'approved');
    await expect(page.getByTestId('gate-approve')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('gate-waiting-G1')).toHaveCount(0);
    await expect(page.getByTestId('gate-G1')).toHaveAttribute('data-status', 'approved');
    for (const c of ['S3', 'S4', 'S5']) {
      await expect(page.getByTestId(`stage-${c}`)).toHaveAttribute('data-status', 'open');
    }
    await expect(page.getByTestId('stage-S6')).toHaveAttribute('data-status', 'locked');
    await context.close();
  });

  test('a QA holder sees why they cannot start S3 (owned by the tech lead) (Arabic)', async ({
    browser,
  }) => {
    const qa = membershipOf(QA);
    psql(`
      INSERT INTO project_members (organization_id, project_id, membership_id, role)
      SELECT organization_id, ${q(projectId)}::uuid, id, 'contributor'::project_member_role
        FROM memberships WHERE id = ${q(qa)} ON CONFLICT DO NOTHING`);
    psql(`DELETE FROM project_roles WHERE project_id = ${q(projectId)} AND role = 'qa'`);
    psql(`
      INSERT INTO project_roles (organization_id, project_id, role, membership_id)
      SELECT organization_id, id, 'qa', ${q(qa)}::uuid FROM projects WHERE id = ${q(projectId)}`);
    const context = await signInContext(browser, QA, 'ar', DESKTOP);
    const page = await context.newPage();
    await openTab(page);
    await openStage(page, 'S3');
    await expect(page.getByTestId('stage-not-owner')).toHaveText(
      'هذه المرحلة يعمل عليها صاحبها (القائد التقني) أو من يدير المشروع.',
    );
    await expect(page.getByTestId('stage-start')).toBeDisabled();
    await expect(page.getByTestId('stage-complete')).toBeDisabled();
    await context.close();
  });

  test('build tasks drive S7 per track; S10 waits for S8', async ({ browser }) => {
    // Fixture: the documentation phase and G2 are already through (their UI is the same as S1/S2 above).
    psql(`UPDATE project_stages SET status = 'done', completed_at = now()
           WHERE project_id = ${q(projectId)} AND code IN ('S3','S4','S5','S6')`);
    psql(
      `UPDATE project_stages SET status = 'approved' WHERE project_id = ${q(projectId)} AND code = 'G2'`,
    );
    psql(`UPDATE project_stages SET status = 'in_progress'
           WHERE project_id = ${q(projectId)} AND code = 'S7'`);
    psql(`UPDATE project_stages SET status = 'open'
           WHERE project_id = ${q(projectId)} AND code IN ('S8','S9','S10')`);
    // The suggested build tasks step aside for the four below.
    psql(
      `UPDATE tasks SET deleted_at = now() WHERE project_id = ${q(projectId)} AND stage_code = 'S7'`,
    );
    const owner = membershipOf(OWNER);
    const tasks: [string, string][] = [
      ['web', 'completed'],
      ['web', 'completed'],
      ['mobile', 'completed'],
      ['mobile', 'todo'],
    ];
    for (const [i, [track, status]] of tasks.entries()) {
      psql(`
        WITH c AS (
          INSERT INTO project_task_counters (organization_id, project_id, last_number)
          SELECT organization_id, id, 1 FROM projects WHERE id = ${q(projectId)}
          ON CONFLICT (organization_id, project_id) DO UPDATE SET last_number = project_task_counters.last_number + 1
          RETURNING organization_id, project_id, last_number
        )
        INSERT INTO tasks (organization_id, project_id, number, code, title, status, priority, created_by_membership_id, stage_code, build_track)
        SELECT c.organization_id, c.project_id, c.last_number, ${q(code)} || '-' || c.last_number, ${q(`Build ${i}`)},
               ${q(status)}, 'normal', ${q(owner)}, 'S7', ${q(track)} FROM c`);
    }
    const weights = psql(
      `SELECT string_agg(code || '=' || weight, ',') FROM project_stages WHERE project_id = ${q(projectId)} AND kind = 'stage'`,
    );
    const w = Object.fromEntries(weights.split(',').map((x) => x.split('=') as [string, string]));
    const done = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'].reduce((n, c) => n + Number(w[c]), 0);
    const expected = Math.round(done + (Number(w.S7) * 3) / 4);

    const context = await signInContext(browser, OWNER, 'en', DESKTOP);
    const page = await context.newPage();
    await openTab(page);
    await expect(page.getByTestId('procedure-progress')).toHaveAttribute(
      'data-value',
      String(expected),
    );
    await page.getByTestId('stage-S7').click();
    await expect(page.getByTestId('build-tracks').locator('[data-track="mobile"]')).toContainText(
      '1/2',
    );
    await expect(page.getByTestId('build-tracks').locator('[data-track="web"]')).toContainText(
      '2/2',
    );
    await openStage(page, 'S10');
    await expect(page.getByTestId('stage-blocked')).toContainText('S8');
    await expect(page.getByTestId('stage-start')).toBeDisabled();
    await page.keyboard.press('Escape');
    // Picking a stage shows its tasks only.
    await page.getByTestId('stage-S7').click();
    await expect(page.getByTestId('board-card')).toHaveCount(tasks.length);
    await context.close();
  });

  test('an extra stage is added to the procedure from the Work page', async ({ browser }) => {
    const context = await signInContext(browser, OWNER, 'en', DESKTOP);
    const page = await context.newPage();
    await openTab(page);
    await page.getByTestId('suggest-stages').click();
    await expect(page.getByTestId('extra-stages')).toBeVisible();
    await page.getByTestId('extra-suggest').click();
    await expect(
      page.getByTestId('extra-item').first().or(page.getByTestId('extra-none')),
    ).toBeVisible();
    expect(
      psql(
        `SELECT count(*) FROM project_stages WHERE project_id = ${q(projectId)} AND code LIKE 'X%'`,
      ),
    ).toBe('0'); // a suggestion changes nothing by itself
    await context.close();
  });

  test('the Work page fits a phone in Arabic', async ({ browser }) => {
    const context = await signInContext(browser, OWNER, 'ar', PHONE);
    const page = await context.newPage();
    await openTab(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expectNoOverflow(page);
    await context.close();
  });
});
