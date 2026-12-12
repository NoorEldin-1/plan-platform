import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';
import { createHttpTasksApi, type TasksApi } from './tasks';

/**
 * The tasks API bound to the signed-in user and organization. Tasks have no dev-tools mock: a mock session has no
 * API behind it, so it is refused like any unauthenticated call (tasks are tested against the real API).
 */
export async function getTasksApi(): Promise<TasksApi> {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpTasksApi(
    httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward),
  );
}
