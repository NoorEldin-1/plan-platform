import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';
import { createHttpStudioCompetitorsApi, type StudioCompetitorsApi } from './studio-competitors';

/** The competitor API bound to the signed-in user and organization (a mock session has no API behind it). */
export async function getStudioCompetitorsApi(): Promise<StudioCompetitorsApi> {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpStudioCompetitorsApi(
    httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward),
  );
}
