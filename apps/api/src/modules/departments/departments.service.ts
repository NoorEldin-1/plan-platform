import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import type { CreateDepartmentInput, ListQuery, UpdateDepartmentInput } from '@plan/validation';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize, departmentResource, visibleDepartments } from '../organizations/authz.js';
import {
  conflict,
  forbidden,
  notFound,
  ORG_ERROR,
  staleVersion,
  unprocessable,
} from '../organizations/errors.js';
import {
  afterCursor,
  decodeCursor,
  ORDER,
  toPage,
  type Page,
} from '../organizations/pagination.js';

export interface DepartmentDto {
  id: string;
  name: string;
  parentId: string | null;
  managerMembershipId: string | null;
  memberCount: number;
  teamCount: number;
  createdAt: string;
  updatedAt: string;
}

const counts = { _count: { select: { members: true, teams: true } } } as const;

type Row = {
  id: string;
  name: string;
  parentId: string | null;
  managerMembershipId: string | null;
  createdAt: Date;
  updatedAt: Date;
  _count: { members: number; teams: number };
};

const toDto = (d: Row): DepartmentDto => ({
  id: d.id,
  name: d.name,
  parentId: d.parentId,
  managerMembershipId: d.managerMembershipId,
  memberCount: d._count.members,
  teamCount: d._count.teams,
  createdAt: d.createdAt.toISOString(),
  updatedAt: d.updatedAt.toISOString(),
});

@Injectable()
export class DepartmentsService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  private tx<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  async list(actor: Actor, query: ListQuery): Promise<Page<DepartmentDto>> {
    const visibility = visibleDepartments(actor.principal, ['department.manage', 'member.read']);
    if (visibility !== 'all' && visibility.departmentIds.length === 0) throw forbidden();
    const cursor = decodeCursor(query.cursor);
    return this.tx(actor, async (tx) => {
      const rows = await tx.department.findMany({
        where: {
          organizationId: actor.organizationId,
          ...(visibility === 'all' ? {} : { id: { in: visibility.departmentIds } }),
          ...(query.q ? { name: { contains: query.q, mode: 'insensitive' as const } } : {}),
          ...afterCursor(cursor),
        },
        orderBy: ORDER,
        take: query.limit + 1,
        include: counts,
      });
      const page = toPage(rows, query.limit);
      return { items: page.items.map(toDto), nextCursor: page.nextCursor };
    });
  }

  async get(actor: Actor, id: string): Promise<DepartmentDto> {
    const visibility = visibleDepartments(actor.principal, ['department.manage', 'member.read']);
    return this.tx(actor, async (tx) => {
      const row = await tx.department.findFirst({
        where: { id, organizationId: actor.organizationId },
        include: counts,
      });
      if (!row) throw notFound('Department');
      if (visibility !== 'all' && !visibility.departmentIds.includes(id)) throw forbidden();
      return toDto(row);
    });
  }

  async create(actor: Actor, input: CreateDepartmentInput): Promise<DepartmentDto> {
    authorize(
      actor.principal,
      'department.manage',
      departmentResource(actor.organizationId, input.parentId),
    );
    return this.tx(actor, async (tx) => {
      await this.assertReferences(tx, actor, null, input.parentId, input.managerMembershipId);
      const created = await tx.department.create({
        data: {
          organizationId: actor.organizationId,
          name: input.name,
          parentId: input.parentId ?? null,
          managerMembershipId: input.managerMembershipId ?? null,
        },
        include: counts,
      });
      await recordChange(tx, actor, {
        operation: 'department.create',
        resourceType: 'department',
        resourceId: created.id,
        summary: {
          after: {
            name: created.name,
            parentId: created.parentId,
            managerMembershipId: created.managerMembershipId,
          },
        },
        eventType: 'department.created',
      });
      return toDto(created);
    });
  }

  async update(actor: Actor, id: string, input: UpdateDepartmentInput): Promise<DepartmentDto> {
    return this.tx(actor, async (tx) => {
      const before = await tx.department.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!before) throw notFound('Department');
      authorize(actor.principal, 'department.manage', departmentResource(actor.organizationId, id));
      if (input.parentId !== undefined && input.parentId !== before.parentId) {
        authorize(
          actor.principal,
          'department.manage',
          departmentResource(actor.organizationId, input.parentId),
        );
      }
      await this.assertReferences(tx, actor, id, input.parentId, input.managerMembershipId);

      const { expectedUpdatedAt, ...changes } = input;
      const result = await tx.department.updateMany({
        where: { id, organizationId: actor.organizationId, updatedAt: new Date(expectedUpdatedAt) },
        data: { ...changes, updatedAt: new Date() },
      });
      if (result.count === 0) throw staleVersion('Department');
      const after = await tx.department.findUniqueOrThrow({ where: { id }, include: counts });
      await recordChange(tx, actor, {
        operation: 'department.update',
        resourceType: 'department',
        resourceId: id,
        summary: {
          before: {
            name: before.name,
            parentId: before.parentId,
            managerMembershipId: before.managerMembershipId,
          },
          after: {
            name: after.name,
            parentId: after.parentId,
            managerMembershipId: after.managerMembershipId,
          },
        },
        eventType: 'department.updated',
      });
      return toDto(after);
    });
  }

  async remove(actor: Actor, id: string): Promise<void> {
    await this.tx(actor, async (tx) => {
      const row = await tx.department.findFirst({
        where: { id, organizationId: actor.organizationId },
        include: counts,
      });
      if (!row) throw notFound('Department');
      authorize(actor.principal, 'department.manage', departmentResource(actor.organizationId, id));
      const [children, liveGrants] = await Promise.all([
        tx.department.count({ where: { parentId: id } }),
        tx.membershipRoleGrant.count({
          where: { scopeType: 'department', scopeId: id, revokedAt: null },
        }),
      ]);
      if (row._count.members + row._count.teams + children + liveGrants > 0) {
        throw conflict(
          ORG_ERROR.NOT_EMPTY,
          'The department still has members, teams, sub-departments or role grants',
          {
            members: row._count.members,
            teams: row._count.teams,
            children,
            grants: liveGrants,
          },
        );
      }
      await tx.department.delete({ where: { id } });
      await recordChange(tx, actor, {
        operation: 'department.delete',
        resourceType: 'department',
        resourceId: id,
        summary: { before: { name: row.name, parentId: row.parentId } },
        eventType: 'department.deleted',
      });
    });
  }

  /** Parent / manager must live in this organization; a parent chain must stay acyclic. */
  private async assertReferences(
    tx: Tx,
    actor: Actor,
    selfId: string | null,
    parentId: string | null | undefined,
    managerId: string | null | undefined,
  ): Promise<void> {
    if (parentId) {
      if (parentId === selfId)
        throw unprocessable(ORG_ERROR.CYCLE, 'A department cannot be its own parent');
      const parent = await tx.department.findFirst({
        where: { id: parentId, organizationId: actor.organizationId },
      });
      if (!parent)
        throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'The parent department does not exist', {
          field: 'parentId',
        });
      if (selfId) {
        let cursor: string | null = parent.parentId;
        const seen = new Set<string>([parent.id]);
        while (cursor) {
          if (cursor === selfId)
            throw unprocessable(
              ORG_ERROR.CYCLE,
              'The new parent is a descendant of this department',
            );
          if (seen.has(cursor)) break;
          seen.add(cursor);
          cursor =
            (await tx.department.findFirst({ where: { id: cursor }, select: { parentId: true } }))
              ?.parentId ?? null;
        }
      }
    }
    if (managerId) {
      const manager = await tx.membership.findFirst({
        where: { id: managerId, organizationId: actor.organizationId, status: 'active' },
      });
      if (!manager)
        throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'The manager must be an active member', {
          field: 'managerMembershipId',
        });
    }
  }
}
