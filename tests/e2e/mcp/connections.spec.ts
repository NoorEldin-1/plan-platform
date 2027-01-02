import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, type Page } from '@playwright/test';
import { test } from '../fixtures';
import {
  DESKTOP,
  expectNoOverflow,
  membershipOf,
  msg,
  psql,
  q,
  settledAxe,
  signInContext,
  type Locale,
} from '../journey-helpers';
import { ready } from '../shell/helpers';

/**
 * `/me/connections` against the REAL stack: create a personal access token in the UI, use it from this test with the
 * official MCP SDK client to create a task, see the task in the UI and the "via" badge in the audit log, revoke the
 * token in the UI, and the same token is then refused with 401. Plus Arabic at 360px (no overflow, axe clean) and
 * keyboard reachability. Runs in org B with the `mcp.server` flag switched on for the spec only.
 */
const OWNER = 'ownerB@orgb.test';
const API = process.env.API_URL ?? 'http://localhost:4000';
const MARK = Date.now().toString(36).toUpperCase().slice(-4);
const CODE = `MC${MARK}`.slice(0, 6);
const SMALL = { width: 360, height: 740 };
const CLIENT_NAME = 'plan-e2e';

test.describe.configure({ mode: 'serial' });

let projectId = '';
const orgB = (): string =>
  psql(`SELECT organization_id FROM memberships WHERE id = ${q(membershipOf(OWNER))}`);
const mcpUrl = (): string => `${API}/api/v1/mcp/${orgB()}`;

function setMcpFlag(on: boolean): void {
  psql(`
    INSERT INTO tenant_feature_flags (organization_id, key, enabled) VALUES (${q(orgB())}, 'mcp.server', ${on})
    ON CONFLICT (organization_id, key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`);
}

test.beforeAll(() => {
  setMcpFlag(true);
  projectId = psql(`
    INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id)
    SELECT organization_id, ${q(CODE)}, ${q(`MCP project ${MARK}`)}, id, '2026-12-01', '2027-06-30', 'active', 'members', id
      FROM memberships WHERE id = ${q(membershipOf(OWNER))}
    RETURNING id`).split('\n')[0]!;
});

test.afterAll(() => {
  setMcpFlag(false);
});

async function openConnections(page: Page): Promise<void> {
  // the flag caches (API and web) are short; the page exists once the session sees the flag
  await expect(async () => {
    await page.goto('/me/connections');
    await ready(page);
    await expect(page.getByTestId('mcp-connections')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: CLIENT_NAME, version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(mcpUrl()), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

async function createToken(page: Page, locale: Locale, name: string): Promise<string> {
  await page.getByTestId('mcp-token-name').fill(name);
  await page.getByRole('button', { name: msg(locale, 'mcpServer.tokens.readWrite') }).click();
  await page.getByTestId('mcp-token-create').click();
  const secret = page.getByTestId('mcp-secret');
  await expect(secret).toBeVisible();
  const token = await secret.inputValue();
  expect(token).toMatch(/^plan_pat_[0-9A-Za-z]{32}$/);
  await settledAxe(page);
  await page.getByTestId('mcp-secret-done').click();
  await expect(secret).toBeHidden();
  return token;
}

test('a token made in the UI works over MCP, shows in the audit log, and stops after revoke', async ({
  browser,
}) => {
  const context = await signInContext(browser, OWNER, 'en', DESKTOP);
  const page = await context.newPage();
  try {
    await openConnections(page);
    await expect(page.getByTestId('mcp-url')).toHaveValue(new RegExp(`/api/v1/mcp/${orgB()}$`));
    await expect(page.getByTestId('mcp-url')).toHaveAttribute('dir', 'ltr');
    await settledAxe(page);

    const name = `E2E token ${MARK}`;
    const token = await createToken(page, 'en', name);
    const row = page.getByTestId('mcp-token-row').filter({ hasText: name });
    await expect(row).toHaveAttribute('data-status', 'active');
    await expect(row).toContainText(msg('en', 'mcpServer.tokens.readWrite'));
    await expect(row).toContainText(token.slice(0, 12));

    // the official SDK client, with the personal token as Bearer
    const title = `Made over MCP ${MARK}`;
    const client = await connect(token);
    const result = (await client.callTool({
      name: 'create_task',
      arguments: { projectId, title },
    })) as { isError?: boolean; content: { type: string; text: string }[] };
    await client.close();
    expect(result.isError ?? false).toBe(false);
    const taskId = psql(
      `SELECT id FROM tasks WHERE project_id = ${q(projectId)} AND title = ${q(title)}`,
    );
    expect(taskId).toMatch(/^[0-9a-f-]{36}$/);

    // visible in the UI
    await page.goto(`/tasks/${taskId}`);
    await ready(page);
    await expect(page.getByText(title).first()).toBeVisible();

    // the audit log names the client
    await page.goto('/admin/audit?operation=task.create');
    await ready(page);
    await expect(
      page.getByTestId('audit-channel').filter({ hasText: CLIENT_NAME }).first(),
    ).toBeVisible();

    // revoke in the UI (confirm dialog), then the token is refused
    await openConnections(page);
    await row.getByTestId('mcp-token-revoke').click();
    const dialog = page.getByRole('dialog').filter({ hasText: name });
    await expect(dialog).toBeVisible();
    await dialog
      .getByRole('button', { name: msg('en', 'mcpServer.tokens.revoke'), exact: true })
      .click();
    await expect(row).toHaveAttribute('data-status', 'revoked');
    await expect(row.getByTestId('mcp-token-revoke')).toHaveCount(0);

    await expect(connect(token)).rejects.toThrow();
    const raw = await fetch(mcpUrl(), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    expect(raw.status).toBe(401);
  } finally {
    await context.close();
  }
});

test('a protected action waits for the person: approved in the UI, it runs once', async ({
  browser,
}) => {
  const context = await signInContext(browser, OWNER, 'ar', SMALL);
  const page = await context.newPage();
  try {
    await openConnections(page);
    const token = await createToken(page, 'ar', `Approvals ${MARK}`);
    const maker = await connect(token);
    await maker.callTool({
      name: 'create_task',
      arguments: { projectId, title: `Throw-away ${MARK}` },
    });
    await maker.close();
    const one = `project_id = ${q(projectId)} AND title = ${q(`Throw-away ${MARK}`)}`;
    const taskId = psql(`SELECT id FROM tasks WHERE ${one}`);
    const version = Number(psql(`SELECT version FROM tasks WHERE ${one}`));
    const deleted = () => psql(`SELECT deleted_at IS NOT NULL FROM tasks WHERE ${one}`);
    const remove = async () => {
      const client = await connect(token);
      const r = (await client.callTool({
        name: 'delete_task',
        arguments: { id: taskId, expectedVersion: version },
      })) as { isError?: boolean; content: { text: string }[] };
      await client.close();
      expect(r.isError ?? false, r.content[0]?.text).toBe(false);
      return JSON.parse(r.content[0]!.text) as { status?: string; approveAt?: string } | null;
    };
    const asked = await remove();
    expect(asked?.status).toBe('approval_required');
    expect(deleted()).toBe('f');

    const link = new URL(asked!.approveAt!);
    await page.goto(`${link.pathname}${link.search}`);
    await ready(page);
    const row = page.getByTestId('mcp-approval-row').filter({ hasText: `Throw-away ${MARK}` });
    await expect(row).toHaveAttribute('data-focus', 'true');
    await expect(row).toContainText(msg('ar', 'mcpServer.approvals.tools.delete_task'));
    await expect(row).toBeInViewport();
    await expectNoOverflow(page);
    await settledAxe(page);
    await row.getByTestId('mcp-approval-approve').click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: msg('ar', 'mcpServer.approvals.approve'), exact: true })
      .click();
    await expect(page.getByTestId('mcp-approval-row')).toHaveCount(0);

    const done = await remove();
    expect(done?.status).not.toBe('approval_required');
    expect(deleted()).toBe('t');
  } finally {
    await context.close();
  }
});

const ISSUER = process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/plan';
interface Tokens {
  access_token: string;
  refresh_token: string;
}

async function tokenRequest(form: Record<string, string>): Promise<Tokens> {
  const res = await fetch(`${ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({ client_id: 'plan-mcp', ...form }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as Tokens;
}

const claimsOf = (jwt: string): { azp?: string; sid?: string } =>
  JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString('utf8'));

test('an app connected over OAuth: consent page, MCP only, seen and cut in the UI', async ({
  browser,
}) => {
  // What Claude Code does: a loopback listener, PKCE, the browser of the signed-in person.
  const codes: string[] = [];
  const listener = createServer((req, res) => {
    const code = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('code');
    if (code) codes.push(code);
    res.end('done');
  });
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const redirect = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/callback`;
  const verifier = randomBytes(32).toString('base64url');
  const authorize = (locale: Locale): string =>
    `${ISSUER}/protocol/openid-connect/auth?${new URLSearchParams({
      client_id: 'plan-mcp',
      response_type: 'code',
      redirect_uri: redirect,
      scope: 'openid offline_access',
      prompt: 'consent',
      ui_locales: locale,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString()}`;

  const context = await signInContext(browser, OWNER, 'en', SMALL);
  const page = await context.newPage();
  try {
    await page.goto(authorize('ar'));
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('#kc-oauth li')).toHaveCount(3);
    await expectNoOverflow(page);
    await settledAxe(page);

    await page.goto(authorize('en'));
    await expect(page.getByRole('heading', { name: 'Connect an AI app to Plane' })).toBeVisible();
    await expectNoOverflow(page);
    await settledAxe(page);
    await page.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect.poll(() => codes.length).toBe(1);

    const first = await tokenRequest({
      grant_type: 'authorization_code',
      code: codes[0]!,
      redirect_uri: redirect,
      code_verifier: verifier,
    });
    const claims = claimsOf(first.access_token);
    expect(claims.azp).toBe('plan-mcp');
    expect(claims.sid).toBeTruthy();
    const second = await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: first.refresh_token,
    });
    expect(claimsOf(second.access_token).sid).toBe(claims.sid);

    const rest = await fetch(`${API}/api/v1/me`, {
      headers: { authorization: `Bearer ${second.access_token}` },
    });
    expect(rest.status).toBe(401);
    const client = await connect(second.access_token);
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    await client.close();

    await openConnections(page);
    const row = page.getByTestId('mcp-app-row').filter({ hasText: CLIENT_NAME });
    await expect(row).toHaveCount(1);
    await expectNoOverflow(page);
    await settledAxe(page);
    await row.getByTestId('mcp-app-revoke').click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: msg('en', 'mcpServer.apps.revoke'), exact: true })
      .click();
    await expect(row).toHaveCount(0);
    await expect(connect(second.access_token)).rejects.toThrow();
    const third = await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: second.refresh_token,
    });
    await expect(connect(third.access_token)).rejects.toThrow();
  } finally {
    await context.close();
    listener.close();
  }
});

test('Arabic at 360px: RTL, no overflow, axe clean, the address stays LTR', async ({ browser }) => {
  const context = await signInContext(browser, OWNER, 'ar', SMALL);
  const page = await context.newPage();
  try {
    await openConnections(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { name: msg('ar', 'mcpServer.title') })).toBeVisible();
    await expect(page.getByTestId('mcp-url')).toHaveAttribute('dir', 'ltr');
    await expectNoOverflow(page);
    await settledAxe(page);
    for (const tab of ['claudeCode', 'claudeDesktop', 'other'] as const) {
      await page.getByRole('tab', { name: msg('ar', `mcpServer.clients.${tab}`) }).click();
      await expectNoOverflow(page);
    }
    await createToken(page, 'ar', `توكن ${MARK}`);
    await expectNoOverflow(page);
    await settledAxe(page);
  } finally {
    await context.close();
  }
});

test('keyboard: the client tabs, the copy button and the token form are reachable', async ({
  browser,
}) => {
  const context = await signInContext(browser, OWNER, 'en', DESKTOP);
  const page = await context.newPage();
  try {
    await openConnections(page);
    const tab = page.getByRole('tab', { name: msg('en', 'mcpServer.clients.claudeAi') });
    await tab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(
      page.getByRole('tab', { name: msg('en', 'mcpServer.clients.claudeCode') }),
    ).toBeFocused();
    await expect(page.getByTestId('mcp-command')).toHaveValue(
      /^claude mcp add --transport http plan https?:\/\//,
    );

    await page.getByTestId('mcp-url').focus();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('mcp-url-copy')).toBeFocused();

    await page.getByTestId('mcp-token-name').focus();
    await page.keyboard.type(`Keyboard ${MARK}`);
    // Tab walks forward through the access and expiry choices to the submit button
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press('Tab');
      if (
        await page.getByTestId('mcp-token-create').evaluate((el) => el === document.activeElement)
      )
        break;
    }
    await expect(page.getByTestId('mcp-token-create')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('mcp-secret')).toBeVisible();
    // Escape does not drop the one-time token
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('mcp-secret')).toBeVisible();
    await page.getByTestId('mcp-secret-done').click();
  } finally {
    await context.close();
  }
});
