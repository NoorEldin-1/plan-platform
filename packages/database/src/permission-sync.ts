import { PERMISSION_DEFINITIONS } from '@plan/permissions';
import { withSystem, type Tx } from './tenant.js';

/**
 * Installs every key of the permission catalog (`@plan/permissions`, the source of truth) in the `permissions` table
 * so a custom role can be given any of them. Insert-only and idempotent: existing rows (and every role that uses them)
 * are never touched or removed. Runs after every `migrate`, so a key added to the catalog reaches existing databases.
 * Returns the number of rows it inserted.
 */
export async function syncPermissionCatalog(tx: Tx): Promise<number> {
  const result = await tx.permission.createMany({
    data: Object.entries(PERMISSION_DEFINITIONS).map(([key, def]) => ({
      key,
      description: def.description,
    })),
    skipDuplicates: true,
  });
  return result.count;
}

export const runPermissionSync = (): Promise<number> =>
  withSystem((tx) => syncPermissionCatalog(tx));
