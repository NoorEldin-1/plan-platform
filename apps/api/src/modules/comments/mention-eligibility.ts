import type { Tx } from '@plan/database';
import type { Principal } from '@plan/permissions';
import { toPrincipal, type MembershipRecord } from '../../auth/principal.js';
import type { LoadedTarget } from './comment-targets.js';

export interface MemberAccess {
  userId: string;
  membershipId: string;
  principal: Principal;
}

/**
 * Resolves the CURRENT principal (active membership + live grants, read under the caller's tenant context) of
 * each user id. Users who are not active members of the organization are simply absent from the result.
 */
export async function principalsFor(
  tx: Tx,
  organizationId: string,
  userIds: readonly string[],
): Promise<Map<string, MemberAccess>> {
  const out = new Map<string, MemberAccess>();
  if (userIds.length === 0) return out;
  const rows = await tx.membership.findMany({
    where: { organizationId, userId: { in: [...userIds] }, status: 'active' },
    include: {
      grants: {
        where: { revokedAt: null },
        orderBy: { createdAt: 'asc' },
        include: { role: { include: { permissions: { include: { permission: true } } } } },
      },
    },
  });
  for (const row of rows) {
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
    out.set(row.userId, {
      userId: row.userId,
      membershipId: row.id,
      principal: toPrincipal(record),
    });
  }
  return out;
}

export interface MentionSplit {
  /** Active members who can read the resource: they get a notification. */
  eligible: string[];
  /** Everybody else mentioned (unknown id, other organization, suspended, no read access). */
  ineligible: string[];
}

/** Re-checks read access for every mentioned user against the resource's own rule. */
export async function splitMentions(
  tx: Tx,
  organizationId: string,
  target: LoadedTarget,
  mentioned: readonly string[],
  excludeUserId?: string,
): Promise<MentionSplit> {
  const access = await principalsFor(tx, organizationId, mentioned);
  const eligible: string[] = [];
  const ineligible: string[] = [];
  for (const id of mentioned) {
    const m = access.get(id);
    if (m && target.canRead({ principal: m.principal, membershipId: m.membershipId })) {
      if (id !== excludeUserId) eligible.push(id);
    } else {
      ineligible.push(id);
    }
  }
  return { eligible, ineligible };
}
