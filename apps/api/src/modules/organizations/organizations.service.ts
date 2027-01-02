import { randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient } from '@plan/database';
import { DEFAULT_ROLE_KEYS, DEFAULT_ROLES, explainOwnershipTransfer } from '@plan/permissions';
import type {
  CreateOrganizationInput,
  TransferOwnershipInput,
  UpdateOrganizationInput,
} from '@plan/validation';
import { DB } from '../../database/database.module.js';
import { RealtimeService } from '../../realtime/realtime.service.js';
import type { Actor } from './actor.js';
import { recordChange, recordDenied } from './audit.js';
import {
  conflict,
  delegationDenied,
  notFound,
  ORG_ERROR,
  staleVersion,
  unprocessable,
} from './errors.js';
import { lockOrganization, membershipWithGrants, toSnapshot } from './owner-protection.js';
import { seedBuiltinProcedures } from '../procedures/templates.seed.js';

export interface OrganizationDto {
  id: string;
  name: string;
  slug: string;
  defaultLocale: string;
  timeZone: string;
  status: string;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
}

@Injectable()
export class OrganizationsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly realtime: RealtimeService,
  ) {}

  /**
   * Creates a new organization (tenant) for an owner of the current one. The new organization gets the default
   * roles, a main workspace and a first department; the caller becomes its owner. Everything is written inside the
   * NEW organization's tenant context, so the restricted runtime role and row-level security apply as usual.
   */
  async create(actor: Actor, input: CreateOrganizationInput): Promise<OrganizationDto> {
    const orgId = randomUUID();
    return withTenant(
      orgId,
      actor.userId,
      async (tx) => {
        const org = await tx.organization.create({
          data: {
            id: orgId,
            name: input.name,
            slug: toSlug(input.name),
            ...(input.defaultLocale ? { defaultLocale: input.defaultLocale } : {}),
            ...(input.timeZone ? { timeZone: input.timeZone } : {}),
          },
        });
        const permissionIds = new Map(
          (await tx.permission.findMany({ select: { id: true, key: true } })).map((p) => [
            p.key,
            p.id,
          ]),
        );
        let ownerRoleId = '';
        for (const key of DEFAULT_ROLE_KEYS) {
          const def = DEFAULT_ROLES[key];
          const role = await tx.role.create({
            data: { organizationId: orgId, key, name: def.name, isSystem: true },
          });
          if (key === 'owner') ownerRoleId = role.id;
          await tx.rolePermission.createMany({
            data: def.permissions.flatMap((p) => {
              const permissionId = permissionIds.get(p);
              return permissionId ? [{ organizationId: orgId, roleId: role.id, permissionId }] : [];
            }),
          });
        }
        await tx.workspace.create({ data: { organizationId: orgId, name: 'Main workspace' } });
        await seedBuiltinProcedures(tx, orgId);
        const department = await tx.department.create({
          data: { organizationId: orgId, name: 'Operations' },
        });
        const membership = await tx.membership.create({
          data: { organizationId: orgId, userId: actor.userId, departmentId: department.id },
        });
        await tx.membershipRoleGrant.create({
          data: {
            organizationId: orgId,
            membershipId: membership.id,
            roleId: ownerRoleId,
            scopeType: 'organization',
            scopeId: null,
          },
        });
        await recordChange(
          tx,
          { ...actor, organizationId: orgId, membershipId: membership.id },
          {
            operation: 'organization.create',
            resourceType: 'organization',
            resourceId: orgId,
            summary: { name: org.name, createdFromOrganizationId: actor.organizationId },
            eventType: 'organization.created',
          },
        );
        return toDto(org, 1);
      },
      { db: this.db },
    );
  }

  /** `id` must be the caller's organization; any other id is "not found" (no existence oracle). */
  async get(actor: Actor, id: string): Promise<OrganizationDto> {
    if (id !== actor.organizationId) throw notFound('Organization');
    return withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const org = await tx.organization.findUnique({ where: { id } });
        if (!org) throw notFound('Organization');
        const memberCount = await tx.membership.count({
          where: { organizationId: id, status: 'active' },
        });
        return toDto(org, memberCount);
      },
      { db: this.db },
    );
  }

  async update(actor: Actor, id: string, input: UpdateOrganizationInput): Promise<OrganizationDto> {
    if (id !== actor.organizationId) throw notFound('Organization');
    return withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const before = await tx.organization.findUnique({ where: { id } });
        if (!before) throw notFound('Organization');
        const { expectedUpdatedAt, ...changes } = input;
        const result = await tx.organization.updateMany({
          where: { id, updatedAt: new Date(expectedUpdatedAt) },
          data: { ...changes, updatedAt: new Date() },
        });
        if (result.count === 0) throw staleVersion('Organization');
        const after = await tx.organization.findUniqueOrThrow({ where: { id } });
        await recordChange(tx, actor, {
          operation: 'organization.update',
          resourceType: 'organization',
          resourceId: id,
          summary: {
            before: pick(before, Object.keys(changes)),
            after: pick(after, Object.keys(changes)),
          },
          eventType: 'organization.updated',
        });
        const memberCount = await tx.membership.count({
          where: { organizationId: id, status: 'active' },
        });
        return toDto(after, memberCount);
      },
      { db: this.db },
    );
  }

  /**
   * Owner transfer: the successor must be an active internal member (engine rule); they receive
   * the owner role at organization scope and the actor's owner grants are revoked. The
   * organization keeps an owner at every step (successor first), serialized on the org row.
   */
  async transferOwnership(
    actor: Actor,
    id: string,
    input: TransferOwnershipInput,
  ): Promise<{ ownerMembershipId: string }> {
    if (id !== actor.organizationId) throw notFound('Organization');
    const result = await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        await lockOrganization(tx, id);
        const successorRow = await tx.membership.findFirst({
          where: { id: input.successorMembershipId, organizationId: id },
          include: membershipWithGrants,
        });
        if (!successorRow) throw notFound('Member');
        const decision = explainOwnershipTransfer(actor.principal, toSnapshot(successorRow));
        if (!decision.allowed) {
          return { denied: decision } as const;
        }
        const ownerRole = await tx.role.findFirst({
          where: { organizationId: id, isSystem: true, key: 'owner' },
        });
        if (!ownerRole)
          throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'The owner role is missing');

        let demoteRole = null;
        if (input.demoteToRoleId) {
          demoteRole = await tx.role.findFirst({
            where: { id: input.demoteToRoleId, organizationId: id },
            include: { permissions: { include: { permission: true } } },
          });
          if (!demoteRole) throw notFound('Role');
          if (
            demoteRole.id === ownerRole.id ||
            demoteRole.permissions.some((p) => p.permission.key === 'org.transfer_ownership')
          ) {
            throw unprocessable(
              ORG_ERROR.REFERENCE_INVALID,
              'The role kept by the previous owner must not carry ownership',
            );
          }
        }

        const hasOwnerGrant = await tx.membershipRoleGrant.findFirst({
          where: {
            organizationId: id,
            membershipId: successorRow.id,
            roleId: ownerRole.id,
            scopeType: 'organization',
            revokedAt: null,
          },
        });
        if (!hasOwnerGrant) {
          await tx.membershipRoleGrant.create({
            data: {
              organizationId: id,
              membershipId: successorRow.id,
              roleId: ownerRole.id,
              scopeType: 'organization',
              scopeId: null,
              grantedByMembershipId: actor.membershipId,
            },
          });
        }
        const revoked = await tx.membershipRoleGrant.updateMany({
          where: {
            organizationId: id,
            membershipId: actor.membershipId,
            roleId: ownerRole.id,
            scopeType: 'organization',
            revokedAt: null,
          },
          data: { revokedAt: new Date() },
        });
        if (demoteRole) {
          await tx.membershipRoleGrant.create({
            data: {
              organizationId: id,
              membershipId: actor.membershipId,
              roleId: demoteRole.id,
              scopeType: 'organization',
              scopeId: null,
              grantedByMembershipId: actor.membershipId,
            },
          });
        }
        await recordChange(tx, actor, {
          operation: 'organization.transfer_ownership',
          resourceType: 'organization',
          resourceId: id,
          summary: {
            fromMembershipId: actor.membershipId,
            toMembershipId: successorRow.id,
            previousOwnerGrantsRevoked: revoked.count,
            previousOwnerNowHolds: demoteRole?.key ?? null,
          },
          eventType: 'organization.ownership_transferred',
        });
        return {
          denied: undefined,
          ownerMembershipId: successorRow.id,
          successorUserId: successorRow.userId,
        } as const;
      },
      { db: this.db },
    );
    if (result.denied) {
      await recordDenied(this.db, actor, {
        operation: 'organization.transfer_ownership',
        resourceType: 'organization',
        resourceId: id,
        summary: {
          reason: result.denied.reason,
          successorMembershipId: input.successorMembershipId,
        },
      });
      if (result.denied.reason === 'successor_invalid') {
        throw conflict(ORG_ERROR.SUCCESSOR_INVALID, result.denied.message);
      }
      throw delegationDenied(result.denied.reason, result.denied.message);
    }
    for (const userId of [actor.userId, result.successorUserId])
      this.realtime.revalidateUser(actor.organizationId, userId);
    return { ownerMembershipId: result.ownerMembershipId };
  }
}

function pick(obj: object, keys: string[]): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const k of keys) {
    const v = (obj as Record<string, unknown>)[k];
    out[k] = v instanceof Date ? v.toISOString() : (v as string | number | boolean | null);
  }
  return out;
}

function toDto(
  org: {
    id: string;
    name: string;
    slug: string;
    defaultLocale: string;
    timeZone: string;
    status: string;
    createdAt: Date;
    updatedAt: Date;
  },
  memberCount: number,
): OrganizationDto {
  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    defaultLocale: org.defaultLocale,
    timeZone: org.timeZone,
    status: org.status,
    memberCount,
    createdAt: org.createdAt.toISOString(),
    updatedAt: org.updatedAt.toISOString(),
  };
}

/** URL-safe, globally unique slug (organizations_slug_format): a readable stem plus a random suffix. */
function toSlug(name: string): string {
  const stem = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  const suffix = randomBytes(4).toString('hex');
  return stem ? `${stem}-${suffix}` : `org-${suffix}`;
}
