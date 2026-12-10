import { assertUuid, setTenantContext, type PrismaClient, type Tx } from '@plan/database';

/**
 * Runs `fn` in one transaction with `app.org_id` set (transaction-local), exactly like a request in the API:
 * Postgres RLS then confines every statement to that tenant. The worker has no way to see another tenant's
 * rows from inside `fn`.
 */
export function inTenant<T>(
  db: PrismaClient,
  organizationId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const orgId = assertUuid(organizationId, 'organizationId');
  return db.$transaction(
    async (tx) => {
      await setTenantContext(tx, { orgId });
      return fn(tx);
    },
    { timeout: 15_000, maxWait: 5_000 },
  );
}
