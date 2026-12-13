import 'server-only';
import { cache } from 'react';
import type { FeatureFlagKey } from '@plan/types';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import type { Locale } from '../i18n/config';
import { fetchMe, isUuid, type ApiMe } from './auth/api';
import { internalForwardHeaders } from './auth/forward.server';
import { tryReadAuthEnv } from './auth/env';
import { getAuthRuntime, readOnlyJar } from './auth/server';
import {
  chooseOrganizationId,
  toIdentityContext,
  toSession,
  type MapOptions,
} from './auth/session-mapper';
import { isDevToolsEnabled } from './dev-tools';
import { DEFAULT_ENABLED_FEATURE_FLAGS, fetchEnabledFeatureFlags } from './feature-flags';
import { COOKIES } from './prefs';
import {
  MOCK_ORGS,
  MOCK_ROLES,
  MOCK_USERS,
  type IdentityContext,
  type RoleId,
  type Session,
} from './session-model';

/**
 * THE single source of identity for the web app.
 *
 * Real identity (Keycloak OIDC): the encrypted session cookie holds the tokens; every request asks the API
 * (`GET /me`) who the user is and what the selected organization (`plan-org` cookie, advisory only) allows, so a
 * suspension or removal takes effect on the next request. Nothing else in the app reads identity cookies.
 *
 * Mock identity (task 1.11): only when dev tools are enabled (see dev-tools.ts) AND there is no real session.
 * Production never has it: no real session means signed out.
 */
interface RealState {
  me: ApiMe;
  /** `me` fetched for the chosen organization (permissions included), when one could be chosen. */
  meForOrg: ApiMe | null;
  opts: MapOptions;
  /** Feature flags of the active organization (fetched once per request). */
  featureFlags: FeatureFlagKey[];
  preferredOrgId: string | undefined;
}

const loadRealState = cache(async (): Promise<RealState | null> => {
  if (!tryReadAuthEnv()) return null;
  const { env, store } = getAuthRuntime();
  const cookieStore = await cookies();
  const data = await store.readSession(readOnlyJar(cookieStore));
  if (!data) return null;
  const forward = await internalForwardHeaders(env);
  // The proxy renews tokens before rendering; an expired token here means renewal failed (signed out).
  if (data.atExp <= Math.floor(Date.now() / 1000)) return null;

  const t = await getTranslations('orgs');
  const locale = (await getLocale()) as Locale;
  const opts: MapOptions = {
    locale: locale === 'ar' ? 'ar' : 'en',
    csrfToken: store.csrfToken(data),
    labels: {
      membershipSuspended: t('membershipSuspended'),
      organizationUnavailable: t('organizationUnavailable'),
    },
  };
  const cookieOrg = cookieStore.get(COOKIES.org)?.value;
  const preferredOrgId = isUuid(cookieOrg) ? cookieOrg : undefined;

  const me = await fetchMe(env.apiBaseUrl, data.at, preferredOrgId, undefined, forward);
  if (!me) return null; // the API no longer accepts the token

  // Ask again with the right organization when the first answer was for none / a stale choice.
  const chosen = chooseOrganizationId(me.memberships, preferredOrgId);
  let meForOrg: ApiMe | null = me.activeOrganization ? me : null;
  if (!meForOrg && chosen) {
    meForOrg = await fetchMe(env.apiBaseUrl, data.at, chosen, undefined, forward);
    if (!meForOrg) return null;
  }
  const activeOrgId = meForOrg?.activeOrganization?.organizationId;
  const featureFlags = activeOrgId
    ? await fetchEnabledFeatureFlags(env.apiBaseUrl, data.at, activeOrgId, undefined, forward)
    : [...DEFAULT_ENABLED_FEATURE_FLAGS];
  return { me, meForOrg, opts, featureFlags, preferredOrgId };
});

async function mockSession(): Promise<Session> {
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
    featureFlags: [...DEFAULT_ENABLED_FEATURE_FLAGS],
  };
}

/** The signed-in user with an active organization, or null. */
export const getOptionalSession = cache(async (): Promise<Session | null> => {
  const real = await loadRealState();
  if (real) {
    return real.meForOrg
      ? toSession(real.meForOrg, real.preferredOrgId, {
          ...real.opts,
          featureFlags: real.featureFlags,
        })
      : null;
  }
  // The mock is a dev/demo tool: it must never stand in for a real user in production.
  if (!isDevToolsEnabled()) return null;
  return mockSession();
});

/** For routes that need a signed-in user inside an organization: otherwise /login or the organization picker. */
export async function getSession(): Promise<Session> {
  const session = await getOptionalSession();
  if (session) return session;
  if (await loadRealState()) redirect('/select-organization'); // signed in, but no usable organization chosen
  redirect('/login');
}

/** Who is signed in and which organizations they may enter (the picker page). No organization needed. */
export async function getIdentityContext(): Promise<IdentityContext> {
  const real = await loadRealState();
  if (real) return toIdentityContext(real.me, real.preferredOrgId, real.opts);
  if (!isDevToolsEnabled()) redirect('/login');
  const mock = await mockSession();
  return {
    mock: true,
    user: mock.user,
    organizations: mock.organizations,
    currentId: mock.organization.id,
    isOwner: mock.role === 'owner',
  };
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
