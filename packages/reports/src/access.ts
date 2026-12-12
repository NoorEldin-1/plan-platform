import type { Tx } from '@plan/database';
import { toPrincipal, type Principal } from '@plan/permissions';

/**
 * The CURRENT principal of a membership, built from the database inside the tenant transaction `tx` (nothing is
 * cached): null when the membership is gone or suspended or the organization is not active. Used by the worker to
 * re-evaluate a recipient's (or an exporter's) access at run time, with the same mapping the API uses per request.
 * Selects only the columns `plan_worker` may read.
 */
export async function loadPrincipal(
  tx: Tx,
  organizationId: string,
  membershipId: string,
): Promise<Principal | null> {
  const org = await tx.organization.findFirst({
    where: { id: organizationId },
    select: { status: true },
  });
  if (!org || org.status !== 'active') return null;
  const m = await tx.membership.findFirst({
    where: { id: membershipId, organizationId },
    select: { id: true, userId: true, status: true },
  });
  if (!m || m.status !== 'active') return null;
  const grants = await tx.membershipRoleGrant.findMany({
    where: { organizationId, membershipId, revokedAt: null },
    select: {
      id: true,
      scopeType: true,
      scopeId: true,
      role: {
        select: {
          key: true,
          name: true,
          isSystem: true,
          permissions: { select: { permission: { select: { key: true } } } },
        },
      },
    },
    orderBy: { id: 'asc' },
  });
  return toPrincipal({
    id: m.id,
    organizationId,
    userId: m.userId,
    status: m.status,
    grants: grants.map((g) => ({
      id: g.id,
      scopeType: g.scopeType,
      scopeId: g.scopeId,
      role: {
        key: g.role.key,
        name: g.role.name,
        isSystem: g.role.isSystem,
        permissions: g.role.permissions.map((rp) => ({ permission: { key: rp.permission.key } })),
      },
    })),
  });
}
