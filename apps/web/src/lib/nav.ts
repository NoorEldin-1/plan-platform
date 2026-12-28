import type { FeatureFlagKey } from '@plan/types';
import type { IconName } from '@plan/ui';
import { isDevToolsEnabled } from './dev-tools';
import { DEFAULT_ENABLED_FEATURE_FLAGS, isFeatureOn } from './feature-flags';
import { hasPermission, type PermissionRequirement } from './permissions';

export type NavGroup = 'main' | 'work' | 'studio' | 'insight' | 'admin' | 'system';

export interface NavItem {
  id: string;
  icon: IconName;
  /** Key under `nav.items` in the message files. */
  labelKey: string;
  href: string;
  group: NavGroup;
  order: number;
  /** Any-of permission(s) required to see the item and open its route. Omit = everyone. */
  permission?: PermissionRequirement;
  /** Dev/demo-only item: hidden unless dev tools are enabled (see dev-tools.ts). */
  devOnly?: boolean;
  /** Hidden unless the tenant has this feature flag on (see feature-flags.ts). */
  feature?: FeatureFlagKey;
  /** The screen is not built yet: the item stays out of the sidebar until it is (its route still shows "coming soon"). */
  comingSoon?: boolean;
}

/** Sidebar model (reference `Plane.navItem`), with `roles` replaced by required permissions. */
export const NAV_ITEMS: readonly NavItem[] = [
  { id: 'home', icon: 'home', labelKey: 'home', href: '/dashboard', group: 'main', order: 10 },
  {
    id: 'mywork',
    icon: 'checkSquare',
    labelKey: 'mywork',
    href: '/me/tasks',
    group: 'main',
    order: 12,
    permission: ['task.update', 'task.read', 'task.review'],
  },
  {
    id: 'chat',
    icon: 'message',
    labelKey: 'chat',
    href: '/chat',
    group: 'main',
    order: 14,
    feature: 'chat',
  },
  {
    id: 'projects',
    icon: 'folder',
    labelKey: 'projects',
    href: '/projects',
    group: 'work',
    order: 20,
    permission: 'project.read',
  },
  {
    id: 'approvals',
    icon: 'approve',
    labelKey: 'approvals',
    href: '/approvals/inbox',
    group: 'work',
    order: 30,
    permission: 'approval.read',
  },
  {
    id: 'time',
    icon: 'timer',
    labelKey: 'time',
    href: '/me/timesheets',
    group: 'work',
    order: 40,
    permission: 'timesheet.submit',
  },
  {
    id: 'studio',
    icon: 'megaphone',
    labelKey: 'studio',
    href: '/studio',
    group: 'studio',
    order: 50,
    permission: ['file.read', 'social.read'],
  },
  {
    id: 'executive',
    icon: 'target',
    labelKey: 'executive',
    href: '/executive',
    group: 'insight',
    order: 59,
    permission: 'report.read',
  },
  {
    id: 'workload',
    icon: 'users',
    labelKey: 'workload',
    href: '/workload',
    group: 'work',
    order: 45,
    permission: ['workload.read', 'timesheet.log'],
  },
  {
    id: 'reports',
    icon: 'chart',
    labelKey: 'reports',
    href: '/reports',
    group: 'insight',
    order: 60,
    permission: 'report.read',
  },
  {
    id: 'goals',
    icon: 'target',
    labelKey: 'goals',
    href: '/goals',
    group: 'insight',
    order: 62,
    permission: 'goal.read',
  },
  {
    id: 'knowledge',
    icon: 'book',
    labelKey: 'knowledge',
    href: '/knowledge',
    group: 'insight',
    order: 70,
    permission: 'knowledge.read',
  },
  {
    id: 'files',
    icon: 'file',
    labelKey: 'files',
    href: '/files',
    group: 'insight',
    order: 71,
    permission: 'knowledge.read',
  },
  {
    id: 'automation',
    icon: 'bolt',
    labelKey: 'automation',
    href: '/automation',
    group: 'insight',
    order: 72,
    permission: ['automation.read', 'automation.manage'],
    feature: 'automation',
  },
  {
    id: 'ai',
    icon: 'sparkles',
    labelKey: 'ai',
    href: '/ai',
    group: 'insight',
    order: 74,
    permission: 'ai.use',
    feature: 'ai',
  },
  {
    id: 'organization',
    icon: 'users',
    labelKey: 'organization',
    href: '/organization/members',
    group: 'admin',
    order: 80,
    permission: 'org.read',
  },
  {
    id: 'admin',
    icon: 'settings',
    labelKey: 'admin',
    href: '/admin/settings',
    group: 'admin',
    order: 85,
    permission: ['settings.manage', 'ai.manage_policy', 'integration.manage'],
  },
  {
    id: 'audit',
    icon: 'shield',
    labelKey: 'audit',
    href: '/admin/audit',
    group: 'admin',
    order: 86,
    permission: 'audit.read',
  },
  {
    id: 'legal-holds',
    icon: 'lock',
    labelKey: 'legalHolds',
    href: '/admin/legal-holds',
    group: 'admin',
    order: 87,
    permission: 'legal_hold.manage',
  },
  {
    id: 'procedures',
    icon: 'layers',
    labelKey: 'procedures',
    href: '/admin/procedures',
    group: 'admin',
    order: 88,
    permission: 'procedure.read',
    feature: 'procedures',
  },
  {
    id: 'components',
    icon: 'grid',
    labelKey: 'components',
    href: '/components',
    group: 'system',
    order: 95,
    devOnly: true,
  },
];

/** Routes that exist in the app map but are built by later tasks; they render a "coming soon" state for now. */
export const PLACEHOLDER_ROUTE_PREFIXES: readonly string[] = [
  ...NAV_ITEMS.filter((n) => n.id !== 'home' && n.id !== 'components').map((n) =>
    n.href.split('/').slice(0, 2).join('/'),
  ),
  '/notifications',
  '/search',
  '/account',
  '/approvals',
  '/tasks',
];

export function visibleNav(
  items: readonly NavItem[],
  granted: readonly string[],
  devTools: boolean = isDevToolsEnabled(),
  /** Feature flags that are on for the organization. Defaults to the platform defaults: never fail-open. */
  enabledFeatures: readonly string[] = DEFAULT_ENABLED_FEATURE_FLAGS,
): NavItem[] {
  return items
    .filter(
      (i) =>
        (devTools || !i.devOnly) &&
        !i.comingSoon &&
        hasPermission(granted, i.permission) &&
        (!i.feature || isFeatureOn(enabledFeatures, i.feature)),
    )
    .map((i) => (i.id === 'admin' ? { ...i, href: adminHomeHref(granted) } : i))
    .sort((a, b) => a.order - b.order);
}

/** The first admin page the user may open: settings, then integrations (a role may hold only one of them). */
export function adminHomeHref(granted: readonly string[]): string {
  return hasPermission(granted, ['settings.manage', 'ai.manage_policy']) ||
    !hasPermission(granted, 'integration.manage')
    ? '/admin/settings'
    : '/admin/integrations';
}

/** Active item = the one whose href section best matches the pathname (longest shared prefix). */
export function activeNavId(items: readonly NavItem[], pathname: string): string | undefined {
  let best: { id: string; len: number } | undefined;
  for (const it of items) {
    const base = it.href.split('/').slice(0, 2).join('/') || '/';
    const exact = pathname === it.href || pathname.startsWith(it.href + '/');
    const section = base !== '/' && (pathname === base || pathname.startsWith(base + '/'));
    if (exact || section) {
      const len = exact ? it.href.length : base.length;
      if (!best || len > best.len) best = { id: it.id, len };
    }
  }
  return best?.id;
}

/** Permission required for a placeholder pathname (from its nav item), or undefined when open to all. */
export function permissionForPath(pathname: string): PermissionRequirement {
  const id = activeNavId(NAV_ITEMS, pathname);
  return NAV_ITEMS.find((n) => n.id === id)?.permission;
}

/** The feature flag a (placeholder) pathname belongs to, from its nav item; undefined when it is not flagged. */
export function featureForPath(pathname: string): FeatureFlagKey | undefined {
  const id = activeNavId(NAV_ITEMS, pathname);
  return NAV_ITEMS.find((n) => n.id === id)?.feature;
}

export function isKnownPlaceholder(pathname: string): boolean {
  return PLACEHOLDER_ROUTE_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/'));
}

export const NAV_GROUPS: readonly NavGroup[] = [
  'main',
  'work',
  'studio',
  'insight',
  'admin',
  'system',
];
