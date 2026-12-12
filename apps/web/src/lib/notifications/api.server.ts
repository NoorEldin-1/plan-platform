import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { OrgApiError, type OrgTransport } from '../api/org';
import { isDevToolsEnabled } from '../dev-tools';
import { getSession } from '../session';
import { createHttpNotificationsApi, type NotificationsApi } from './api';

const TIMEOUT_MS = 10_000;

function transport(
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
 * The notifications API bound to the signed-in user and their selected organization (session access token on
 * the server; the browser never sees it). The mock session (dev tools only) gets an in-memory copy.
 */
export async function getNotificationsApi(): Promise<NotificationsApi> {
  const session = await getSession();
  if (session.mock) {
    if (!isDevToolsEnabled())
      throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    const { createMockNotificationsApi } = await import('./mock');
    const { MOCK_NAMESPACE_COOKIE, sanitizeNamespace } = await import('../api/org-mock');
    // Dev tools only: a cookie selects an isolated copy of the mock data (E2E gives every test its own).
    const ns = sanitizeNamespace((await cookies()).get(MOCK_NAMESPACE_COOKIE)?.value);
    return createMockNotificationsApi(
      ns ? `${session.organization.id}:${ns}` : session.organization.id,
      session.permissions,
    );
  }
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpNotificationsApi(
    transport(env.apiBaseUrl, data.at, session.organization.id, forward),
  );
}
