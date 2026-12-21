import 'server-only';
import { cookies } from 'next/headers';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { createHttpMcpTokensApi, type McpTokensApi } from './mcp-tokens';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';

/** The MCP token API bound to the signed-in user and organization (a mock session has no API behind it). */
export async function getMcpTokensApi(): Promise<McpTokensApi> {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  return createHttpMcpTokensApi(
    httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward),
  );
}

/** What a user pastes into an MCP client: the web origin serves the API under `/api/`. */
export async function mcpServerUrl(): Promise<string> {
  const session = await getSession();
  return `${getAuthRuntime().env.appOrigin}/api/v1/mcp/${session.organization.id}`;
}
