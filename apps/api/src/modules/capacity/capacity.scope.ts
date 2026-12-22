import type { Tx } from '@plan/database';
import { can, orgResource } from '@plan/permissions';
import type { Actor } from '../organizations/actor.js';
import { departmentResource } from '../organizations/authz.js';
import { projectResource } from '../projects/index.js';

export interface MemberRef {
  id: string;
  departmentId: string | null;
}

export interface WorkloadScope {
  /** The caller holds `workload.read` somewhere: they manage people, not only themselves. */
  manager: boolean;
  canSee(m: MemberRef): boolean;
}

/**
 * Who the caller may look at. Always themselves. Beyond that: members of departments where the caller holds
 * `workload.read` (an organization-wide grant covers everybody) and members of projects where they hold it.
 */
export async function workloadScope(tx: Tx, actor: Actor): Promise<WorkloadScope> {
  const p = actor.principal;
  const org = orgResource(actor.organizationId);
  const all = can(p, 'workload.read', org);
  const manager = all || p.grants.some((g) => g.role.permissions.includes('workload.read'));
  const viaProject = new Set<string>();
  if (manager && !all) {
    const projects = await tx.project.findMany({
      where: { organizationId: actor.organizationId, status: { not: 'archived' } },
      select: {
        id: true,
        organizationId: true,
        workspaceId: true,
        departmentId: true,
        ownerMembershipId: true,
        visibility: true,
        deletedAt: true,
        members: { select: { membershipId: true } },
      },
    });
    for (const pr of projects) {
      if (!can(p, 'workload.read', projectResource(pr))) continue;
      viaProject.add(pr.ownerMembershipId);
      for (const m of pr.members) viaProject.add(m.membershipId);
    }
  }
  return {
    manager,
    canSee: (m) =>
      m.id === actor.membershipId ||
      all ||
      viaProject.has(m.id) ||
      (manager &&
        can(p, 'workload.read', departmentResource(actor.organizationId, m.departmentId))),
  };
}
