import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import {
  explainRoleDefinition,
  isPermission,
  PERMISSION_DEFINITIONS,
  PERMISSIONS,
  type Permission,
} from '@plan/permissions';
import type { CreateRoleInput, UpdateRoleInput } from '@plan/validation';
import { DB } from '../../database/database.module.js';
import { RealtimeService } from '../../realtime/realtime.service.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange, recordDenied } from '../organizations/audit.js';
import {
  conflict,
  delegationDenied,
  lastOwner,
  notFound,
  ORG_ERROR,
  staleVersion,
  unprocessable,
} from '../organizations/errors.js';
import { activeOwnerCount, lockOrganization } from '../organizations/owner-protection.js';

export interface RoleDto {
  id: string;
  key: string;
  name: string;
  isSystem: boolean;
  permissions: string[];
  memberCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PermissionDto {
  key: string;
  description: string;
  audience: string;
  narrowestScope: string;
}

type RoleRow = {
  id: string;
  key: string;
  name: string;
  isSystem: boolean;
  createdAt: Date;
  updatedAt: Date;
  permissions: { permission: { key: string } }[];
  _count?: { grants: number };
};

const include = {
  permissions: { include: { permission: true } },
  _count: { select: { grants: { where: { revokedAt: null } } } },
} as const;

const toDto = (r: RoleRow): RoleDto => ({
  id: r.id,
  key: r.key,
  name: r.name,
  isSystem: r.isSystem,
  permissions: r.permissions.map((p) => p.permission.key).sort(),
  memberCount: r._count?.grants ?? 0,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

const slug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'role';

@Injectable()
export class RolesService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly realtime: RealtimeService,
  ) {}

  private tx<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  /** The permission catalog (global, static): what a role editor can offer. */
  catalog(): PermissionDto[] {
    return PERMISSIONS.map((key) => ({
      key,
      description: PERMISSION_DEFINITIONS[key].description,
      audience: PERMISSION_DEFINITIONS[key].audience,
      narrowestScope: PERMISSION_DEFINITIONS[key].narrowestScope,
    }));
  }

  list(actor: Actor): Promise<RoleDto[]> {
    return this.tx(actor, async (tx) => {
      const rows = await tx.role.findMany({
        where: { organizationId: actor.organizationId },
        orderBy: [{ isSystem: 'desc' }, { name: 'asc' }, { id: 'asc' }],
        include,
      });
      return rows.map(toDto);
    });
  }

  get(actor: Actor, id: string): Promise<RoleDto> {
    return this.tx(actor, async (tx) => {
      const row = await tx.role.findFirst({
        where: { id, organizationId: actor.organizationId },
        include,
      });
      if (!row) throw notFound('Role');
      return toDto(row);
    });
  }

  async create(actor: Actor, input: CreateRoleInput): Promise<RoleDto> {
    const permissions = this.validPermissions(input.permissions);
    const decision = explainRoleDefinition(actor.principal, { permissions });
    if (!decision.allowed) {
      await recordDenied(this.db, actor, {
        operation: 'role.create',
        resourceType: 'role',
        resourceId: null,
        summary: { reason: decision.reason, permissions },
      });
      throw delegationDenied(
        decision.reason,
        'You cannot define a role with permissions you do not hold',
        decision.missingPermissions,
      );
    }
    return this.tx(actor, async (tx) => {
      const role = await tx.role.create({
        data: {
          organizationId: actor.organizationId,
          key: `custom_${slug(input.name)}_${randomBytes(3).toString('hex')}`,
          name: input.name,
          isSystem: false,
        },
      });
      await this.writePermissions(tx, actor.organizationId, role.id, permissions);
      await recordChange(tx, actor, {
        operation: 'role.create',
        resourceType: 'role',
        resourceId: role.id,
        summary: { after: { name: role.name, key: role.key, permissions } },
        eventType: 'role.created',
      });
      return toDto(await tx.role.findUniqueOrThrow({ where: { id: role.id }, include }));
    });
  }

  async update(actor: Actor, id: string, input: UpdateRoleInput): Promise<RoleDto> {
    const next = input.permissions ? this.validPermissions(input.permissions) : undefined;
    const outcome = await this.tx(actor, async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const before = await tx.role.findFirst({
        where: { id, organizationId: actor.organizationId },
        include,
      });
      if (!before) throw notFound('Role');
      if (before.isSystem)
        throw conflict(ORG_ERROR.SYSTEM_ROLE_IMMUTABLE, 'System roles cannot be changed');

      // The actor must hold everything the role has now and everything it will have:
      // editing can neither escalate nor be used to strip a more powerful role.
      const current = before.permissions.map((p) => p.permission.key);
      for (const set of next ? [current, next] : [current]) {
        const d = explainRoleDefinition(actor.principal, { permissions: set });
        if (!d.allowed) return { denied: d } as const;
      }

      const ownersBefore = await activeOwnerCount(tx, actor.organizationId);
      const result = await tx.role.updateMany({
        where: {
          id,
          organizationId: actor.organizationId,
          updatedAt: new Date(input.expectedUpdatedAt),
        },
        data: { ...(input.name !== undefined ? { name: input.name } : {}), updatedAt: new Date() },
      });
      if (result.count === 0) throw staleVersion('Role');
      if (next) await this.writePermissions(tx, actor.organizationId, id, next);
      if (ownersBefore > 0 && (await activeOwnerCount(tx, actor.organizationId)) === 0)
        throw lastOwner();

      const after = await tx.role.findUniqueOrThrow({ where: { id }, include });
      await recordChange(tx, actor, {
        operation: 'role.update',
        resourceType: 'role',
        resourceId: id,
        summary: {
          before: { name: before.name, permissions: current.sort() },
          after: {
            name: after.name,
            permissions: after.permissions.map((p) => p.permission.key).sort(),
          },
        },
        eventType: 'role.updated',
      });
      return { denied: undefined, role: toDto(after) } as const;
    });
    if (outcome.denied) {
      await recordDenied(this.db, actor, {
        operation: 'role.update',
        resourceType: 'role',
        resourceId: id,
        summary: { reason: outcome.denied.reason },
      });
      throw delegationDenied(
        outcome.denied.reason,
        'You cannot edit a role with permissions you do not hold',
        outcome.denied.missingPermissions,
      );
    }
    if (next) this.realtime.revalidateOrganization(actor.organizationId);
    return outcome.role as RoleDto;
  }

  async remove(actor: Actor, id: string): Promise<void> {
    const outcome = await this.tx(actor, async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const role = await tx.role.findFirst({
        where: { id, organizationId: actor.organizationId },
        include,
      });
      if (!role) throw notFound('Role');
      if (role.isSystem)
        throw conflict(ORG_ERROR.SYSTEM_ROLE_IMMUTABLE, 'System roles cannot be deleted');
      const d = explainRoleDefinition(actor.principal, {
        permissions: role.permissions.map((p) => p.permission.key),
      });
      if (!d.allowed) return { denied: d } as const;

      const [liveGrants, pendingInvites] = await Promise.all([
        tx.membershipRoleGrant.count({ where: { roleId: id, revokedAt: null } }),
        tx.invitation.count({
          where: { roleId: id, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
        }),
      ]);
      if (liveGrants + pendingInvites > 0) {
        throw conflict(
          ORG_ERROR.ROLE_IN_USE,
          'The role is still granted to members or used by pending invitations',
          {
            grants: liveGrants,
            invitations: pendingInvites,
          },
        );
      }
      // History rows (revoked grants, settled invitations) reference the role; the audit log keeps the record.
      await tx.membershipRoleGrant.deleteMany({ where: { roleId: id } });
      await tx.invitation.deleteMany({ where: { roleId: id } });
      await tx.role.delete({ where: { id } });
      await recordChange(tx, actor, {
        operation: 'role.delete',
        resourceType: 'role',
        resourceId: id,
        summary: {
          before: {
            name: role.name,
            key: role.key,
            permissions: role.permissions.map((p) => p.permission.key).sort(),
          },
        },
        eventType: 'role.deleted',
      });
      return { denied: undefined } as const;
    });
    if (outcome.denied) {
      await recordDenied(this.db, actor, {
        operation: 'role.delete',
        resourceType: 'role',
        resourceId: id,
        summary: { reason: outcome.denied.reason },
      });
      throw delegationDenied(
        outcome.denied.reason,
        'You cannot delete a role with permissions you do not hold',
        outcome.denied.missingPermissions,
      );
    }
  }

  private validPermissions(keys: string[]): Permission[] {
    const unknown = keys.filter((k) => !isPermission(k));
    if (unknown.length) {
      throw unprocessable(ORG_ERROR.UNKNOWN_PERMISSION, 'Unknown permission keys', {
        permissions: unknown,
      });
    }
    return keys as Permission[];
  }

  private async writePermissions(
    tx: Tx,
    organizationId: string,
    roleId: string,
    keys: readonly string[],
  ): Promise<void> {
    const rows = await tx.permission.findMany({ where: { key: { in: [...keys] } } });
    if (rows.length !== keys.length) {
      throw unprocessable(ORG_ERROR.UNKNOWN_PERMISSION, 'Some permissions are not installed', {
        permissions: keys.filter((k) => !rows.some((r) => r.key === k)),
      });
    }
    await tx.rolePermission.deleteMany({ where: { organizationId, roleId } });
    await tx.rolePermission.createMany({
      data: rows.map((p) => ({ organizationId, roleId, permissionId: p.id })),
    });
  }
}
