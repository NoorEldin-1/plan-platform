import { assertNoLegalHold } from '../legal-holds/legal-hold.guard.js';
import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { isActiveOwner } from '@plan/permissions';
import type { MemberActionInput, MemberListQuery, UpdateMemberInput } from '@plan/validation';
import { revokeInvitationsOf } from '../invitations/inviter-authority.js';
import { MemberLifecycleHooks } from './member-lifecycle.hooks.js';
import { DB } from '../../database/database.module.js';
import { RealtimeService } from '../../realtime/realtime.service.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize, departmentResource, visibleDepartments } from '../organizations/authz.js';
import {
  conflict,
  forbidden,
  lastOwner,
  notFound,
  ORG_ERROR,
  ownerProtected,
  staleVersion,
  unprocessable,
} from '../organizations/errors.js';
import {
  assertKeepsOwner,
  loadOwnerSnapshots,
  lockOrganization,
} from '../organizations/owner-protection.js';
import {
  afterCursor,
  decodeCursor,
  ORDER,
  toPage,
  type Page,
} from '../organizations/pagination.js';

export interface MemberDto {
  id: string;
  userId: string;
  email: string;
  displayName: string;
  status: 'active' | 'suspended';
  departmentId: string | null;
  departmentName: string | null;
  roles: {
    grantId: string;
    roleId: string;
    key: string;
    name: string;
    scopeType: string;
    scopeId: string | null;
  }[];
  createdAt: string;
  updatedAt: string;
}

const include = {
  user: true,
  department: true,
  grants: {
    where: { revokedAt: null },
    orderBy: { createdAt: 'asc' as const },
    include: { role: true },
  },
} as const;

type Row = {
  id: string;
  userId: string;
  status: 'active' | 'suspended';
  departmentId: string | null;
  createdAt: Date;
  updatedAt: Date;
  user: { email: string; displayName: string };
  department: { name: string } | null;
  grants: {
    id: string;
    roleId: string;
    scopeType: string;
    scopeId: string | null;
    role: { key: string; name: string };
  }[];
};

export const toMemberDto = (m: Row): MemberDto => ({
  id: m.id,
  userId: m.userId,
  email: m.user.email,
  displayName: m.user.displayName,
  status: m.status,
  departmentId: m.departmentId,
  departmentName: m.department?.name ?? null,
  roles: m.grants.map((g) => ({
    grantId: g.id,
    roleId: g.roleId,
    key: g.role.key,
    name: g.role.name,
    scopeType: g.scopeType,
    scopeId: g.scopeId,
  })),
  createdAt: m.createdAt.toISOString(),
  updatedAt: m.updatedAt.toISOString(),
});

@Injectable()
export class MembersService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly lifecycle: MemberLifecycleHooks,
    private readonly realtime: RealtimeService,
  ) {}

  private tx<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  async list(actor: Actor, query: MemberListQuery): Promise<Page<MemberDto>> {
    const visibility = visibleDepartments(actor.principal, ['member.read']);
    if (visibility !== 'all' && visibility.departmentIds.length === 0) throw forbidden();
    const cursor = decodeCursor(query.cursor);
    return this.tx(actor, async (tx) => {
      const rows = await tx.membership.findMany({
        where: {
          organizationId: actor.organizationId,
          removedAt: null,
          AND: [
            visibility === 'all' ? {} : { departmentId: { in: visibility.departmentIds } },
            query.status ? { status: query.status } : {},
            query.departmentId ? { departmentId: query.departmentId } : {},
            query.q
              ? {
                  user: {
                    OR: [
                      { email: { contains: query.q, mode: 'insensitive' as const } },
                      { displayName: { contains: query.q, mode: 'insensitive' as const } },
                    ],
                  },
                }
              : {},
            afterCursor(cursor),
          ],
        },
        orderBy: ORDER,
        take: query.limit + 1,
        include,
      });
      const page = toPage(rows, query.limit);
      return { items: page.items.map(toMemberDto), nextCursor: page.nextCursor };
    });
  }

  async get(actor: Actor, id: string): Promise<MemberDto> {
    return this.tx(actor, async (tx) => {
      const row = await this.load(tx, actor, id);
      authorize(
        actor.principal,
        'member.read',
        departmentResource(actor.organizationId, row.departmentId),
      );
      return toMemberDto(row);
    });
  }

  /** Placement (department). */
  async update(actor: Actor, id: string, input: UpdateMemberInput): Promise<MemberDto> {
    const member = await this.tx(actor, async (tx) => {
      const before = await this.load(tx, actor, id);
      authorize(
        actor.principal,
        'member.manage',
        departmentResource(actor.organizationId, before.departmentId),
      );
      if (input.departmentId !== before.departmentId) {
        authorize(
          actor.principal,
          'member.manage',
          departmentResource(actor.organizationId, input.departmentId),
        );
      }
      if (input.departmentId) {
        const d = await tx.department.findFirst({
          where: { id: input.departmentId, organizationId: actor.organizationId },
        });
        if (!d)
          throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'The department does not exist', {
            field: 'departmentId',
          });
      }
      const result = await tx.membership.updateMany({
        where: {
          id,
          organizationId: actor.organizationId,
          updatedAt: new Date(input.expectedUpdatedAt),
        },
        data: { departmentId: input.departmentId, updatedAt: new Date() },
      });
      if (result.count === 0) throw staleVersion('Member');
      await recordChange(tx, actor, {
        operation: 'member.update',
        resourceType: 'membership',
        resourceId: id,
        summary: {
          before: { departmentId: before.departmentId },
          after: { departmentId: input.departmentId },
        },
        eventType: 'member.updated',
      });
      return toMemberDto(await tx.membership.findUniqueOrThrow({ where: { id }, include }));
    });
    this.realtime.revalidateUser(actor.organizationId, member.userId);
    return member;
  }

  suspend(actor: Actor, id: string, input: MemberActionInput): Promise<MemberDto> {
    return this.setStatus(actor, id, 'suspended', input);
  }

  reactivate(actor: Actor, id: string, input: MemberActionInput): Promise<MemberDto> {
    return this.setStatus(actor, id, 'active', input);
  }

  private async setStatus(
    actor: Actor,
    id: string,
    status: 'active' | 'suspended',
    input: MemberActionInput,
  ): Promise<MemberDto> {
    const suspending = status === 'suspended';
    const member = await this.tx(actor, async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const row = await this.load(tx, actor, id);
      authorize(
        actor.principal,
        'member.suspend',
        departmentResource(actor.organizationId, row.departmentId),
      );
      if (suspending && id === actor.membershipId) {
        throw conflict(ORG_ERROR.CANNOT_TARGET_SELF, 'You cannot suspend yourself');
      }
      if (row.status === status) {
        throw conflict(ORG_ERROR.INVALID_STATE, `The member is already ${status}`);
      }
      if (suspending) {
        await this.assertMayTouchOwner(tx, actor, id);
        await assertKeepsOwner(tx, actor.organizationId, id, { status: 'suspended' });
      }
      await tx.membership.update({ where: { id }, data: { status } });
      if (suspending) {
        await revokeInvitationsOf(tx, actor, id, 'inviter_suspended');
        await this.lifecycle.runSuspended(tx, actor, id);
      }
      await recordChange(tx, actor, {
        operation: suspending ? 'member.suspend' : 'member.reactivate',
        resourceType: 'membership',
        resourceId: id,
        summary: {
          userId: row.userId,
          before: { status: row.status },
          after: { status },
          ...(input.reason ? { reason: input.reason } : {}),
        },
        eventType: suspending ? 'member.suspended' : 'member.reactivated',
      });
      return toMemberDto(await tx.membership.findUniqueOrThrow({ where: { id }, include }));
    });
    if (suspending) this.realtime.disconnectUser(actor.organizationId, member.userId);
    return member;
  }

  /**
   * Removal ends every access of the person in this organization: role grants, client access, project teams, project
   * roles and open work. The membership row itself stays, marked removed, because finished work and history refer to
   * it. References that give the person a duty (granted-by, invited-by, manager, reports-to) are cleared, and the
   * projects they own get a new owner.
   */
  async remove(actor: Actor, id: string, input: MemberActionInput): Promise<void> {
    const userId = await this.tx(actor, async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const row = await this.load(tx, actor, id);
      authorize(
        actor.principal,
        'member.suspend',
        departmentResource(actor.organizationId, row.departmentId),
      );
      if (id === actor.membershipId)
        throw conflict(ORG_ERROR.CANNOT_TARGET_SELF, 'You cannot remove yourself');
      await this.assertMayTouchOwner(tx, actor, id);
      await assertKeepsOwner(tx, actor.organizationId, id, { status: 'removed' });
      // removal deletes the membership: refused while the user's data is under a legal hold
      await assertNoLegalHold(tx, actor.organizationId, { userIds: [row.userId] });

      const org = actor.organizationId;
      const handedOver = await this.handOverProjects(tx, actor, id);
      await tx.membershipRoleGrant.updateMany({
        where: { organizationId: org, grantedByMembershipId: id },
        data: { grantedByMembershipId: null },
      });
      // Before the reference is cleared: afterwards nobody could tell whose invitations they were.
      await revokeInvitationsOf(tx, actor, id, 'inviter_removed');
      await tx.invitation.updateMany({
        where: { organizationId: org, invitedByMembershipId: id },
        data: { invitedByMembershipId: null },
      });
      await tx.department.updateMany({
        where: { organizationId: org, managerMembershipId: id },
        data: { managerMembershipId: null },
      });
      await tx.membership.updateMany({
        where: { organizationId: org, reportsToMembershipId: id },
        data: { reportsToMembershipId: null },
      });
      const now = new Date();
      await this.endAssignments(tx, org, id);
      await tx.clientAccessGrant.updateMany({
        where: { organizationId: org, membershipId: id, revokedAt: null },
        data: { revokedAt: now, revokedByMembershipId: actor.membershipId },
      });
      await tx.clientAccessGrant.updateMany({
        where: { organizationId: org, membershipId: id },
        data: { roleGrantId: null },
      });
      await tx.membershipRoleGrant.deleteMany({ where: { organizationId: org, membershipId: id } });
      await tx.membership.update({
        where: { id },
        data: {
          status: 'suspended',
          removedAt: now,
          departmentId: null,
          reportsToMembershipId: null,
        },
      });
      if (row.status === 'active') await this.lifecycle.runSuspended(tx, actor, id);
      await recordChange(tx, actor, {
        operation: 'member.remove',
        resourceType: 'membership',
        resourceId: id,
        summary: {
          userId: row.userId,
          email: row.user.email,
          previousStatus: row.status,
          roles: row.grants.map((g) => ({
            key: g.role.key,
            scopeType: g.scopeType,
            scopeId: g.scopeId,
          })),
          ...(handedOver ? { projectsHandedOver: handedOver } : {}),
          ...(input.reason ? { reason: input.reason } : {}),
        },
        eventType: 'member.removed',
      });
      return row.userId;
    });
    this.realtime.disconnectUser(actor.organizationId, userId);
  }

  /**
   * Gives the person's projects to whoever removes them when that is an organization owner, otherwise to the
   * longest-standing organization owner: the right to remove people must not win anybody a project. Archived projects
   * are read-only and stay as they are.
   */
  private async handOverProjects(
    tx: Tx,
    actor: Actor,
    id: string,
  ): Promise<{ to: string; projectIds: string[] } | null> {
    const org = actor.organizationId;
    const owned = await tx.project.findMany({
      where: {
        organizationId: org,
        ownerMembershipId: id,
        deletedAt: null,
        status: { not: 'archived' },
      },
      select: { id: true },
    });
    if (owned.length === 0) return null;
    const to = isActiveOwner(actor.principal)
      ? actor.membershipId
      : await this.longestStandingOwner(tx, org, id);
    const projectIds = owned.map((p) => p.id);
    await tx.project.updateMany({
      where: { organizationId: org, id: { in: projectIds } },
      data: { ownerMembershipId: to, version: { increment: 1 }, updatedAt: new Date() },
    });
    for (const projectId of projectIds) {
      // The owner is always on the team as a manager.
      await tx.projectMember.upsert({
        where: {
          organizationId_projectId_membershipId: {
            organizationId: org,
            projectId,
            membershipId: to,
          },
        },
        create: { organizationId: org, projectId, membershipId: to, role: 'manager' },
        update: { role: 'manager' },
      });
      await recordChange(tx, actor, {
        operation: 'project.update',
        resourceType: 'project',
        resourceId: projectId,
        summary: {
          fields: ['ownerMembershipId'],
          before: { ownerMembershipId: id },
          after: { ownerMembershipId: to },
        },
        eventType: 'project.updated',
      });
    }
    return { to, projectIds };
  }

  private async longestStandingOwner(tx: Tx, org: string, exceptId: string): Promise<string> {
    const owners = (await loadOwnerSnapshots(tx, org)).filter(
      (m) => m.membershipId !== exceptId && isActiveOwner(m),
    );
    const first = await tx.membership.findFirst({
      where: { organizationId: org, id: { in: owners.map((m) => m.membershipId) } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    if (!first) throw lastOwner();
    return first.id;
  }

  /** Takes the person off teams, roles and unfinished work. Archived projects are read-only and stay as they are. */
  private async endAssignments(tx: Tx, org: string, id: string): Promise<void> {
    const projects = await tx.project.findMany({
      where: { organizationId: org, status: { not: 'archived' } },
      select: { id: true },
    });
    const projectId = { in: projects.map((p) => p.id) };
    await tx.taskAssignee.deleteMany({
      where: {
        organizationId: org,
        membershipId: id,
        projectId,
        task: {
          status: { in: ['backlog', 'todo', 'in_progress', 'changes_requested', 'blocked'] },
        },
      },
    });
    await tx.projectMember.deleteMany({
      where: { organizationId: org, membershipId: id, projectId },
    });
    await tx.projectRole.updateMany({
      where: { organizationId: org, membershipId: id, projectId },
      data: { membershipId: null },
    });
    await tx.projectStage.updateMany({
      where: { organizationId: org, assigneeMembershipId: id, completedAt: null, projectId },
      data: { assigneeMembershipId: null },
    });
    await tx.orgRoleDefault.updateMany({
      where: { organizationId: org, membershipId: id },
      data: { membershipId: null },
    });
  }

  private async load(tx: Tx, actor: Actor, id: string): Promise<Row> {
    const row = await tx.membership.findFirst({
      where: { id, organizationId: actor.organizationId, removedAt: null },
      include,
    });
    if (!row) throw notFound('Member');
    return row;
  }

  /** Only an owner may suspend or remove another (active) owner. */
  private async assertMayTouchOwner(tx: Tx, actor: Actor, id: string): Promise<void> {
    const target = (await loadOwnerSnapshots(tx, actor.organizationId, id)).find(
      (m) => m.membershipId === id,
    );
    if (target && isActiveOwner(target) && !isActiveOwner(actor.principal)) throw ownerProtected();
  }
}
