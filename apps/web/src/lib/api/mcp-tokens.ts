import type { OrgTransport } from './org';
import { makeCall } from './rest';

export type McpScope = 'read' | 'write';

export interface McpToken {
  id: string;
  name: string;
  prefix: string;
  scopes: McpScope[];
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface CreateMcpTokenInput {
  name: string;
  scopes: McpScope[];
  expiresInDays: 30 | 90 | 365;
}

export interface McpTokensApi {
  list(): Promise<McpToken[]>;
  /** The raw token is in this answer only. */
  create(input: CreateMcpTokenInput): Promise<{ token: string; item: McpToken }>;
  revoke(id: string): Promise<McpToken>;
}

/** `/mcp-tokens` of the API: the caller's own MCP personal access tokens (flag `mcp.server`). */
export function createHttpMcpTokensApi(transport: OrgTransport): McpTokensApi {
  const call = makeCall(transport);
  return {
    list: async () => (await call<{ items: McpToken[] }>('GET', '/mcp-tokens')).items,
    create: (input) => call('POST', '/mcp-tokens', input),
    revoke: (id) => call('POST', `/mcp-tokens/${encodeURIComponent(id)}/revoke`),
  };
}
