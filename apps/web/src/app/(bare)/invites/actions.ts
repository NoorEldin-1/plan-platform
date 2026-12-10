'use server';

import { cookies } from 'next/headers';
import { tryReadAuthEnv } from '../../../lib/auth/env';
import { internalForwardHeaders } from '../../../lib/auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../../../lib/auth/server';
import { isDevToolsEnabled } from '../../../lib/dev-tools';
import { getOptionalSession } from '../../../lib/session';
import {
  createInviteApi,
  type AcceptedInvite,
  type CreateInviteInput,
  type InviteActionResult,
  type IssuedInvite,
} from './_lib/api';

/**
 * Server actions behind the invitation screens. They run on the server with the session's access token (the
 * browser never sees it) and Next verifies the request origin; the API re-checks every permission.
 */
const unauthenticated = {
  ok: false,
  error: { status: 401, code: 'UNAUTHENTICATED', message: 'Authentication required' },
} as const;
const unavailable = {
  ok: false,
  error: { status: 503, code: 'UNAVAILABLE', message: 'The service is unavailable' },
} as const;

async function sessionToken() {
  if (!tryReadAuthEnv()) return null;
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data || data.atExp <= Math.floor(Date.now() / 1000)) return null;
  return {
    apiBaseUrl: env.apiBaseUrl,
    accessToken: data.at,
    forward: await internalForwardHeaders(env),
  };
}

export async function acceptInviteAction(
  token: string,
): Promise<InviteActionResult<AcceptedInvite>> {
  if (typeof token !== 'string') return unavailable;
  const s = await sessionToken();
  if (!s) return unauthenticated;
  return createInviteApi(s.apiBaseUrl, undefined, s.forward).accept(s.accessToken, token);
}

export async function createInvitationAction(
  input: CreateInviteInput,
): Promise<InviteActionResult<IssuedInvite>> {
  const session = await getOptionalSession();
  if (!session) return unauthenticated;
  if (session.mock) {
    // Dev tools only: the mock session has no API behind it, so there is nothing real to create.
    if (!isDevToolsEnabled()) return unauthenticated;
    return {
      ok: true,
      data: {
        id: 'mock-invite',
        email: input.email,
        inviteLink: `http://localhost:3000/invites/mock-token-for-the-dev-preview-only`,
        expiresAt: new Date(Date.now() + 7 * 86400_000).toISOString(),
      },
    };
  }
  const s = await sessionToken();
  if (!s) return unauthenticated;
  return createInviteApi(s.apiBaseUrl, undefined, s.forward).create(
    s.accessToken,
    session.organization.id,
    input,
  );
}
