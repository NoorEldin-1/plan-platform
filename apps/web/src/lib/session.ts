import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getLocale } from 'next-intl/server';
import type { Locale } from '../i18n/config';
import { isDevToolsEnabled } from './dev-tools';
import { COOKIES } from './prefs';
import { MOCK_ORGS, MOCK_ROLES, MOCK_USERS, type RoleId, type Session } from './session-model';

/**
 * THE single source of identity for the web app.
 *
 * Task 1.11 ships a mock backed by cookies (`plan-role`, `plan-org`) so the shell, permission-aware
 * navigation and route guards can be built and tested. The mock only exists when dev tools are enabled
 * (see dev-tools.ts); otherwise there is no session until 1.7 lands. Task 1.7 (Keycloak OIDC) replaces the body of
 * `getSession()` with the real session lookup; the `Session` shape (session-model.ts) is the contract and
 * nothing else in the app reads cookies or mock data for identity.
 */
export async function getOptionalSession(): Promise<Session | null> {
  // The mock is a dev/demo tool: it must never stand in for a real user in production.
  if (!isDevToolsEnabled()) return null;
  const store = await cookies();
  const locale = (await getLocale()) as Locale;
  const roleCookie = store.get(COOKIES.role)?.value;
  const role: RoleId = MOCK_ROLES.some((r) => r.id === roleCookie)
    ? (roleCookie as RoleId)
    : 'manager';
  const orgCookie = store.get(COOKIES.org)?.value;
  const active = MOCK_ORGS.filter((o) => o.status === 'active');
  const current = active.find((o) => o.id === orgCookie) ?? active[0]!;
  const roleDef = MOCK_ROLES.find((r) => r.id === role)!;
  const user = MOCK_USERS[role];
  const l = locale === 'ar' ? 'ar' : 'en';

  return {
    mock: true,
    user: {
      id: user.id,
      name: user.name[l],
      email: user.email,
      title: user.title[l],
      initials: user.initials,
      color: user.color,
    },
    organization: toSessionOrg(current, l),
    organizations: MOCK_ORGS.map((o) => toSessionOrg(o, l)),
    role,
    roleLabel: roleDef.label[l],
    roles: MOCK_ROLES.map((r) => ({ id: r.id, label: r.label[l] })),
    permissions: roleDef.permissions,
  };
}

/** For routes that need a signed-in user: no session means /login (never a fake user). */
export async function getSession(): Promise<Session> {
  const session = await getOptionalSession();
  if (!session) redirect('/login');
  return session;
}

function toSessionOrg(o: (typeof MOCK_ORGS)[number], l: 'en' | 'ar') {
  return {
    id: o.id,
    name: o.name[l],
    initials: o.initials,
    color: o.color,
    members: o.members,
    status: o.status,
    roleLabel: o.roleLabel[l],
    lastUsed: o.lastUsed,
    suspendedReason: o.suspendedReason?.[l],
  };
}
