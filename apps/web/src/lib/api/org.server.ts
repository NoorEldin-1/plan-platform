import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { isDevToolsEnabled } from '../dev-tools';
import { getSession } from '../session';
import { createHttpOrgApi, OrgApiError, type OrgApi, type OrgTransport } from './org';

const TIMEOUT_MS = 10_000;

export function httpTransport(
  baseUrl: string,
  accessToken: string,
  orgId: string,
  forward: Record<string, string>,
): OrgTransport {
  return {
    async request(method, path, body) {
      let res: Response;
      try {
        res = await fetch(`${baseUrl}${path}`, {
          method,
          headers: {
            ...forward,
            authorization: `Bearer ${accessToken}`,
            'x-org-id': orgId,
            accept: 'application/json',
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          cache: 'no-store',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        throw new OrgApiError(503, 'UNAVAILABLE', 'The API is unreachable');
      }
      const text = await res.text();
      let parsed: unknown;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = undefined;
        }
      }
      return { status: res.status, body: parsed };
    },
  };
}

/**
 * The organization & access API bound to the signed-in user and their selected organization.
 * Real sessions call the REST API with the session's access token; the mock session (dev tools only)
 * gets the in-memory implementation.
 */
export async function getOrgApi(): Promise<OrgApi> {
  const session = await getSession();
  if (session.mock) {
    if (!isDevToolsEnabled())
      throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    const { createMockOrgApi, MOCK_NAMESPACE_COOKIE, sanitizeNamespace } =
      await import('./org-mock');
    // Dev tools only: a cookie selects an isolated copy of the mock data (E2E gives every test its own).
    const ns = sanitizeNamespace((await cookies()).get(MOCK_NAMESPACE_COOKIE)?.value);
    return createMockOrgApi(
      ns ? `${session.organization.id}:${ns}` : session.organization.id,
      session.organization.name,
    );
  }
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpOrgApi(httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward));
}
