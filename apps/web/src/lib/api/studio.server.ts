import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';
import { createHttpStudioApi, type StudioApi } from './studio';
import { createHttpStudioSocialApi, type StudioSocialApi } from './studio-social';
import { listAllMembers } from './studio-members';

async function transportFor() {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward);
}

/** The social accounts API bound to the signed-in user and organization. */
export async function getStudioSocialApi(): Promise<StudioSocialApi> {
  return createHttpStudioSocialApi(await transportFor());
}

/** Active organization members, for the brand member picker (needs `member.read`; empty otherwise). */
export async function getAssignableMembers() {
  return listAllMembers(await transportFor());
}

/** The Studio API bound to the signed-in user and organization (a mock session has no API behind it). */
export async function getStudioApi(): Promise<StudioApi> {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpStudioApi(
    httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward),
  );
}
