/**
 * Tenant-context contract shared by the runtime helpers and the RLS policies.
 *
 * Settings are applied with `set_config(name, value, true)` i.e. LOCAL to the
 * current transaction, so a pooled connection can never carry context from one
 * request into the next.
 */

export const TENANT_SETTING = {
  orgId: 'app.org_id',
  userId: 'app.user_id',
  inviteTokenHash: 'app.invite_token_hash',
  mcpTokenHash: 'app.mcp_token_hash',
} as const;

export type TenantSettingName = (typeof TENANT_SETTING)[keyof typeof TENANT_SETTING];

export interface TenantContext {
  /** Organization (tenant) the transaction acts in. */
  orgId?: string;
  /** Acting user. */
  userId?: string;
  /** sha-256 hex of an invitation token being looked up (pre-membership). */
  inviteTokenHash?: string;
  /** sha-256 hex of an MCP personal access token being verified (before the user is known). */
  mcpTokenHash?: string;
}

export interface ContextStatement {
  name: TenantSettingName;
  value: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** Validates a UUID and returns it lower-cased. Throws for anything else. */
export function assertUuid(value: unknown, label: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new TypeError(`${label} must be a UUID`);
  }
  return value.toLowerCase();
}

/**
 * Validates a context and returns the ordered list of settings to apply.
 * Validation happens before any SQL is issued.
 */
export function buildContextStatements(ctx: TenantContext): ContextStatement[] {
  const out: ContextStatement[] = [];
  if (ctx.orgId !== undefined) {
    out.push({ name: TENANT_SETTING.orgId, value: assertUuid(ctx.orgId, 'orgId') });
  }
  if (ctx.userId !== undefined) {
    out.push({ name: TENANT_SETTING.userId, value: assertUuid(ctx.userId, 'userId') });
  }
  if (ctx.inviteTokenHash !== undefined) {
    const hash = typeof ctx.inviteTokenHash === 'string' ? ctx.inviteTokenHash.toLowerCase() : '';
    if (!SHA256_HEX_RE.test(hash)) {
      throw new TypeError('inviteTokenHash must be a 64 character hex sha-256 digest');
    }
    out.push({ name: TENANT_SETTING.inviteTokenHash, value: hash });
  }
  if (ctx.mcpTokenHash !== undefined) {
    const hash = typeof ctx.mcpTokenHash === 'string' ? ctx.mcpTokenHash.toLowerCase() : '';
    if (!SHA256_HEX_RE.test(hash)) {
      throw new TypeError('mcpTokenHash must be a 64 character hex sha-256 digest');
    }
    out.push({ name: TENANT_SETTING.mcpTokenHash, value: hash });
  }
  return out;
}
