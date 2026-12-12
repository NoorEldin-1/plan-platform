import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { createHttpFilesApi, type FilesApi } from './files';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';

/** The files API bound to the signed-in user and organization. Dev-tools mock sessions have no file storage. */
export async function getFilesApi(): Promise<FilesApi> {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(503, 'UNAVAILABLE', 'Files need a real session');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpFilesApi(
    httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward),
  );
}
