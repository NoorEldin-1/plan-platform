import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import type { CreateTeamInput, ListQuery, UpdateTeamInput } from '@plan/validation';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize, departmentResource, visibleDepartments } from '../organizations/authz.js';
import {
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

export interface TeamDto {
  id: string;
  name: string;
  departmentId: string | null;
  createdAt: string;
  updatedAt: string;
}

type Row = {
  id: string;
  name: string;
  departmentId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

const toDto = (t: Row): TeamDto => ({
  id: t.id,
  name: t.name,
  departmentId: t.departmentId,
  createdAt: t.createdAt.toISOString(),
  updatedAt: t.updatedAt.toISOString(),
});

const READ = ['team.manage', 'member.read'] as const;

@Injectable()
export class TeamsService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  private tx<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  async list(actor: Actor, query: ListQuery & { departmentId?: string }): Promise<Page<TeamDto>> {
    const visibility = visibleDepartments(actor.principal, READ);
    if (visibility !== 'all' && visibility.departmentIds.length === 0) throw forbidden();
    const cursor = decodeCursor(query.cursor);
    return this.tx(actor, async (tx) => {
      const rows = await tx.team.findMany({
        where: {
          organizationId: actor.organizationId,
          AND: [
            visibility === 'all' ? {} : { departmentId: { in: visibility.departmentIds } },
            query.departmentId ? { departmentId: query.departmentId } : {},
          ],
          ...(query.q ? { name: { contains: query.q, mode: 'insensitive' as const } } : {}),
          ...afterCursor(cursor),
        },
        orderBy: ORDER,
        take: query.limit + 1,
      });
      const page = toPage(rows, query.limit);
      return { items: page.items.map(toDto), nextCursor: page.nextCursor };
    });
  }

  async get(actor: Actor, id: string): Promise<TeamDto> {
    const visibility = visibleDepartments(actor.principal, READ);
    return this.tx(actor, async (tx) => {
      const row = await tx.team.findFirst({ where: { id, organizationId: actor.organizationId } });
      if (!row) throw notFound('Team');
      if (
        visibility !== 'all' &&
        !(row.departmentId && visibility.departmentIds.includes(row.departmentId))
      ) {
        throw forbidden();
      }
      return toDto(row);
    });
  }

  async create(actor: Actor, input: CreateTeamInput): Promise<TeamDto> {
    authorize(
      actor.principal,
      'team.manage',
      departmentResource(actor.organizationId, input.departmentId),
    );
    return this.tx(actor, async (tx) => {
      await this.assertDepartment(tx, actor, input.departmentId);
      const created = await tx.team.create({
        data: {
          organizationId: actor.organizationId,
          name: input.name,
          departmentId: input.departmentId ?? null,
        },
      });
      await recordChange(tx, actor, {
        operation: 'team.create',
        resourceType: 'team',
        resourceId: created.id,
        summary: { after: { name: created.name, departmentId: created.departmentId } },
        eventType: 'team.created',
      });
      return toDto(created);
    });
  }

  async update(actor: Actor, id: string, input: UpdateTeamInput): Promise<TeamDto> {
    return this.tx(actor, async (tx) => {
      const before = await tx.team.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!before) throw notFound('Team');
      authorize(
        actor.principal,
        'team.manage',
        departmentResource(actor.organizationId, before.departmentId),
      );
      if (input.departmentId !== undefined && input.departmentId !== before.departmentId) {
        authorize(
          actor.principal,
          'team.manage',
          departmentResource(actor.organizationId, input.departmentId),
        );
        await this.assertDepartment(tx, actor, input.departmentId);
      }
      const { expectedUpdatedAt, ...changes } = input;
      const result = await tx.team.updateMany({
        where: { id, organizationId: actor.organizationId, updatedAt: new Date(expectedUpdatedAt) },
        data: { ...changes, updatedAt: new Date() },
      });
      if (result.count === 0) throw staleVersion('Team');
      const after = await tx.team.findUniqueOrThrow({ where: { id } });
      await recordChange(tx, actor, {
        operation: 'team.update',
        resourceType: 'team',
        resourceId: id,
        summary: {
          before: { name: before.name, departmentId: before.departmentId },
          after: { name: after.name, departmentId: after.departmentId },
        },
        eventType: 'team.updated',
      });
      return toDto(after);
    });
  }

  async remove(actor: Actor, id: string): Promise<void> {
    await this.tx(actor, async (tx) => {
      const row = await tx.team.findFirst({ where: { id, organizationId: actor.organizationId } });
      if (!row) throw notFound('Team');
      authorize(
        actor.principal,
        'team.manage',
        departmentResource(actor.organizationId, row.departmentId),
      );
      await tx.team.delete({ where: { id } });
      await recordChange(tx, actor, {
        operation: 'team.delete',
        resourceType: 'team',
        resourceId: id,
        summary: { before: { name: row.name, departmentId: row.departmentId } },
        eventType: 'team.deleted',
      });
    });
  }

  private async assertDepartment(
    tx: Tx,
    actor: Actor,
    departmentId: string | null | undefined,
  ): Promise<void> {
    if (!departmentId) return;
    const d = await tx.department.findFirst({
      where: { id: departmentId, organizationId: actor.organizationId },
    });
    if (!d)
      throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'The department does not exist', {
        field: 'departmentId',
      });
  }
}
