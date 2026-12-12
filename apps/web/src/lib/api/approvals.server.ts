import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { isDevToolsEnabled } from '../dev-tools';
import { getSession } from '../session';
import { createHttpApprovalsApi, type ApprovalsApi } from './approvals';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';

/** The approvals API bound to the signed-in user and organization. Mock (dev-tools) sessions have no approvals. */
export async function getApprovalsApi(): Promise<ApprovalsApi> {
  const session = await getSession();
  if (session.mock) {
    if (!isDevToolsEnabled())
      throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    const { createEmptyApprovalsApi } = await import('./approvals-mock');
    return createEmptyApprovalsApi();
  }
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpApprovalsApi(
    httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward),
  );
}
