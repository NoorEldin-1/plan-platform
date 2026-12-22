import type { Tx } from '@plan/database';
import { can, canReadProject, projectResource, type Principal } from '@plan/permissions';
import { ReportError, type ReportFilters, type ScopedProject } from './types.js';

/**
 * The projects `principal` may report on: the same visibility rule as the project list plus `permission` on the
 * project. Every column read here is on the narrow list `plan_worker` is granted, so the API and the worker share
 * this exact query. A project filter that is not visible is indistinguishable from one that does not exist.
 */
export async function resolveScope(
  tx: Tx,
  organizationId: string,
  principal: Principal,
  permission: 'report.read' | 'report.export',
  filters: ReportFilters,
): Promise<ScopedProject[]> {
  const rows = await tx.project.findMany({
    where: {
      organizationId,
      status: { not: 'archived' },
      ...(filters.workspaceId ? { workspaceId: filters.workspaceId } : {}),
      ...(filters.departmentId ? { departmentId: filters.departmentId } : {}),
      ...(filters.projectId ? { id: filters.projectId } : {}),
    },
    select: {
      id: true,
      organizationId: true,
      code: true,
      title: true,
      titleAr: true,
      status: true,
      targetDate: true,
      workspaceId: true,
      departmentId: true,
      ownerMembershipId: true,
      visibility: true,
      deletedAt: true,
      members: {
        where: { membershipId: principal.membershipId ?? '' },
        select: { membershipId: true },
      },
    },
    orderBy: [{ code: 'asc' }, { id: 'asc' }],
  });
  const projects: ScopedProject[] = [];
  for (const r of rows) {
    if (!canReadProject(principal, r, r.members.length > 0)) continue;
    const resource = projectResource(r);
    if (!can(principal, permission, resource)) continue;
    projects.push({
      id: r.id,
      code: r.code,
      title: r.title,
      titleAr: r.titleAr,
      status: r.status,
      targetDate: r.targetDate,
      taskReadable: can(principal, 'task.read', resource),
      readable: can(principal, 'project.read', resource),
    });
  }
  if (filters.projectId && projects.length === 0)
    throw new ReportError('project_not_found', 'Project not found');
  return projects;
}
