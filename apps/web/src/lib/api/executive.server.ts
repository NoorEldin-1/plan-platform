import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { createHttpExecutiveApi, type ExecutiveApi } from './executive';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';

/**
 * The executive dashboard API bound to the signed-in user and organization. Like tasks it has no dev-tools mock: a
 * mock session has no API behind it, so it is refused like any unauthenticated call.
 */
export async function getExecutiveApi(): Promise<ExecutiveApi> {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpExecutiveApi(
    httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward),
  );
}
