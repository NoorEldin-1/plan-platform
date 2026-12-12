import {
  PgAccountLock,
  PgAttemptStore,
  accessAad,
  refreshAad,
  LOCK_LEASE_MS,
  LOCK_WAIT_MS,
  MAX_PROVIDER_TIMEOUT_MS,
  type TenantSqlRunner,
  type TokenKeyring,
} from '@plan/social-connectors';
import { withTenant, type PrismaClient } from '@plan/database';

// The PostgreSQL lock / token / attempt stores live in @plan/social-connectors so the background worker uses exactly
// the same code. This file binds them to the API's tenant transactions.
export {
  PgAccountLock,
  accessAad,
  refreshAad,
  LOCK_LEASE_MS,
  LOCK_WAIT_MS,
  MAX_PROVIDER_TIMEOUT_MS,
};

/** Who the work is done for. */
export interface TenantCtx {
  organizationId: string;
  userId: string;
}

export const verifierAad = (orgId: string, txId: string): string => `${orgId}:${txId}:pkce`;

/** One short tenant transaction per call. */
export function tenantRunner(db: PrismaClient, ctx: TenantCtx): TenantSqlRunner {
  return (fn) => withTenant(ctx.organizationId, ctx.userId, (tx) => fn(tx), { db });
}

export const accountLock = (db: PrismaClient, ctx: TenantCtx, keyring: TokenKeyring) =>
  new PgAccountLock(tenantRunner(db, ctx), ctx.organizationId, keyring);

export const attemptStore = (db: PrismaClient, ctx: TenantCtx) =>
  new PgAttemptStore(tenantRunner(db, ctx), ctx.organizationId);
