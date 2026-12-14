import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { createHttpAiApi, type AiApi } from './ai';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';

/** The AI assistant API bound to the signed-in user and organization (no dev-tools mock: AI needs the real API). */
export async function getAiApi(): Promise<AiApi> {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpAiApi(httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward));
}
