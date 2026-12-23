import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { hasPermission } from '../../../apps/web/src/lib/permissions';
import { toUiPermissions } from '../../../apps/web/src/lib/permission-keys';
import { BASE, PASSWORD, msg, psql, q, type Locale } from '../journey-helpers';
import { ready, seedPrefs, type Theme } from '../shell/helpers';
import type { Ctx, Fixtures, Kind } from './routes';

/**
 * Shared plumbing of the route x role matrix. The matrix organization ("Matrix Org", seeded) has exactly one login per
 * default role, so no other spec ever changes what these users may do.
 */
export const ROLES = [
  'owner',
  'executive',
  'department_manager',
  'project_manager',
  'team_lead',
  'employee',
  'marketing_manager',
  'creator',
  'publisher',
  'client',
] as const;
export type Role = (typeof ROLES)[number];
export const emailOf = (role: Role): string => `mx-${role.replace(/_/g, '-')}@orgm.test`;

const ISSUER = process.env.OIDC_ISSUER ?? 'http://localhost:8080/realms/plan';
const API = process.env.API_URL ?? 'http://localhost:4000';
const WEB_CLIENT_SECRET = process.env.OIDC_CLIENT_SECRET ?? 'plan-web-dev-secret';

export const matrixOrgId = (): string =>
  psql(`SELECT id FROM organizations WHERE slug = 'org-matrix'`);

const memberOf = (role: Role): string =>
  psql(
    `SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = ${q(emailOf(role))}`,
  );

let fixtures: Fixtures | undefined;
/** Idempotent per worker: one project with all the staff on it and the seeded approval template of the matrix org. */
export function matrixFixtures(): Fixtures {
  if (fixtures) return fixtures;
  const org = matrixOrgId();
  const owner = memberOf('owner');
  const code = 'MXP';
  let projectId = psql(
    `SELECT id FROM projects WHERE organization_id = ${q(org)} AND code = ${q(code)}`,
  );
  if (!projectId)
    projectId = psql(`
      INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id)
      VALUES (${q(org)}, ${q(code)}, 'Matrix project', ${q(owner)}, '2026-12-01', '2027-06-30', 'active'::project_status, 'org', ${q(owner)})
      RETURNING id`).split('\n')[0]!;
  // Nobody sees a project they are not in: every member of staff is on its team.
  psql(`
    INSERT INTO project_members (organization_id, project_id, membership_id, role)
    SELECT m.organization_id, ${q(projectId)}::uuid, m.id, 'contributor'::project_member_role
      FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.organization_id = ${q(org)} AND lower(u.email) <> ${q(emailOf('client'))}
    ON CONFLICT DO NOTHING`);
  // Off by default; on here, so the page itself is opened by every role and checked in every combination.
  psql(`
    INSERT INTO tenant_feature_flags (organization_id, key, enabled) VALUES (${q(org)}, 'chat', true)
    ON CONFLICT (organization_id, key) DO UPDATE SET enabled = true`);
  const templateId = psql(
    `SELECT id FROM approval_templates WHERE organization_id = ${q(org)} AND key = 'change-request'`,
  );
  expect(projectId, 'matrix project').toMatch(/^[0-9a-f-]{36}$/);
  expect(templateId, 'seeded change-request template of the matrix org').toMatch(/^[0-9a-f-]{36}$/);
  fixtures = { projectId, templateId };
  return fixtures;
}

interface Me {
  activeOrganization: {
    membershipType: 'internal' | 'client';
    permissions: string[];
    scopedPermissions?: string[];
  } | null;
}

const ctxCache = new Map<Role, Ctx>();
/** What the web UI will allow this role: the API's effective permissions mapped exactly as the web session does. */
export async function roleCtx(role: Role): Promise<Ctx> {
  const hit = ctxCache.get(role);
  if (hit) return hit;
  const tokenRes = await fetch(`${ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'plan-web',
      client_secret: WEB_CLIENT_SECRET,
      username: emailOf(role),
      password: PASSWORD,
      scope: 'openid email profile',
    }),
  });
  expect(tokenRes.status, `token for ${role}`).toBe(200);
  const token = ((await tokenRes.json()) as { access_token: string }).access_token;
  const meRes = await fetch(`${API}/api/v1/me`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
      'x-org-id': matrixOrgId(),
    },
  });
  expect(meRes.status, `GET /me as ${role}`).toBe(200);
  const active = ((await meRes.json()) as Me).activeOrganization;
  expect(active, `${role} is a member of the matrix org`).not.toBeNull();
  const ui = toUiPermissions([...active!.permissions, ...(active!.scopedPermissions ?? [])], {
    membershipType: active!.membershipType,
  });
  const ctx: Ctx = {
    can: (req) => hasPermission(ui, req),
    client: role === 'client',
  };
  ctxCache.set(role, ctx);
  return ctx;
}

type State = Awaited<ReturnType<BrowserContext['storageState']>>;
const states = new Map<Role, State>();

/** Real Keycloak sign-in once per role and worker; later contexts reuse the session cookies. */
export async function signedIn(
  browser: Browser,
  role: Role,
  opts: { locale?: Locale; theme?: Theme; mobile?: boolean } = {},
): Promise<BrowserContext> {
  let state = states.get(role);
  if (!state) {
    const ctx = await browser.newContext();
    await seedPrefs(ctx, BASE, { locale: 'en' });
    const page = await ctx.newPage();
    await page.goto('/login');
    await ready(page);
    await page.getByRole('button', { name: /Continue with SSO/ }).click();
    await page.waitForURL(/\/realms\/plan\/protocol\/openid-connect\/auth/);
    await page.locator('#username').fill(emailOf(role));
    await page.locator('#password').fill(PASSWORD);
    await page.locator('#kc-login').click();
    await page.waitForURL((u) => !u.href.includes('/realms/'));
    state = await ctx.storageState();
    states.set(role, state);
    await ctx.close();
  }
  const context = await browser.newContext({
    storageState: state,
    ...(opts.mobile
      ? {
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
          deviceScaleFactor: 3,
        }
      : { viewport: { width: 1280, height: 800 } }),
  });
  await seedPrefs(context, BASE, {
    locale: opts.locale ?? 'en',
    theme: opts.theme ?? 'light',
    org: matrixOrgId(),
  });
  return context;
}

function markers(locale: Locale) {
  return {
    noAccess: [msg(locale, 'states.noAccessTitle')],
    notFound: [
      'states.notFoundTitle',
      'invites.notFoundTitle',
      'projects.notFoundTitle',
      'tasks.notFoundTitle',
      'portal.project.notFoundTitle',
      'portal.content.notFoundTitle',
    ].map((k) => msg(locale, k)),
    failed: [msg(locale, 'org.common.loadFailed'), msg(locale, 'states.errorTitle')],
  };
}

export interface Seen {
  kind: Kind | 'error';
  at: string;
  status: number;
}

/** Opens `url` and classifies what the user gets. A load failure or a 5xx is `error` (never an expected outcome). */
export async function visit(page: Page, url: string, locale: Locale = 'en'): Promise<Seen> {
  const res = await page.goto(url);
  await page.waitForLoadState('domcontentloaded');
  // Loaded once the main heading or a full-page state heading (not found / no access use h3) is in the page.
  // A visible one: streamed content waits in a hidden element, and its words are not read below.
  await expect(
    page.locator('main h1, main h2, main h3, h1').filter({ visible: true }).first(),
  ).toBeAttached();
  const status = res?.status() ?? 0;
  const at = new URL(page.url()).pathname;
  const text = await page.locator('body').innerText();
  const m = markers(locale);
  const has = (list: string[]) => list.some((s) => text.includes(s));
  let kind: Seen['kind'];
  if (status >= 500 || has(m.failed)) kind = 'error';
  else if (status === 404 || has(m.notFound)) kind = 'not-found';
  else if (has(m.noAccess)) kind = 'no-access';
  else kind = 'renders';
  return { kind, at, status };
}
