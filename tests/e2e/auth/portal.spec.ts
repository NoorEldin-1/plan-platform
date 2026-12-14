import { expect, type BrowserContext, type Page } from '@playwright/test';
import { test } from '../fixtures';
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
  type Locale,
  type Viewport,
} from '../journey-helpers';
import { settleAnimations } from '../axe-settle';
import { ready, seedPrefs } from '../shell/helpers';

/**
 * The client portal against the REAL stack: a client signs in through Keycloak, lands in the portal (never in the
 * staff app), sees ONLY what staff shared, and decides on the exact shared revision. Rows are seeded directly
 * (superuser); the approval request itself goes through the staff UI and the API.
 */
const MARK = `p${Date.now().toString(36)}`;
const CLIENT = 'clientA@orga.test';

test.describe.configure({ mode: 'serial' });

interface Fixture {
  projectId: string;
  otherProjectId: string;
  deliverableId: string;
}
let fx: Fixture;

function seed(): Fixture {
  const owner = membershipOf('ownera@orga.test');
  const org = psql(`SELECT organization_id FROM memberships WHERE id = ${q(owner)}`);
  const issuer = psql(`SELECT oidc_issuer FROM users WHERE lower(email) = 'ownera@orga.test'`);
  // A provisional user (subject = own id) is linked to the Keycloak identity by e-mail on first sign-in.
  psql(`
    INSERT INTO users (id, oidc_issuer, oidc_subject, email, display_name)
    SELECT u, ${q(issuer)}, u::text, 'clienta@orga.test', 'Client A'
    FROM (SELECT gen_random_uuid() AS u) x
    WHERE NOT EXISTS (SELECT 1 FROM users WHERE lower(email) = 'clienta@orga.test')`);
  psql(`
    INSERT INTO memberships (organization_id, user_id)
    SELECT ${q(org)}, id FROM users WHERE lower(email) = 'clienta@orga.test'
      AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id AND m.organization_id = ${q(org)})`);
  const client = membershipOf(CLIENT);
  const clientRole = psql(
    `SELECT id FROM roles WHERE organization_id = ${q(org)} AND key = 'client'`,
  );
  psql(`
    INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type)
    SELECT ${q(org)}, ${q(client)}, ${q(clientRole)}, 'organization'
    WHERE NOT EXISTS (SELECT 1 FROM membership_role_grants WHERE membership_id = ${q(client)} AND revoked_at IS NULL)`);

  const project = (title: string, code: string) =>
    psql(`
      INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility)
      VALUES (${q(org)}, ${q(code)}, ${q(title)}, ${q(owner)}, '2026-12-14', '2027-03-31', 'active', 'org')
      RETURNING id`).split('\n')[0]!;
  const projectId = project(`Portal ${MARK}`, `P${MARK.slice(-4).toUpperCase()}`);
  const otherProjectId = project(`Hidden ${MARK}`, `H${MARK.slice(-4).toUpperCase()}`);

  const roleGrant = psql(`
    INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type, scope_id, granted_by_membership_id)
    VALUES (${q(org)}, ${q(client)}, ${q(clientRole)}, 'project', ${q(projectId)}, ${q(owner)}) RETURNING id`).split(
    '\n',
  )[0]!;
  psql(`
    INSERT INTO client_access_grants (organization_id, project_id, membership_id, role_grant_id, granted_by_membership_id)
    VALUES (${q(org)}, ${q(projectId)}, ${q(client)}, ${q(roleGrant)}, ${q(owner)})`);

  const milestone = (name: string) =>
    psql(`
      INSERT INTO milestones (organization_id, project_id, name, due_date)
      VALUES (${q(org)}, ${q(projectId)}, ${q(name)}, '2027-01-20') RETURNING id`).split('\n')[0]!;
  const sharedMilestone = milestone('Kickoff workshop');
  milestone('Internal budget review');

  const deliverableId = psql(`
    INSERT INTO deliverables (organization_id, project_id, name)
    VALUES (${q(org)}, ${q(projectId)}, 'Brand guide') RETURNING id`).split('\n')[0]!;
  psql(`
    INSERT INTO deliverables (organization_id, project_id, name)
    VALUES (${q(org)}, ${q(projectId)}, 'Internal cost sheet')`);
  for (const n of [1, 2]) {
    const file = psql(`
      INSERT INTO files (organization_id, uploaded_by_membership_id, resource_type, resource_id, file_name, declared_mime,
                         detected_mime, size_bytes, sha256, storage_key, status, scanned_at, completed_at, expires_at)
      VALUES (${q(org)}, ${q(owner)}, 'deliverable', ${q(deliverableId)}, 'brand-v${n}.png', 'image/png', 'image/png', 64,
              repeat('a', 64), ${q(`e2e/${MARK}/v${n}`)}, 'clean', now(), now(), now() + interval '1 day') RETURNING id`).split(
      '\n',
    )[0]!;
    psql(`
      INSERT INTO deliverable_versions (organization_id, deliverable_id, version_no, file_id, created_by_membership_id)
      VALUES (${q(org)}, ${q(deliverableId)}, ${n}, ${q(file)}, ${q(owner)})`);
  }
  const share = (type: string, id: string, revision: string) =>
    psql(`
      INSERT INTO client_shares (organization_id, project_id, resource_type, resource_id, revision, shared_by_membership_id)
      VALUES (${q(org)}, ${q(projectId)}, ${q(type)}, ${q(id)}, ${revision}, ${q(owner)})`);
  share('milestone', sharedMilestone, 'NULL');
  share('deliverable', deliverableId, '2');
  return { projectId, otherProjectId, deliverableId };
}

async function signInClient(
  browser: Parameters<typeof newContext>[0],
  locale: Locale,
  viewport: Viewport,
): Promise<BrowserContext> {
  const context = await newContext(browser, viewport);
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await page.goto('/login');
  await ready(page);
  await page.getByRole('button', { name: /Continue with SSO/ }).click();
  await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill(CLIENT);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#kc-login').click();
  // a client is never shown the staff app: /dashboard sends them to the portal
  await expect(page).toHaveURL(/\/portal$/);
  if (locale !== 'en') await seedPrefs(context, BASE, { locale });
  await page.close();
  return context;
}

async function expectPortalOnly(page: Page): Promise<void> {
  await page.goto('/projects');
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto('/organization/members');
  await expect(page).toHaveURL(/\/portal$/);
}

test('staff request approval of the shared revision', async ({ browser }) => {
  fx = seed();
  const context = await newContext(browser, DESKTOP);
  await seedPrefs(context, BASE, { locale: 'en' });
  const page = await context.newPage();
  await page.goto('/login');
  await ready(page);
  await page.getByRole('button', { name: /Continue with SSO/ }).click();
  await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill('ownerA@orga.test');
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto(`/projects/${fx.projectId}/client-access`);
  await ready(page);
  await expect(page.getByTestId('client-access-view')).toBeVisible();
  await expect(page.getByTestId('client-grant')).toContainText('Client A');
  await expect(page.getByTestId('share-row-milestone')).toHaveCount(2);
  await settleAnimations(page);
  await settledAxe(page);
  await page.getByRole('button', { name: msg('en', 'clientAccess.requestApproval') }).click();
  await expect(page.getByText(msg('en', 'clientAccess.approvalRequested'))).toBeVisible();
  await context.close();
});

for (const [name, locale, viewport] of [
  ['English desktop', 'en', DESKTOP],
  ['Arabic desktop (RTL)', 'ar', DESKTOP],
  ['English phone', 'en', PHONE],
  ['Arabic phone (RTL)', 'ar', PHONE],
] as const) {
  test(`client sees only what is shared: ${name}`, async ({ browser }) => {
    const context = await signInClient(browser, locale, viewport);
    const page = await context.newPage();
    await page.goto('/portal');
    await ready(page);
    await expect(page.getByTestId('portal-project')).toHaveCount(1);
    await expect(page.getByTestId('portal-project')).toContainText(`Portal ${MARK}`);
    await expect(page.getByText(`Hidden ${MARK}`)).toHaveCount(0);
    if (locale === 'ar') await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await settleAnimations(page);
    await settledAxe(page);
    await expectNoOverflow(page);

    await page.getByTestId('portal-project').click();
    await expect(page.getByTestId('portal-project-view')).toBeVisible();
    await expect(page.getByTestId('portal-milestone')).toHaveCount(1);
    await expect(page.getByTestId('portal-milestone')).toContainText('Kickoff workshop');
    await expect(page.getByText('Internal budget review')).toHaveCount(0);
    await expect(page.getByTestId('portal-deliverable')).toHaveCount(1);
    await expect(page.getByTestId('portal-deliverable')).toContainText('Brand guide');
    await expect(page.getByText('Internal cost sheet')).toHaveCount(0);
    await settleAnimations(page);
    await settledAxe(page);
    await expectNoOverflow(page);

    // another project, even by id, looks exactly like one that does not exist
    await page.goto(`/portal/projects/${fx.otherProjectId}`);
    await expect(page.getByText(msg(locale, 'portal.project.notFoundTitle')).first()).toBeVisible();
    await expectPortalOnly(page);
    await context.close();
  });
}

test('client approves the shared revision and sees the outcome', async ({ browser }) => {
  const context = await signInClient(browser, 'en', DESKTOP);
  const page = await context.newPage();
  await page.goto('/portal/approvals');
  await ready(page);
  await expect(page.getByTestId('portal-approval')).toHaveCount(1);
  await expect(page.getByTestId('portal-approval')).toContainText('Revision 2');
  await settleAnimations(page);
  await settledAxe(page);
  await page.getByTestId('decision-approve').click();
  await expect(page.getByText(msg('en', 'portal.decision.sent'))).toBeVisible();
  await expect(page.getByTestId('decision-approve')).toHaveCount(0);
  await expect(page.getByTestId('portal-approval')).toContainText(
    msg('en', 'portal.project.approvalStatus.approved'),
  );
  await context.close();
});

test('revoking access takes effect on the next request', async ({ browser }) => {
  const context = await signInClient(browser, 'en', DESKTOP);
  const page = await context.newPage();
  psql(`UPDATE client_access_grants SET revoked_at = now(), revoked_by_membership_id = granted_by_membership_id
        WHERE project_id = ${q(fx.projectId)} AND revoked_at IS NULL`);
  await page.goto(`/portal/projects/${fx.projectId}`);
  await expect(page.getByText(msg('en', 'portal.project.notFoundTitle')).first()).toBeVisible();
  await context.close();
});
