import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { createHttpGoalsApi, type GoalsApi } from './goals';
import { createHttpKnowledgeApi, type KnowledgeApi } from './knowledge';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';

async function transport() {
  const session = await getSession();
  // Like tasks, these have no dev-tools mock: a mock session has no API behind it.
  if (session.mock) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward);
}

/** The goals API bound to the signed-in user and organization. */
export async function getGoalsApi(): Promise<GoalsApi> {
  return createHttpGoalsApi(await transport());
}

/** The knowledge API bound to the signed-in user and organization. */
export async function getKnowledgeApi(): Promise<KnowledgeApi> {
  return createHttpKnowledgeApi(await transport());
}
