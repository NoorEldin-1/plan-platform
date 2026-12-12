import type { Tx } from '@plan/database';
import type { DirectoryPort, MemberInfo, ResourceScope } from '../index.js';

/**
 * {@link DirectoryPort} over one tenant transaction. Every lookup is filtered by organization
 * (RLS is the second wall), and a member is only ever "active" when the membership row is active.
 * Create one per transaction: it caches reads for that transaction only.
 */
export class PrismaDirectory implements DirectoryPort {
  private readonly members = new Map<string, MemberInfo | null>();

  constructor(
    private readonly tx: Tx,
    private readonly organizationId: string,
  ) {}

  async getMember(membershipId: string): Promise<MemberInfo | null> {
    if (this.members.has(membershipId)) return this.members.get(membershipId) ?? null;
    const row = await this.tx.membership.findFirst({
      where: { id: membershipId, organizationId: this.organizationId },
      select: { id: true, status: true, departmentId: true, reportsToMembershipId: true },
    });
    const info: MemberInfo | null = row
      ? {
          id: row.id,
          active: row.status === 'active',
          departmentId: row.departmentId,
          reportsToId: row.reportsToMembershipId,
        }
      : null;
    this.members.set(membershipId, info);
    return info;
  }

  async membersWithRole(
    roleKey: string,
    departmentId: string | null,
    scope: ResourceScope = {},
  ): Promise<string[]> {
    // The external `client` role only ever counts where it was granted on the resource's own project: an
    // organization-wide marker grant must never make every client an approver of everything.
    const clientRole = roleKey === 'client';
    const grants = await this.tx.membershipRoleGrant.findMany({
      where: {
        organizationId: this.organizationId,
        revokedAt: null,
        role: { key: roleKey },
        membership: { status: 'active' },
        OR: clientRole
          ? scope.projectId
            ? [{ scopeType: 'project' as const, scopeId: scope.projectId }]
            : []
          : [
              { scopeType: 'organization' },
              ...(departmentId
                ? [{ scopeType: 'department' as const, scopeId: departmentId }]
                : []),
              ...(scope.workspaceId
                ? [{ scopeType: 'workspace' as const, scopeId: scope.workspaceId }]
                : []),
              ...(scope.projectId
                ? [{ scopeType: 'project' as const, scopeId: scope.projectId }]
                : []),
            ],
      },
      select: { membershipId: true },
    });
    return [...new Set(grants.map((g) => g.membershipId))];
  }

  async departmentManager(departmentId: string): Promise<string | null> {
    const row = await this.tx.department.findFirst({
      where: { id: departmentId, organizationId: this.organizationId },
      select: { managerMembershipId: true },
    });
    return row?.managerMembershipId ?? null;
  }
}
