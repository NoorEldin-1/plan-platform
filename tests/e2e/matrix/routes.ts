/**
 * The route inventory of the route x role matrix: EVERY page of the web app (each `page.tsx` under
 * apps/web/src/app, route groups removed) plus the placeholder sections the catch-all serves. `inventory.spec.ts`
 * compares this list with the app directory and with the sidebar model (nav.ts), so adding a page without listing it
 * here fails the suite.
 *
 * Each entry says what the page itself gates on (the `hasPermission` checks in its page.tsx, any-of within a list),
 * so the expected outcome for a role follows from the permissions the API grants that role:
 *   renders    the page content
 *   no-access  the no-access state (permission missing)
 *   not-found  404 (an id that does not exist, an unknown token, a dev-only route in production)
 * `at` is where the browser ends up when the page redirects.
 */

export type Kind = 'renders' | 'no-access' | 'not-found';
export interface Outcome {
  kind: Kind;
  /** Final pathname when the route redirects (default: the requested path). */
  at?: string;
}

/** Permission check of the web UI (same semantics as apps/web/src/lib/permissions.ts): any-of. */
export type Can = (required: string | readonly string[]) => boolean;

export interface Fixtures {
  /** A project of the matrix organization, visible organization-wide. */
  projectId: string;
  /** The seeded change-request approval template of the matrix organization. */
  templateId: string;
}

export interface Ctx {
  can: Can;
  /** The role is a client (portal-only) membership. */
  client: boolean;
}

export interface RouteSpec {
  /** Route template as in the app directory: `/projects/[id]/board`. */
  template: string;
  /** Concrete URL to open. */
  url: (f: Fixtures) => string;
  expect: (c: Ctx, f: Fixtures) => Outcome;
  /** Served by the catch-all `[...slug]` placeholder (no page.tsx of its own). */
  placeholder?: boolean;
}

/** A well-formed id that matches nothing: detail routes answer 404 to a permitted role. */
export const MISSING_ID = '00000000-0000-4000-8000-00000000a404';

const R = (kind: Kind, at?: string): Outcome => (at ? { kind, at } : { kind });
const RENDERS = R('renders');

/** Staff shell page: clients are always sent to the portal; otherwise the page's own permission gate decides. */
const shell =
  (gate?: (can: Can) => boolean, permitted: Kind = 'renders') =>
  (c: Ctx): Outcome => {
    if (c.client) return R('renders', '/portal');
    if (gate && !gate(c.can)) return R('no-access');
    return R(permitted);
  };
const need = (req: string | readonly string[]) => (can: Can) => can(req);
const APPROVALS = [
  'approval.request',
  'approval.decide',
  'approval.delegate',
  'approval.manage_templates',
] as const;

function route(
  template: string,
  expect: RouteSpec['expect'],
  url?: RouteSpec['url'],
  placeholder?: boolean,
): RouteSpec {
  return {
    template,
    url: url ?? (() => template),
    expect,
    ...(placeholder ? { placeholder } : {}),
  };
}
const missing = (template: string) => () => template.replace(/\[[^\]]+\]/g, MISSING_ID);
const inProject = (template: string) => (f: Fixtures) => template.replace('[id]', f.projectId);

export const ROUTES: readonly RouteSpec[] = [
  // ---- root, bare and dev ----
  route('/', (c) => (c.client ? R('renders', '/portal') : R('renders', '/dashboard'))),
  route('/login', () => RENDERS),
  route('/mfa-required', () => RENDERS),
  route('/unsubscribe', () => RENDERS), // from an e-mail: says so when the link is not valid
  route('/guide', () => RENDERS), // public user guide: renders for everyone, signed in or not
  route('/select-organization', () => RENDERS),
  route(
    '/invites/[token]',
    () => R('not-found'),
    () => '/invites/matrix-unknown-token',
  ),
  // The design-system gallery is dev-only: the production build has no such route.
  route('/components', () => R('not-found')),

  // ---- client portal (staff accounts are sent to their dashboard) ----
  route('/portal', (c) => (c.client ? RENDERS : R('renders', '/dashboard'))),
  route('/portal/approvals', (c) => (c.client ? RENDERS : R('renders', '/dashboard'))),
  route(
    '/portal/approvals/content/[requestId]',
    (c) => (c.client ? R('not-found') : R('renders', '/dashboard')),
    missing('/portal/approvals/content/[requestId]'),
  ),
  route(
    '/portal/projects/[id]',
    (c) => (c.client ? R('not-found') : R('renders', '/dashboard')),
    missing('/portal/projects/[id]'),
  ),

  // ---- home and personal ----
  route('/dashboard', shell()),
  route('/notifications', shell()),
  route('/chat', shell()), // `matrixFixtures` turns the `chat` flag on for the matrix organization
  route('/me', (c) => (c.client ? R('renders', '/portal') : R('renders', '/me/tasks'))),
  route('/me/tasks', shell(need('task.read'))),
  route('/me/projects', shell(need('project.read'))),
  route('/me/goals', shell(need('goal.read'))),
  route('/me/documents', shell(need('knowledge.read'))),
  route('/me/report', shell(need('daily_report.submit'))),
  route('/me/team-reports', shell(need('daily_report.read'))),
  route('/search', shell()),
  route('/account', shell()),
  route('/me/approvals', shell(need('approval.decide'))),
  route('/me/calendar', shell(need('task.read'))),
  route('/me/leave', shell(need('timesheet.log'))),
  route('/me/time', shell(need('timesheet.log'))),
  // MCP connections: the `mcp.server` flag is off by default, so the page is the shell 404 for staff.
  route('/me/connections', shell(undefined, 'not-found')),
  route(
    '/me/timesheets',
    shell((can) => can('timesheet.log') && can('timesheet.submit')),
  ),
  route(
    '/me/timesheets/[id]',
    shell(
      need(['timesheet.log', 'timesheet.submit', 'timesheet.read', 'timesheet.approve']),
      'not-found',
    ),
    missing('/me/timesheets/[id]'),
  ),
  route('/me/timesheets/review', shell(need(['timesheet.read', 'timesheet.approve']))),

  // ---- organization ----
  route('/organization', (c) => {
    const o = shell(need(['member.read', 'org.manage']))(c);
    return c.client ? o : { ...o, at: '/organization/members' };
  }),
  route('/organization/members', shell(need(['member.read', 'org.manage']))),
  route('/organization/departments', shell(need(['department.manage', 'member.read']))),
  route('/organization/roles', shell(need(['role.manage', 'role.grant', 'member.read']))),
  route('/organization/teams', shell(need(['team.manage', 'member.read']))),
  route(
    '/organization/schedules',
    shell(need(['workload.read', 'workload.manage', 'timesheet.log'])),
  ),

  // ---- projects ----
  route('/projects', shell(need('project.read'))),
  route('/projects/new', shell(need('project.create'))),
  route(
    '/projects/[id]',
    (c, f) => {
      const o = shell(need('project.read'))(c);
      return c.client ? o : { ...o, at: `/projects/${f.projectId}/overview` };
    },
    inProject('/projects/[id]'),
  ),
  route(
    '/projects/[id]/overview',
    shell(need('project.read')),
    inProject('/projects/[id]/overview'),
  ),
  route('/projects/[id]/list', shell(need('task.read')), inProject('/projects/[id]/list')),
  route('/projects/[id]/board', shell(need('task.read')), inProject('/projects/[id]/board')),
  route('/projects/[id]/calendar', shell(need('task.read')), inProject('/projects/[id]/calendar')),
  route('/projects/[id]/timeline', shell(need('task.read')), inProject('/projects/[id]/timeline')),
  route('/projects/[id]/backlog', shell(need('task.read')), inProject('/projects/[id]/backlog')),
  route('/projects/[id]/sprints', shell(need('task.read')), inProject('/projects/[id]/sprints')),
  route('/projects/[id]/risks', shell(need('project.read')), inProject('/projects/[id]/risks')),
  route(
    '/projects/[id]/settings',
    shell(need('project.read')),
    inProject('/projects/[id]/settings'),
  ),
  route(
    '/projects/[id]/budget',
    shell(need(['project.manage_budget', 'report.read'])),
    inProject('/projects/[id]/budget'),
  ),
  route('/projects/[id]/files', shell(need('file.read')), inProject('/projects/[id]/files')),
  route('/projects/[id]/report', shell(need('project.read')), inProject('/projects/[id]/report')),
  // The procedure lives on the Work page: the old address redirects there, whatever the project follows.
  route(
    '/projects/[id]/procedure',
    (c, f) => {
      const o = shell(need('task.read'))(c);
      return c.client ? o : { ...o, at: `/projects/${f.projectId}/board` };
    },
    inProject('/projects/[id]/procedure'),
  ),
  route(
    '/projects/[id]/profile',
    shell(need('procedure.read')),
    inProject('/projects/[id]/profile'),
  ),
  route(
    '/projects/[id]/client-access',
    shell(need('client.manage_access')),
    inProject('/projects/[id]/client-access'),
  ),
  route('/tasks/[id]', shell(need('task.read'), 'not-found'), missing('/tasks/[id]')),

  // ---- approvals ----
  // The approvals area answers from the API: a member who can neither request, decide, delegate nor manage templates
  // gets the no-access state on every page of it (after the redirect of /approvals and /approvals/inbox).
  route('/approvals', (c) =>
    c.client
      ? R('renders', '/portal')
      : c.can('approval.decide')
        ? R('renders', '/approvals/inbox')
        : R(c.can(APPROVALS) ? 'renders' : 'no-access', '/approvals/mine'),
  ),
  route('/approvals/inbox', (c) =>
    c.client
      ? R('renders', '/portal')
      : c.can('approval.decide')
        ? RENDERS
        : R(c.can(APPROVALS) ? 'renders' : 'no-access', '/approvals/mine'),
  ),
  route('/approvals/mine', shell(need(APPROVALS))),
  route('/approvals/delegations', shell(need(APPROVALS))),
  route('/approvals/templates', shell(need(APPROVALS))),
  route(
    '/approvals/templates/[id]',
    shell(need('approval.manage_templates')),
    (f) => `/approvals/templates/${f.templateId}`,
  ),
  route(
    '/approvals/requests/[id]',
    shell(need(APPROVALS), 'not-found'),
    missing('/approvals/requests/[id]'),
  ),
  route(
    '/approvals/content/[id]',
    // The preview answers to approval.read, approval.decide or social.read (content-approvals.controller.ts).
    shell(need([...APPROVALS, 'social.read']), 'not-found'),
    missing('/approvals/content/[id]'),
  ),

  // ---- insight ----
  route('/executive', shell(need('report.read'))),
  route('/executive/[metric]', shell(need('report.read')), () => '/executive/active-projects'),
  route('/reports', shell(need('report.read'))),
  route('/workload', shell(need(['workload.read', 'timesheet.log']))),
  route('/goals', shell(need('goal.read'))),
  route('/goals/[id]', shell(need('goal.read'), 'not-found'), missing('/goals/[id]')),
  route('/knowledge', shell(need('knowledge.read'))),
  route('/knowledge/[id]', shell(need('knowledge.read'), 'not-found'), missing('/knowledge/[id]')),
  route(
    '/files',
    shell((can) => can('knowledge.read') && can('file.read')),
  ),

  // ---- studio ----
  // The Studio opens on the content plan; without its permission it is the project media library.
  route('/studio', (c) =>
    !c.client && c.can('social.read') ? R('renders', '/studio/plan') : shell(need('file.read'))(c),
  ),
  route('/studio/plan', shell(need('social.read'))),
  route('/studio/plan/ideas', shell(need('social.read'))),
  route('/studio/plan/import', shell(need('social.create_content'))),
  route('/studio/dashboard', shell(need('studio.read'))),
  route('/studio/accounts', shell(need('studio.read'))),
  route('/studio/accounts/callback', shell()),
  route('/studio/brands', shell(need('studio.read'))),
  route(
    '/studio/brands/[id]',
    shell(need('studio.read'), 'not-found'),
    missing('/studio/brands/[id]'),
  ),
  route('/studio/campaigns', shell(need('studio.read'))),
  route(
    '/studio/campaigns/[id]',
    shell(need('studio.read'), 'not-found'),
    missing('/studio/campaigns/[id]'),
  ),
  route('/studio/content', shell(need('studio.read'))),
  route(
    '/studio/content/[id]',
    shell(need('studio.read'), 'not-found'),
    missing('/studio/content/[id]'),
  ),
  route('/studio/ideas', shell(need('studio.read'))),
  route('/studio/media', shell(need('studio.read'))),
  route('/studio/calendar', shell(need('social.read'))),
  route('/studio/queue', shell(need('social.read'))),
  route('/studio/analytics', shell(need('social.read'))),
  route('/studio/inbox', shell(need('social.read'))),
  route('/studio/competitors', shell(need('social.read'))),

  // ---- admin ----
  route('/admin/settings', shell(need(['settings.manage', 'ai.manage_policy']))),
  route('/admin/integrations', shell(need('integration.manage'))),
  route('/admin/audit', shell(need('audit.read'))),
  route('/admin/legal-holds', shell(need('legal_hold.manage'))),
  route('/admin/support-access', shell(need('support_access.manage'))),
  route('/admin/procedures', shell(need('procedure.read'))),
  route('/admin/procedures/roles', shell(need('procedure.read'))),
  route(
    '/admin/procedures/[templateId]',
    shell(need('procedure.read'), 'not-found'),
    missing('/admin/procedures/[templateId]'),
  ),

  // ---- automation and AI (flags on by default) ----
  route('/automation', shell(need(['automation.read', 'automation.manage']))),
  route('/automation/new', shell(need('automation.manage'))),
  route('/automation/failed', shell(need(['automation.read', 'automation.manage']))),
  route(
    '/automation/[id]',
    shell(need(['automation.read', 'automation.manage']), 'not-found'),
    missing('/automation/[id]'),
  ),
  route(
    '/automation/[id]/runs',
    shell(need(['automation.read', 'automation.manage']), 'not-found'),
    missing('/automation/[id]/runs'),
  ),
  route(
    '/automation/[id]/runs/[runId]',
    shell(need(['automation.read', 'automation.manage']), 'not-found'),
    missing('/automation/[id]/runs/[runId]'),
  ),
  route('/ai', shell(need('ai.use'))),

  // Every former placeholder section is a real page now. /forgot-password and /signup are route handlers that hand
  // over to the identity provider (no page of the app), so they are not part of the route x role matrix.
];

/** Pathname a route ends on for a role. */
export const landing = (r: RouteSpec, o: Outcome, f: Fixtures): string =>
  o.at ?? new URL(r.url(f), 'http://x').pathname;
