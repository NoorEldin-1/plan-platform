import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';
import { analyzeProject, type ProjectAnalysis } from './project-analysis';

/** The analysis as the signed-in user in their organization. */
export async function analyzeProjectOnServer(
  projectId: string,
  locale: 'en' | 'ar',
): Promise<ProjectAnalysis> {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return analyzeProject(
    httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward),
    projectId,
    locale,
  );
}
