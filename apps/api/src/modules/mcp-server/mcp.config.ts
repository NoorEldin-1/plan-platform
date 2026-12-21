/** Public addresses the MCP server advertises (RFC 9728 protected-resource metadata). */
export interface McpConfig {
  /** Public origin of the web app, which also serves the API under `/api/` (e.g. `https://plan.example.com`). */
  publicOrigin: string;
  /** Exact OIDC issuer (the authorization server MCP clients sign in with). */
  issuer: string;
}

export const MCP_CONFIG = Symbol.for('plan:mcp-config');

export function loadMcpConfig(issuer: string, env: NodeJS.ProcessEnv = process.env): McpConfig {
  const origin = (env.APP_URL?.trim() || 'http://localhost:3000').replace(/\/+$/, '');
  return { publicOrigin: origin, issuer };
}

export const MCP_PATH = '/api/v1/mcp';

/** The MCP endpoint of one organization (what a user pastes into an MCP client). */
export function mcpUrl(config: McpConfig, organizationId: string): string {
  return `${config.publicOrigin}${MCP_PATH}/${organizationId}`;
}

/** Where a client finds the protected-resource metadata of an organization's endpoint. */
export function resourceMetadataUrl(config: McpConfig, organizationId?: string): string {
  const base = `${config.publicOrigin}${MCP_PATH}/.well-known/oauth-protected-resource`;
  return organizationId ? `${base}/${organizationId}` : base;
}
