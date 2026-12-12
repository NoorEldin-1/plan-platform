import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { isDevToolsEnabled } from '../dev-tools';
import { getSession } from '../session';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';
import { createHttpProjectsApi, type ProjectsApi } from './projects';

/** The projects API bound to the signed-in user and organization (mock store under dev tools only). */
export async function getProjectsApi(): Promise<ProjectsApi> {
  const session = await getSession();
  if (session.mock) {
    if (!isDevToolsEnabled())
      throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    const { MOCK_NAMESPACE_COOKIE, sanitizeNamespace } = await import('./org-mock');
    const { createMockProjectsApi } = await import('./projects-mock');
    const ns = sanitizeNamespace((await cookies()).get(MOCK_NAMESPACE_COOKIE)?.value);
    return createMockProjectsApi(
      ns ? `${session.organization.id}:${ns}` : session.organization.id,
      session.permissions,
    );
  }
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpProjectsApi(
    httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward),
  );
}
