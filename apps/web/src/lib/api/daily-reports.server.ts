import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { createHttpDailyReportsApi, type DailyReportsApi } from './daily-reports';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';

/** The daily report API bound to the signed-in user and organization (needs the real API, no dev mock). */
export async function getDailyReportsApi(): Promise<DailyReportsApi> {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpDailyReportsApi(
    httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward),
  );
}
