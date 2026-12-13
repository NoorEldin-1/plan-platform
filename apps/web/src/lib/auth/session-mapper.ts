import type { FeatureFlagKey } from '@plan/types';
import { DEFAULT_ENABLED_FEATURE_FLAGS } from '../feature-flags';
import { toUiPermissions } from '../permission-keys';
import type {
  IdentityContext,
  RoleId,
  Session,
  SessionOrganization,
  SessionUser,
} from '../session-model';
import type { ApiMe, ApiMembership } from './api';

export interface MapOptions {
  locale: 'en' | 'ar';
  csrfToken: string;
  /** Localized, generic reasons shown for organizations the user cannot enter. */
  labels: { membershipSuspended: string; organizationUnavailable: string };
  /** Feature flags that are on for the organization; the platform defaults when omitted. */
  featureFlags?: FeatureFlagKey[];
}

const COLORS = [
  '#111111',
  '#2563EB',
  '#7C3AED',
  '#0F766E',
  '#B45309',
  '#DB2777',
  '#4B5563',
  '#15803D',
] as const;

/** Stable palette pick so an organization/user keeps its colour. */
export function colorFor(seed: string): string {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return COLORS[h % COLORS.length]!;
}

export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  const letters = words.length >= 2 ? [words[0]!, words[1]!] : [words[0] ?? '?'];
  return letters.map((w) => [...w][0]!.toUpperCase()).join('');
}

/** Highest-authority role first. Unknown (custom) roles fall back to a plain employee view. */
const ROLE_PRIORITY: readonly [string, RoleId][] = [
  ['owner', 'owner'],
  ['executive', 'executive'],
  ['department_manager', 'manager'],
  ['project_manager', 'manager'],
  ['marketing_manager', 'marketing'],
  ['team_lead', 'lead'],
  ['publisher', 'publisher'],
  ['creator_designer', 'publisher'],
  ['creator', 'publisher'],
  ['employee', 'employee'],
  ['client', 'client'],
];

export function roleIdOf(keys: readonly string[]): RoleId {
  for (const [key, id] of ROLE_PRIORITY) if (keys.includes(key)) return id;
  return 'employee';
}

const roleLabel = (roles: { name: string }[]): string => roles.map((r) => r.name).join(', ');

export function toSessionOrganization(
  m: ApiMembership,
  labels: MapOptions['labels'],
): SessionOrganization {
  const orgOk = m.organizationStatus === 'active';
  const membershipOk = m.status === 'active';
  const usable = orgOk && membershipOk;
  return {
    id: m.organizationId,
    name: m.organizationName,
    initials: initialsOf(m.organizationName),
    color: colorFor(m.organizationId),
    members: m.memberCount,
    status: usable ? 'active' : 'suspended',
    roleLabel: roleLabel(m.roles),
    ...(usable
      ? {}
      : {
          suspendedReason: membershipOk
            ? labels.organizationUnavailable
            : labels.membershipSuspended,
        }),
  };
}

function toSessionUser(me: ApiMe, roles: { name: string }[]): SessionUser {
  return {
    id: me.user.id,
    name: me.user.displayName,
    email: me.user.email,
    title: roleLabel(roles.slice(0, 1)),
    initials: initialsOf(me.user.displayName),
    color: colorFor(me.user.id),
  };
}

/**
 * The organization to act in: the user's stored choice when it is still usable, otherwise the only
 * usable one. With several usable organizations and no valid choice the user must pick (null).
 */
export function chooseOrganizationId(
  memberships: readonly ApiMembership[],
  preferredId: string | undefined,
): string | null {
  const usable = memberships.filter(
    (m) => m.status === 'active' && m.organizationStatus === 'active',
  );
  if (preferredId && usable.some((m) => m.organizationId === preferredId)) return preferredId;
  return usable.length === 1 ? usable[0]!.organizationId : null;
}

export function toIdentityContext(
  me: ApiMe,
  preferredId: string | undefined,
  opts: MapOptions,
): IdentityContext {
  const organizations = me.memberships.map((m) => toSessionOrganization(m, opts.labels));
  const chosen = chooseOrganizationId(me.memberships, preferredId);
  const primaryRoles =
    me.memberships.find((m) => m.organizationId === chosen)?.roles ??
    me.memberships[0]?.roles ??
    [];
  return {
    mock: false,
    user: toSessionUser(me, primaryRoles),
    organizations,
    currentId: chosen,
    isOwner: me.memberships.some(
      (m) => m.status === 'active' && m.roles.some((r) => r.key === 'owner'),
    ),
    csrfToken: opts.csrfToken,
  };
}

/**
 * Full session for the shell: requires that `me` was fetched for the chosen organization and the API
 * confirmed an active membership there (`activeOrganization`). Anything else is "no session yet".
 */
export function toSession(
  me: ApiMe,
  preferredId: string | undefined,
  opts: MapOptions,
): Session | null {
  const active = me.activeOrganization;
  if (!active) return null;
  const membership = me.memberships.find((m) => m.organizationId === active.organizationId);
  if (!membership) return null;
  const ctx = toIdentityContext(me, active.organizationId, opts);
  const organization = ctx.organizations.find((o) => o.id === active.organizationId);
  if (!organization) return null;
  void preferredId;
  return {
    mock: false,
    user: toSessionUser(me, active.roles),
    organization,
    organizations: ctx.organizations,
    role: roleIdOf(active.roles.map((r) => r.key)),
    roleLabel: roleLabel(active.roles),
    roles: [],
    // Organization-wide permissions plus those held only at a narrower scope: a department's Employee must still be
    // offered the pages of their work. The API authorizes every request at the exact scope, so this only decides what to show.
    permissions: toUiPermissions([...active.permissions, ...(active.scopedPermissions ?? [])], {
      membershipType: active.membershipType,
    }),
    featureFlags: opts.featureFlags ?? [...DEFAULT_ENABLED_FEATURE_FLAGS],
    csrfToken: opts.csrfToken,
  };
}
