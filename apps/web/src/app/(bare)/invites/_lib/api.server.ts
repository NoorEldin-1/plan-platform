import 'server-only';
import { cookies } from 'next/headers';
import { fetchMe } from '../../../../lib/auth/api';
import { tryReadAuthEnv } from '../../../../lib/auth/env';
import { internalForwardHeaders } from '../../../../lib/auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../../../../lib/auth/server';
import { createInviteApi, type InviteApi } from './api';

export interface Viewer {
  email: string;
  name: string;
  /** For the sign-out form (CSRF-protected POST). */
  csrfToken: string;
}

interface Signed {
  api: InviteApi;
  accessToken: string | null;
  viewer: Viewer | null;
}

/**
 * The invitation API bound to the current web session. Anonymous visitors get the public endpoints only
 * (`accessToken: null`). Returns `null` when the web app has no auth configuration at all.
 */
export async function getInviteContext(): Promise<Signed | null> {
  if (!tryReadAuthEnv()) return null;
  const { env, store } = getAuthRuntime();
  const forward = await internalForwardHeaders(env);
  const api = createInviteApi(env.apiBaseUrl, undefined, forward);
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data || data.atExp <= Math.floor(Date.now() / 1000))
    return { api, accessToken: null, viewer: null };

  let me;
  try {
    me = await fetchMe(env.apiBaseUrl, data.at, undefined, undefined, forward);
  } catch {
    // The preview must still render when only /me is down; accepting will re-check on the API.
    return { api, accessToken: data.at, viewer: null };
  }
  if (!me) return { api, accessToken: null, viewer: null }; // token no longer accepted: treat as signed out
  return {
    api,
    accessToken: data.at,
    viewer: { email: me.user.email, name: me.user.displayName, csrfToken: store.csrfToken(data) },
  };
}
