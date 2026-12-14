import { assertNoLegalHold } from '../legal-holds/legal-hold.guard.js';
import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { isActiveOwner } from '@plan/permissions';
import type { MemberActionInput, MemberListQuery, UpdateMemberInput } from '@plan/validation';
import { MemberLifecycleHooks } from './member-lifecycle.hooks.js';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize, departmentResource, visibleDepartments } from '../organizations/authz.js';
import {
  conflict,
  forbidden,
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
    return this.tx(actor, async (tx) => {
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
    return this.tx(actor, async (tx) => {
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
      if (suspending) await this.lifecycle.runSuspended(tx, actor, id);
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
  }

  /**
   * Removal deletes the membership (and its grants) so the user loses every trace of access
   * in this organization; the audit row keeps who/what was removed. References that point at
   * the membership (granted-by, invited-by, manager, reports-to) are cleared first.
   */
  async remove(actor: Actor, id: string, input: MemberActionInput): Promise<void> {
    await this.tx(actor, async (tx) => {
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
      await tx.membershipRoleGrant.updateMany({
        where: { organizationId: org, grantedByMembershipId: id },
        data: { grantedByMembershipId: null },
      });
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
      await tx.membershipRoleGrant.deleteMany({ where: { organizationId: org, membershipId: id } });
      await tx.membership.delete({ where: { id } });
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
          ...(input.reason ? { reason: input.reason } : {}),
        },
        eventType: 'member.removed',
      });
    });
  }

  private async load(tx: Tx, actor: Actor, id: string): Promise<Row> {
    const row = await tx.membership.findFirst({
      where: { id, organizationId: actor.organizationId },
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
