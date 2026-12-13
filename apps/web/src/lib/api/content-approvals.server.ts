import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { createHttpContentApprovalsApi, type ContentApprovalsApi } from './content-approvals';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';

/** The content approvals API bound to the signed-in user and organization (a mock session has none). */
export async function getContentApprovalsApi(): Promise<ContentApprovalsApi> {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpContentApprovalsApi(
    httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward),
  );
}
