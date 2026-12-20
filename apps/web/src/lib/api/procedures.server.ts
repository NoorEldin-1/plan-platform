import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { createHttpProceduresApi, type ProceduresApi } from './procedures';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';

/** The delivery procedure API bound to the signed-in user and organization (a mock session has no API behind it). */
export async function getProceduresApi(): Promise<ProceduresApi> {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpProceduresApi(
    httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward),
  );
}
