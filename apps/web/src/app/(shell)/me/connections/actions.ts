'use server';

import { toActionResult, type ActionResult } from '../../../../lib/api/org';
import type { CreateMcpTokenInput, McpToken } from '../../../../lib/api/mcp-tokens';
import { getMcpTokensApi } from '../../../../lib/api/mcp-tokens.server';

/** Creates a personal access token; the raw value is returned here once and never again. The API validates it. */
export async function createMcpTokenAction(
  input: CreateMcpTokenInput,
): Promise<ActionResult<{ token: string; item: McpToken }>> {
  return toActionResult(async () => (await getMcpTokensApi()).create(input));
}

export async function revokeMcpTokenAction(id: string): Promise<ActionResult<McpToken>> {
  return toActionResult(async () => (await getMcpTokensApi()).revoke(id));
}

/** Cuts an AI app the caller connected. */
export async function revokeMcpConnectionAction(id: string): Promise<ActionResult<{ id: string }>> {
  return toActionResult(async () => (await getMcpTokensApi()).revokeConnection(id));
}

/** The person's own decision about a protected action an AI app asked for. */
export async function decideMcpApprovalAction(
  id: string,
  decision: 'approve' | 'reject',
): Promise<ActionResult<{ id: string }>> {
  return toActionResult(async () => (await getMcpTokensApi()).decideApproval(id, decision));
}
