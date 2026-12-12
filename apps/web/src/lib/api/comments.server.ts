import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { createHttpCommentsApi, type CommentsApi } from './comments';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';

/** The comments API bound to the signed-in user and organization. Dev-tools mock sessions have no comments. */
export async function getCommentsApi(): Promise<CommentsApi> {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(503, 'UNAVAILABLE', 'Comments need a real session');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpCommentsApi(
    httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward),
  );
}
