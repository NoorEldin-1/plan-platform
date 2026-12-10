import { Prisma } from './generated/client/client.js';
import { assertUuid } from './context.js';

/**
 * Prisma client extension equivalent of `withTenant`: every operation on the
 * extended client is wrapped in a batch transaction that first issues
 * `set_config('app.org_id' | 'app.user_id', .., true)`, so the context is
 * transaction-local and pooled connections cannot leak it.
 *
 * Use for standalone queries (one operation = one transaction). For several
 * statements that must be atomic, use `withTenant` instead: do NOT open
 * `$transaction(async tx => ...)` on an extended client, because the extension
 * cannot see the caller's transaction.
 *
 * @example
 *   const scoped = db.$extends(tenantExtension(orgId, userId));
 *   const projects = await scoped.membership.findMany();
 */
export function tenantExtension(orgId: string, userId: string) {
  const org = assertUuid(orgId, 'orgId');
  const user = assertUuid(userId, 'userId');
  return Prisma.defineExtension((client) =>
    client.$extends({
      name: 'plan-tenant-context',
      query: {
        async $allOperations({ args, query }) {
          const [, , result] = await client.$transaction([
            client.$queryRaw`SELECT set_config('app.org_id', ${org}, true)`,
            client.$queryRaw`SELECT set_config('app.user_id', ${user}, true)`,
            query(args),
          ]);
          return result;
        },
      },
    }),
  );
}
