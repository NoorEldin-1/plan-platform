/**
 * THE single gate for everything that exists only for development, demos and design review.
 *
 * Enabled when NODE_ENV is not "production", or when NEXT_PUBLIC_ENABLE_DEV_TOOLS is exactly "true"
 * (opt-in for staging/demo deployments). Production leaves it unset, so none of the items below ship.
 *
 * The defaults read `process.env.X` literally on purpose: Next inlines those at build time, which keeps the
 * server and client bundles in agreement (no hydration mismatch) and lets dead branches be dropped.
 */
export function isDevToolsEnabled(
  nodeEnv: string | undefined = process.env.NODE_ENV,
  flag: string | undefined = process.env.NEXT_PUBLIC_ENABLE_DEV_TOOLS,
): boolean {
  return nodeEnv !== 'production' || flag === 'true';
}

/** Every dev/demo-only item and where it is gated. Keep in sync: `dev-tools.test.tsx` asserts each one is hidden when disabled. */
export const DEV_ONLY_ITEMS = [
  {
    id: 'design-system-route',
    what: '/components design-system gallery (404 when disabled)',
    where: 'app/(dev)/components/page.tsx',
  },
  {
    id: 'design-system-nav',
    what: '"Design system" sidebar item',
    where: 'lib/nav.ts (devOnly) + shell/sidebar.tsx',
  },
  {
    id: 'design-system-menu-link',
    what: '"Design system" link in the account menu',
    where: 'shell/topbar.tsx',
  },
  { id: 'role-preview', what: 'Topbar "Preview as" role switcher', where: 'shell/topbar.tsx' },
  {
    id: 'mock-session',
    what: 'Cookie-driven mock session, users and organizations (redirects to /login when disabled)',
    where: 'lib/session.ts',
  },
  {
    id: 'login-state-preview',
    what: 'Login "Preview state" switcher (default/redirecting/invalid/suspended)',
    where: 'app/(bare)/login/login-view.tsx',
  },
  {
    id: 'org-state-preview',
    what: 'Select-organization "Preview state" switcher (loading/empty/error/no access)',
    where: 'app/(bare)/select-organization/select-organization-view.tsx',
  },
  {
    id: 'dashboard-sample-data',
    what: 'Dashboard sample projects, approvals, milestones and KPI numbers',
    where: 'app/(shell)/dashboard/page.tsx',
  },
] as const;

export type DevOnlyItemId = (typeof DEV_ONLY_ITEMS)[number]['id'];
