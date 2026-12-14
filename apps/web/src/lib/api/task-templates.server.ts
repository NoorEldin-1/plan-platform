import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';
import { createHttpTaskTemplatesApi, type TaskTemplatesApi } from './task-templates';

/** The task templates API bound to the signed-in user and organization (no dev-tools mock: tested against the API). */
export async function getTaskTemplatesApi(): Promise<TaskTemplatesApi> {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpTaskTemplatesApi(
    httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward),
  );
}
