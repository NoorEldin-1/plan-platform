import type { VerifiedIdentity } from '@plan/auth';

/** The public OAuth client of AI apps (claude.ai, Claude Code, ...) at the identity provider. */
export const MCP_CLIENT_ID = 'plan-mcp';

/**
 * Whether the token was issued to an AI app. Such a token opens the MCP endpoint only, where the tools, limits,
 * approvals and the person's "connected apps" apply; the REST API and the realtime gateway refuse it.
 */
export const isMcpClientToken = (identity: Pick<VerifiedIdentity, 'claims'>): boolean =>
  identity.claims.azp === MCP_CLIENT_ID;
