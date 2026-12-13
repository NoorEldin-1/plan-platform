import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { createHttpAdminApi, type AdminApi } from './admin';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';

/** The admin API bound to the signed-in user and organization (a mock session has no API behind it). */
export async function getAdminApi(): Promise<AdminApi> {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpAdminApi(
    httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward),
  );
}
