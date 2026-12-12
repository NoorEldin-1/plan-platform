import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { createHttpMyWorkApi, type MyWorkApi } from './my-work';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';

/** The my-work / audit API bound to the signed-in user and organization (no dev-tools mock: needs the real API). */
export async function getMyWorkApi(): Promise<MyWorkApi> {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpMyWorkApi(
    httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward),
  );
}
