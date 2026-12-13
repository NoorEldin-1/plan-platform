import type { Tx } from '@plan/database';
import { principalsFor } from '../../comments/mention-eligibility.js';
import { holdsAnywhere } from '../../organizations/authz.js';

/**
 * The active memberships among `membershipIds` that currently hold `approval.decide`. The engine refuses a
 * decision from anyone else, so a brand or client step listing only other members could never be satisfied.
 */
export async function decidingMemberships(
  tx: Tx,
  organizationId: string,
  membershipIds: readonly string[],
): Promise<string[]> {
  const ids = [...new Set(membershipIds)];
  if (ids.length === 0) return [];
  const rows = await tx.membership.findMany({
    where: { organizationId, status: 'active', id: { in: ids } },
    select: { id: true, userId: true },
  });
  const principals = await principalsFor(
    tx,
    organizationId,
    rows.map((r) => r.userId),
  );
  return rows
    .filter((r) => {
      const p = principals.get(r.userId);
      return !!p && holdsAnywhere(p.principal, 'approval.decide');
    })
    .map((r) => r.id)
    .sort();
}
