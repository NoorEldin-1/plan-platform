/* eslint-disable @typescript-eslint/no-explicit-any */
import { expect, test, type Page } from '@playwright/test';
import { ready } from '../shell/helpers';

/**
 * Phase 1 gate demo (PLAN.md task 1.12): two isolated organizations, an owner invites a member from the members page (the
 * e-mail is delivered by the real worker through the outbox and read from Mailpit's HTTP API), the member signs in through
 * the REAL Keycloak and accepts, the owner changes the member's role and that change is audited (read back through the
 * audit API), and the owner of the other organization sees nothing of it.
 *
 * Runs in the real-stack Playwright project only (E2E_STACK=1, `node scripts/e2e-stack.mjs`): Keycloak, Postgres, Mailpit,
 * the API, the worker and the production web build are all real. Nothing is mocked and nothing is skipped: the specs fail
 * loudly when the stack is not up. Traceability: docs/acceptance/phase-1.md.
 */
const ISSUER = process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/plan';
const KEYCLOAK = new URL(ISSUER).origin;
const API = process.env.API_URL ?? 'http://localhost:4000';
const MAILPIT = `http://localhost:${process.env.MAILPIT_UI_PORT ?? '8025'}`;
const APP_URL = process.env.APP_URL ?? 'http://localhost:3000';
const PASSWORD = 'Passw0rd!';
const WEB_CLIENT = 'plan-web';
const WEB_CLIENT_SECRET = process.env.OIDC_CLIENT_SECRET ?? 'plan-web-dev-secret';

const stamp = Date.now().toString(36);
const NEWHIRE = {
  email: `newhire.${stamp}@orga.test`,
  firstName: 'New',
  lastName: `Hire ${stamp}`,
};

test.describe.configure({ mode: 'serial' });

// ---------------------------------------------------------------------------------------------------------------------
// Helpers (real services only)
// ---------------------------------------------------------------------------------------------------------------------

async function json<T = any>(res: Response): Promise<T> {
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`HTTP ${res.status} ${res.url}: ${text.slice(0, 300)}`);
  }
}

async function keycloakAdminToken(): Promise<string> {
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
  return (await json<{ access_token: string }>(res)).access_token;
}

async function kcAdmin(path: string, init: RequestInit & { token: string }): Promise<Response> {
  const { token, headers, ...rest } = init;
  return fetch(`${KEYCLOAK}/admin/realms/plan${path}`, {
    ...rest,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
  });
}

/** Bearer token for an API call acting as `username` (password grant, enabled for the demo only, see beforeAll). */
async function accessToken(username: string, password = PASSWORD): Promise<string> {
  const res = await fetch(`${ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: WEB_CLIENT,
      client_secret: WEB_CLIENT_SECRET,
      username,
      password,
      scope: 'openid email profile',
    }),
  });
  const body = await json<{ access_token?: string; error_description?: string }>(res);
  expect(
    body.access_token,
    `token for ${username}: ${body.error_description ?? res.status}`,
  ).toBeTruthy();
  return body.access_token as string;
}

interface Api {
  get<T = any>(path: string): Promise<{ status: number; body: T }>;
  post<T = any>(path: string, body?: unknown): Promise<{ status: number; body: T }>;
}

/** The real API, acting as `username` inside `orgId` (X-Org-Id) or identity-only when `orgId` is null. */
async function apiAs(username: string, orgId: string | null): Promise<Api> {
  const token = await accessToken(username);
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${API}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        ...(orgId ? { 'x-org-id': orgId } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b) };
}

async function organizationsOf(
  username: string,
): Promise<{ organizationId: string; organizationName: string }[]> {
  const me = await (await apiAs(username, null)).get('/me/organizations');
  expect(me.status).toBe(200);
  return me.body.organizations;
}

async function keycloakLogin(page: Page, email: string): Promise<void> {
  await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill(email);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#kc-login').click();
}

async function signInAs(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await ready(page);
  await page.getByRole('button', { name: /continue with sso/i }).click();
  await keycloakLogin(page, email);
  await expect(page).toHaveURL(/\/dashboard$/);
}

interface MailpitMessage {
  ID: string;
  Subject: string;
  To: { Address: string }[];
}

async function mailTo(
  address: string,
): Promise<{ id: string; subject: string; text: string } | undefined> {
  const found = await json<{ messages?: MailpitMessage[] }>(
    await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${address}`)}`),
  );
  const message = found.messages?.[0];
  if (!message) return undefined;
  const full = await json<{ Text: string; Subject: string }>(
    await fetch(`${MAILPIT}/api/v1/message/${message.ID}`),
  );
  return { id: message.ID, subject: full.Subject, text: full.Text };
}

async function pollMail(address: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const mail = await mailTo(address);
    if (mail) return mail;
    await new Promise((r) => setTimeout(r, 500));
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------------
// Fixtures: stack checks, a real Keycloak user for the invitee, password grant on the web client for API calls
// ---------------------------------------------------------------------------------------------------------------------

let webClientDirectGrants: boolean | undefined;
let webClientId = '';
let newhireKeycloakId = '';

const state: {
  orgA?: string;
  orgB?: string;
  invitationId?: string;
  inviteLink?: string;
  membershipId?: string;
} = {};

test.beforeAll(async () => {
  const [idp, api, mail] = await Promise.all([
    fetch(`${ISSUER}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000) }),
    fetch(`${API}/health`, { signal: AbortSignal.timeout(5000) }),
    fetch(`${MAILPIT}/api/v1/info`, { signal: AbortSignal.timeout(5000) }),
  ]);
  expect(idp.ok, `Keycloak must be running at ${ISSUER}`).toBe(true);
  expect(api.ok, `the API must be running at ${API}`).toBe(true);
  expect(mail.ok, `Mailpit must be running at ${MAILPIT}`).toBe(true);

  const token = await keycloakAdminToken();
  // The demo drives the API directly as the owner; the web client's password grant is enabled for the run only.
  const clients = await json<{ id: string }[]>(
    await kcAdmin(`/clients?clientId=${WEB_CLIENT}`, { token }),
  );
  webClientId = clients[0]!.id;
  const client = await json<Record<string, unknown>>(
    await kcAdmin(`/clients/${webClientId}`, { token }),
  );
  webClientDirectGrants = client.directAccessGrantsEnabled as boolean;
  const enabled = await kcAdmin(`/clients/${webClientId}`, {
    token,
    method: 'PUT',
    body: JSON.stringify({ ...client, directAccessGrantsEnabled: true }),
  });
  expect(enabled.status).toBe(204);

  // The invitee exists in Keycloak (verified e-mail, known password) but nowhere in PLAN until they accept.
  const created = await kcAdmin('/users', {
    token,
    method: 'POST',
    body: JSON.stringify({
      username: NEWHIRE.email,
      email: NEWHIRE.email,
      firstName: NEWHIRE.firstName,
      lastName: NEWHIRE.lastName,
      enabled: true,
      emailVerified: true,
      credentials: [{ type: 'password', value: PASSWORD, temporary: false }],
    }),
  });
  expect(created.status, await created.text()).toBe(201);
  newhireKeycloakId = created.headers.get('location')!.split('/').pop()!;
});

test.afterAll(async () => {
  try {
    const token = await keycloakAdminToken();
    if (newhireKeycloakId)
      await kcAdmin(`/users/${newhireKeycloakId}`, { token, method: 'DELETE' });
    if (webClientId && webClientDirectGrants !== undefined) {
      const client = await json<Record<string, unknown>>(
        await kcAdmin(`/clients/${webClientId}`, { token }),
      );
      await kcAdmin(`/clients/${webClientId}`, {
        token,
        method: 'PUT',
        body: JSON.stringify({ ...client, directAccessGrantsEnabled: webClientDirectGrants }),
      });
    }
  } catch {
    /* stack already down */
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// The demo
// ---------------------------------------------------------------------------------------------------------------------

test.describe('Phase 1 demo: two isolated organizations, invite, sign-in, audited role change', () => {
  test('1. two organizations exist and each owner belongs to exactly one', async () => {
    const a = await organizationsOf('ownerA@orga.test');
    const b = await organizationsOf('ownerB@orgb.test');
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(a[0]!.organizationName).toContain('Org A');
    expect(b[0]!.organizationName).toContain('Org B');
    expect(a[0]!.organizationId).not.toBe(b[0]!.organizationId);
    state.orgA = a[0]!.organizationId;
    state.orgB = b[0]!.organizationId;
  });

  test('2. the owner of Org A invites a new member from the members page and the worker delivers the e-mail', async ({
    page,
  }) => {
    await signInAs(page, 'ownerA@orga.test');
    await page.goto('/organization/members');
    await ready(page);
    await page.getByRole('button', { name: 'Invite member' }).click();
    const dialog = page.getByRole('dialog', { name: 'Invite a member' });
    // Typed in mixed case on purpose: e-mail addresses are normalized to lowercase at the input boundary.
    await dialog.getByLabel(/Email address/).fill(NEWHIRE.email.replace('newhire', 'NewHire'));
    await dialog.getByRole('combobox', { name: /^Role/ }).click();
    await page.getByRole('option', { name: 'Employee' }).click();
    await dialog.getByRole('combobox', { name: /Choose a department/ }).click();
    await page.getByRole('option').first().click();
    await dialog.getByRole('button', { name: 'Send invitation' }).click();
    const shown = await dialog.getByTestId('invite-link').inputValue();
    expect(shown).toMatch(/\/invites\/[A-Za-z0-9_-]{43,}$/);

    const owner = await apiAs('ownerA@orga.test', state.orgA!);
    const listed = await owner.get(`/organizations/${state.orgA}/invitations`);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    const issued = listed.body.items.find((i: { email: string }) => i.email === NEWHIRE.email);
    expect(issued, 'the invitation is stored with the lowercased address').toBeTruthy();
    expect(issued).toMatchObject({ status: 'pending', role: { key: 'employee' } });
    state.invitationId = issued.id;

    // Delivered by the real worker (outbox -> dispatcher -> queue -> SMTP -> Mailpit): nothing here plays its part.
    const mail = await pollMail(NEWHIRE.email, 30_000);
    expect(mail, `no invitation e-mail for ${NEWHIRE.email} in Mailpit`).toBeTruthy();
    expect(mail!.subject).toContain('Org A');
    const link = mail!.text.match(/https?:\/\/[^\s]+\/invites\/[A-Za-z0-9_-]+/)?.[0];
    expect(link, 'the e-mail carries the /invites/<token> link').toBeTruthy();
    expect(link).toBe(shown); // the very link the owner saw in the dialog
    state.inviteLink = link;
    expect(link!.startsWith(APP_URL)).toBe(true);
  });

  test('3. the member signs in through real Keycloak and accepts the invitation', async ({
    page,
  }) => {
    await page.goto(state.inviteLink!);
    // Not signed in yet: the invitation page offers to sign in, then comes back to accept.
    await ready(page);
    await page.locator('#sign-in-to-accept').click();
    await keycloakLogin(page, NEWHIRE.email);
    await page.waitForURL(/\/invites\//);
    await ready(page);
    await page.locator('#accept-invite').click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.locator('#org-switch')).toContainText('Org A');
    await page.locator('#me-menu').click();
    await expect(page.locator('#me-menu')).toContainText(NEWHIRE.firstName);
    await page.keyboard.press('Escape');

    // The link is single-use: opening it again no longer offers to accept.
    await page.goto(state.inviteLink!);
    await expect(page.locator('#accept-invite')).toHaveCount(0);
    await page.context().clearCookies();
  });

  test('4. the new member is an Employee of Org A only, with no administration rights', async () => {
    const member = await apiAs(NEWHIRE.email, state.orgA!);
    const me = await member.get('/me');
    expect(me.status).toBe(200);
    expect(me.body.memberships.map((m: { organizationId: string }) => m.organizationId)).toEqual([
      state.orgA,
    ]);
    expect(me.body.activeOrganization.roles.map((r: { key: string }) => r.key)).toEqual([
      'employee',
    ]);
    state.membershipId = me.body.activeOrganization.membershipId;
    expect((await member.get('/members')).status).toBe(403);
    expect((await member.post('/roles', { name: 'x', permissions: [] })).status).toBe(403);
    expect((await member.get(`/audit-logs`)).status).toBe(403);
  });

  test('5. the owner changes the role and the change is audited and visible in the audit API', async () => {
    const owner = await apiAs('ownerA@orga.test', state.orgA!);
    const roles = await owner.get('/roles');
    const lead = roles.body.items.find((r: { key: string }) => r.key === 'team_lead');
    const grants = await owner.get(`/memberships/${state.membershipId}/grants`);
    expect(grants.status).toBe(200);
    const employeeGrant = grants.body.find((g: { roleKey: string }) => g.roleKey === 'employee');
    const departmentId = employeeGrant.scopeId as string;

    const granted = await owner.post(`/memberships/${state.membershipId}/grants`, {
      roleId: lead.id,
      scopeType: 'department',
      scopeId: departmentId,
    });
    expect(granted.status, JSON.stringify(granted.body)).toBe(201);
    const revoke = await fetch(
      `${API}/api/v1/memberships/${state.membershipId}/grants/${employeeGrant.id}`,
      {
        method: 'DELETE',
        headers: {
          authorization: `Bearer ${await accessToken('ownerA@orga.test')}`,
          'x-org-id': state.orgA!,
        },
      },
    );
    expect(revoke.status).toBe(204);

    // The member's authority changed on the very next request.
    const member = await apiAs(NEWHIRE.email, state.orgA!);
    const me = await member.get('/me');
    expect(me.body.activeOrganization.roles.map((r: { key: string }) => r.key)).toEqual([
      'team_lead',
    ]);

    // Audited: actor, resource and what changed are readable through the audit API.
    const audit = await owner.get(`/audit-logs?limit=100`);
    expect(audit.status, JSON.stringify(audit.body)).toBe(200);
    const mine = (
      audit.body.items as {
        operation: string;
        resourceId: string;
        actorUserId: string;
        summary: any;
      }[]
    ).filter((i) => i.resourceId === state.membershipId);
    const ops = mine.map((i) => i.operation);
    expect(ops).toEqual(expect.arrayContaining(['grant.create', 'grant.revoke']));
    const created = mine.find(
      (i) => i.operation === 'grant.create' && i.summary?.role?.key === 'team_lead',
    );
    const revoked = mine.find(
      (i) => i.operation === 'grant.revoke' && i.summary?.role?.key === 'employee',
    );
    expect(created, 'grant.create for team_lead').toBeTruthy();
    expect(revoked, 'grant.revoke for employee').toBeTruthy();
    expect(created!.actorUserId).toBe(revoked!.actorUserId);
    const invites = (audit.body.items as { operation: string }[]).map((i) => i.operation);
    expect(invites).toEqual(expect.arrayContaining(['member.invite', 'member.invite.accept']));
  });

  test('6. the owner of Org B cannot see anything of Org A', async ({ page }) => {
    const ownerB = await apiAs('ownerB@orgb.test', state.orgB!);

    // Own data only.
    const members = await ownerB.get('/members?limit=100');
    expect(members.status).toBe(200);
    const emails = members.body.items.map((m: { email: string }) => m.email);
    expect(emails).toEqual(expect.arrayContaining(['ownerb@orgb.test']));
    expect(emails.filter((e: string) => e.endsWith('@orga.test'))).toEqual([]);
    expect(emails).not.toContain(NEWHIRE.email);

    // Org A's resources, by id, under Org B's own header and under Org A's header.
    const owner = await apiAs('ownerA@orga.test', state.orgA!);
    const orgAMembers = (await owner.get('/members?limit=100')).body.items as { id: string }[];
    for (const m of orgAMembers.slice(0, 3))
      expect((await ownerB.get(`/members/${m.id}`)).status).toBe(404);
    expect((await ownerB.get(`/organizations/${state.orgA}`)).status).toBe(404);
    expect((await ownerB.get(`/organizations/${state.orgA}/invitations`)).status).toBe(404);
    expect((await ownerB.get(`/memberships/${state.membershipId}/grants`)).status).toBe(404);
    const foreignHeader = await apiAs('ownerB@orgb.test', state.orgA!);
    expect((await foreignHeader.get('/members')).status).toBe(403);
    expect((await foreignHeader.get('/audit-logs')).status).toBe(403);

    // Org B's audit trail has none of Org A's events.
    const audit = await ownerB.get('/audit-logs?limit=100');
    expect(audit.status).toBe(200);
    expect(
      (audit.body.items as { resourceId: string }[]).some(
        (i) => i.resourceId === state.membershipId || i.resourceId === state.invitationId,
      ),
    ).toBe(false);

    // And in the browser: Org B's owner sees only Org B.
    await page.goto('/login');
    await page.getByRole('button', { name: /continue with sso/i }).click();
    await keycloakLogin(page, 'ownerB@orgb.test');
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.locator('#org-switch')).toContainText('Org B');
    await page.goto('/select-organization');
    await expect(page.locator('[data-org]')).toHaveCount(1);
    await expect(page.getByText('Org A')).toHaveCount(0);
    await expect(page.getByText(NEWHIRE.email)).toHaveCount(0);
    await page.context().clearCookies();
  });
});
