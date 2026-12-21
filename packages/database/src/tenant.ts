import type { Prisma, PrismaClient } from './generated/client/client.js';
import { getDb, getSystemDb } from './client.js';
import {
  assertUuid,
  buildContextStatements,
  TENANT_SETTING,
  type ContextStatement,
  type TenantContext,
} from './context.js';

/** Transaction-scoped client handed to callbacks. */
export type Tx = Prisma.TransactionClient;

export interface TxOptions {
  /** Client to use. Defaults to the shared runtime client (DATABASE_URL). */
  db?: PrismaClient;
  /** Interactive transaction timeout. */
  timeoutMs?: number;
  /** Max wait to acquire a connection from the pool. */
  maxWaitMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_WAIT_MS = 5_000;

/** The pg role plan_migrator; withSystem refuses to run as anything else. */
const SYSTEM_ROLE = 'plan_migrator';

// One literal statement per setting: names are never interpolated, values are
// always bound parameters.
async function applySetting(tx: Tx, stmt: ContextStatement): Promise<void> {
  switch (stmt.name) {
    case TENANT_SETTING.orgId:
      await tx.$queryRaw`SELECT set_config('app.org_id', ${stmt.value}, true)`;
      return;
    case TENANT_SETTING.userId:
      await tx.$queryRaw`SELECT set_config('app.user_id', ${stmt.value}, true)`;
      return;
    case TENANT_SETTING.inviteTokenHash:
      await tx.$queryRaw`SELECT set_config('app.invite_token_hash', ${stmt.value}, true)`;
      return;
    case TENANT_SETTING.mcpTokenHash:
      await tx.$queryRaw`SELECT set_config('app.mcp_token_hash', ${stmt.value}, true)`;
      return;
  }
}

/**
 * Applies a context to an already-open transaction. Transaction-local: the
 * values vanish at COMMIT/ROLLBACK.
 */
export async function setTenantContext(tx: Tx, ctx: TenantContext): Promise<void> {
  for (const stmt of buildContextStatements(ctx)) await applySetting(tx, stmt);
}

async function run<T>(
  db: PrismaClient,
  ctx: TenantContext,
  fn: (tx: Tx) => Promise<T>,
  opts: TxOptions,
): Promise<T> {
  const statements = buildContextStatements(ctx); // validate before touching the pool
  return db.$transaction(
    async (tx) => {
      for (const stmt of statements) await applySetting(tx, stmt);
      return fn(tx);
    },
    {
      timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxWait: opts.maxWaitMs ?? DEFAULT_MAX_WAIT_MS,
    },
  );
}

/**
 * Runs `fn` in ONE interactive transaction on which `app.org_id` and
 * `app.user_id` are set with transaction-local scope. Every query in `fn` must
 * use the provided `tx`.
 */
export async function withTenant<T>(
  orgId: string,
  userId: string,
  fn: (tx: Tx) => Promise<T>,
  opts: TxOptions = {},
): Promise<T> {
  const ctx = { orgId: assertUuid(orgId, 'orgId'), userId: assertUuid(userId, 'userId') };
  return run(opts.db ?? getDb(), ctx, fn, opts);
}

/**
 * Identity-only context (no organization chosen yet): lets a signed-in user read
 * their own memberships and the organizations they belong to, nothing else.
 */
export async function withUser<T>(
  userId: string,
  fn: (tx: Tx) => Promise<T>,
  opts: TxOptions = {},
): Promise<T> {
  return run(opts.db ?? getDb(), { userId: assertUuid(userId, 'userId') }, fn, opts);
}

/**
 * Pre-membership invitation lookup: exposes only the invitation whose
 * token hash matches (read-only). Use the result's organization_id with
 * `withTenant` for everything else.
 */
export async function withInviteToken<T>(
  inviteTokenHash: string,
  fn: (tx: Tx) => Promise<T>,
  opts: TxOptions = {},
): Promise<T> {
  return run(opts.db ?? getDb(), { inviteTokenHash }, fn, opts);
}

export interface SystemOptions extends TxOptions {
  /**
   * Tenant context for the transaction. plan_migrator is NOT exempt from RLS
   * (FORCE ROW LEVEL SECURITY), so tenant rows are only visible/writable once
   * a context is set. Global tables (users, permissions) need none.
   */
  context?: TenantContext;
}

/**
 * Migration/seed-role transaction (DATABASE_MIGRATION_URL, plan_migrator).
 * For tooling only. Refuses to run if the connection is not plan_migrator, so
 * it cannot be pointed at the runtime role by accident.
 */
export async function withSystem<T>(
  fn: (tx: Tx) => Promise<T>,
  opts: SystemOptions = {},
): Promise<T> {
  const db = opts.db ?? getSystemDb();
  return run(
    db,
    {},
    async (tx) => {
      const rows = await tx.$queryRaw<{ current_user: string }[]>`SELECT current_user`;
      if (rows[0]?.current_user !== SYSTEM_ROLE) {
        throw new Error(
          `withSystem requires the ${SYSTEM_ROLE} role, connected as ${rows[0]?.current_user}`,
        );
      }
      if (opts.context) await setTenantContext(tx, opts.context);
      return fn(tx);
    },
    opts,
  );
}
