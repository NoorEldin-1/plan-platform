import type { Tx } from '@plan/database';
import {
  checkOwnerProtection,
  countActiveOwners,
  isActiveOwner,
  type MembershipPatch,
  type MembershipSnapshot,
} from '@plan/permissions';
import { toPrincipal, type MembershipRecord } from '../../auth/principal.js';
import { lastOwner } from './errors.js';

export const membershipWithGrants = {
  grants: {
    where: { revokedAt: null },
    orderBy: { createdAt: 'asc' as const },
    include: { role: { include: { permissions: { include: { permission: true } } } } },
  },
} as const;

type MembershipWithGrants = {
  id: string;
  organizationId: string;
  userId: string;
  status: 'active' | 'suspended';
  grants: {
    id: string;
    scopeType: string;
    scopeId: string | null;
    role: {
      key: string;
      name: string;
      isSystem: boolean;
      permissions: { permission: { key: string } }[];
    };
  }[];
};

/** Engine snapshot (real status, not just "active") of a membership loaded with {@link membershipWithGrants}. */
export function toSnapshot(row: MembershipWithGrants): MembershipSnapshot {
  const record: MembershipRecord = {
    id: row.id,
    organizationId: row.organizationId,
    userId: row.userId,
    status: row.status,
    grants: row.grants.map((g) => ({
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
  };
  return { ...toPrincipal(record), status: row.status, membershipId: row.id };
}

/**
 * Serializes every owner-affecting change of an organization (suspend, remove, revoke,
 * role edits, transfer) on the organization row, so two owners cannot each remove the
 * other concurrently and leave the organization ownerless.
 */
export async function lockOrganization(tx: Tx, organizationId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR UPDATE`;
}

const ownerFilter = {
  grants: {
    some: {
      revokedAt: null,
      role: {
        OR: [
          { isSystem: true, key: 'owner' },
          { permissions: { some: { permission: { key: 'org.transfer_ownership' } } } },
        ],
      },
    },
  },
};

/** Every membership that could count as an owner (any status), plus `alsoMembershipId`. */
export async function loadOwnerSnapshots(
  tx: Tx,
  organizationId: string,
  alsoMembershipId?: string,
): Promise<MembershipSnapshot[]> {
  const rows = await tx.membership.findMany({
    where: {
      organizationId,
      OR: [
        ...(alsoMembershipId ? [{ id: alsoMembershipId }] : []),
        { status: 'active', ...ownerFilter },
      ],
    },
    include: membershipWithGrants,
  });
  return rows.map(toSnapshot);
}

export async function activeOwnerCount(tx: Tx, organizationId: string): Promise<number> {
  return countActiveOwners(organizationId, await loadOwnerSnapshots(tx, organizationId));
}

/** 409 LAST_OWNER when `patch` on `membershipId` would leave the organization without an active owner. */
export async function assertKeepsOwner(
  tx: Tx,
  organizationId: string,
  membershipId: string,
  patch: MembershipPatch,
): Promise<void> {
  const snapshots = await loadOwnerSnapshots(tx, organizationId, membershipId);
  if (!checkOwnerProtection(organizationId, snapshots, membershipId, patch).allowed)
    throw lastOwner();
}

export { isActiveOwner };
