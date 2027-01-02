import { Inject, Injectable } from '@nestjs/common';
import { Prisma, withTenant, type PrismaClient, type Tx } from '@plan/database';
import {
  explainGrantDelegation,
  isActiveOwner,
  type Decision,
  type GrantOptions,
  type GrantTarget,
  type RoleDefinition,
} from '@plan/permissions';
import type { CreateGrantInput } from '@plan/validation';
import { DB } from '../../database/database.module.js';
import { toRoleDefinition } from '../../auth/principal.js';
import { RealtimeService } from '../../realtime/realtime.service.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange, recordDenied } from '../organizations/audit.js';
import { authorize, departmentResource } from '../organizations/authz.js';
import {
  conflict,
  delegationDenied,
  notFound,
  ORG_ERROR,
  unprocessable,
} from '../organizations/errors.js';
import {
  assertKeepsOwner,
  lockOrganization,
  membershipWithGrants,
  toSnapshot,
} from '../organizations/owner-protection.js';

export interface GrantDto {
  id: string;
  roleId: string;
  roleKey: string;
  roleName: string;
  scopeType: 'organization' | 'workspace' | 'department' | 'project';
  scopeId: string | null;
  grantedByMembershipId: string | null;
  createdAt: string;
}

const roleWithPerms = { permissions: { include: { permission: true } } } as const;

type GrantRow = {
  id: string;
  roleId: string;
  scopeType: string;
  scopeId: string | null;
  grantedByMembershipId: string | null;
  createdAt: Date;
  role: { key: string; name: string };
};

const toDto = (g: GrantRow): GrantDto => ({
  id: g.id,
  roleId: g.roleId,
  roleKey: g.role.key,
  roleName: g.role.name,
  scopeType: g.scopeType as GrantDto['scopeType'],
  scopeId: g.scopeId,
  grantedByMembershipId: g.grantedByMembershipId,
  createdAt: g.createdAt.toISOString(),
});

type DbRole = Parameters<typeof toRoleDefinition>[0];

/**
 * Who may give a role to a member or take it away: organization owners only, whatever permissions another role
 * carries. The one exception is client access to a project, which the project's own people share (`client.manage_access`).
 */
function explainGrant(
  actor: Actor,
  role: RoleDefinition,
  scope: GrantTarget,
  options?: GrantOptions,
): Decision {
  const decision = explainGrantDelegation(actor.principal, role, scope, options);
  if (!decision.allowed || role.isClientRole === true || isActiveOwner(actor.principal))
    return decision;
  return {
    allowed: false,
    reason: 'owner_required',
    message: 'Only an organization owner can give or remove roles.',
  };
}

@Injectable()
export class GrantsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly realtime: RealtimeService,
  ) {}

  private tx<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  async list(actor: Actor, membershipId: string): Promise<GrantDto[]> {
    return this.tx(actor, async (tx) => {
      const m = await this.member(tx, actor, membershipId);
      authorize(
        actor.principal,
        'member.read',
        departmentResource(actor.organizationId, m.departmentId),
      );
      const grants = await tx.membershipRoleGrant.findMany({
        where: { organizationId: actor.organizationId, membershipId, revokedAt: null },
        orderBy: { createdAt: 'asc' },
        include: { role: true },
      });
      return grants.map(toDto);
    });
  }

  async create(actor: Actor, membershipId: string, input: CreateGrantInput): Promise<GrantDto> {
    const outcome = await this.tx(actor, async (tx) => {
      const target = await tx.membership.findFirst({
        where: { id: membershipId, organizationId: actor.organizationId, removedAt: null },
        include: membershipWithGrants,
      });
      if (!target) throw notFound('Member');
      const role = await tx.role.findFirst({
        where: { id: input.roleId, organizationId: actor.organizationId },
        include: roleWithPerms,
      });
      if (!role) throw notFound('Role');

      const scope = await this.resolveScope(tx, actor, input);
      const granteeType = toSnapshot(target).membershipType;
      const decision = explainGrant(actor, toRoleDefinition(role as DbRole), scope, {
        granteeType,
      });
      if (!decision.allowed) return { denied: decision, role } as const;

      let created;
      try {
        created = await tx.membershipRoleGrant.create({
          data: {
            organizationId: actor.organizationId,
            membershipId,
            roleId: role.id,
            scopeType: input.scopeType,
            scopeId: input.scopeType === 'organization' ? null : (input.scopeId ?? null),
            grantedByMembershipId: actor.membershipId,
          },
          include: { role: true },
        });
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
          throw conflict(
            ORG_ERROR.GRANT_EXISTS,
            'The member already holds this role at this scope',
          );
        }
        throw e;
      }
      await recordChange(tx, actor, {
        operation: 'grant.create',
        resourceType: 'membership',
        resourceId: membershipId,
        summary: {
          grantId: created.id,
          role: { id: role.id, key: role.key },
          scopeType: created.scopeType,
          scopeId: created.scopeId,
        },
        eventType: 'member.grant_created',
      });
      return { denied: undefined, grant: toDto(created), userId: target.userId } as const;
    });
    if (outcome.denied) {
      await recordDenied(this.db, actor, {
        operation: 'grant.create',
        resourceType: 'membership',
        resourceId: membershipId,
        summary: {
          reason: outcome.denied.reason,
          role: outcome.role?.key ?? null,
          scopeType: input.scopeType,
          scopeId: input.scopeId ?? null,
        },
      });
      throw delegationDenied(
        outcome.denied.reason,
        'You cannot grant this role at this scope',
        outcome.denied.missingPermissions,
      );
    }
    this.realtime.revalidateUser(actor.organizationId, outcome.userId);
    return outcome.grant;
  }

  async revoke(actor: Actor, membershipId: string, grantId: string): Promise<void> {
    const outcome = await this.tx(actor, async (tx) => {
      await lockOrganization(tx, actor.organizationId);
      const grant = await tx.membershipRoleGrant.findFirst({
        where: { id: grantId, membershipId, organizationId: actor.organizationId, revokedAt: null },
        include: { role: { include: roleWithPerms } },
      });
      if (!grant) throw notFound('Grant');

      const scope: GrantTarget =
        grant.scopeType === 'organization'
          ? {
              organizationId: actor.organizationId,
              scopeType: 'org',
              scopeId: actor.organizationId,
            }
          : grant.scopeType === 'project'
            ? ((await this.projectTarget(tx, actor.organizationId, grant.scopeId as string)) ?? {
                organizationId: actor.organizationId,
                scopeType: 'project',
                scopeId: grant.scopeId as string,
              })
            : {
                organizationId: actor.organizationId,
                scopeType: grant.scopeType as 'workspace' | 'department',
                scopeId: grant.scopeId as string,
              };
      // You can only revoke what you could grant.
      const decision = explainGrant(actor, toRoleDefinition(grant.role as DbRole), scope);
      if (!decision.allowed) return { denied: decision, role: grant.role } as const;

      const holder = await tx.membership.findFirstOrThrow({
        where: { id: membershipId, organizationId: actor.organizationId },
        include: membershipWithGrants,
      });
      await assertKeepsOwner(tx, actor.organizationId, membershipId, {
        grants: toSnapshot(holder).grants.filter((g) => g.id !== grantId),
      });
      await tx.membershipRoleGrant.update({
        where: { id: grantId },
        data: { revokedAt: new Date() },
      });
      await recordChange(tx, actor, {
        operation: 'grant.revoke',
        resourceType: 'membership',
        resourceId: membershipId,
        summary: {
          grantId,
          role: { id: grant.roleId, key: grant.role.key },
          scopeType: grant.scopeType,
          scopeId: grant.scopeId,
        },
        eventType: 'member.grant_revoked',
      });
      return { denied: undefined, userId: holder.userId } as const;
    });
    if (outcome.denied) {
      await recordDenied(this.db, actor, {
        operation: 'grant.revoke',
        resourceType: 'membership',
        resourceId: membershipId,
        summary: { reason: outcome.denied.reason, grantId, role: outcome.role?.key ?? null },
      });
      throw delegationDenied(
        outcome.denied.reason,
        'You cannot revoke this grant',
        outcome.denied.missingPermissions,
      );
    }
    this.realtime.revalidateUser(actor.organizationId, outcome.userId);
  }

  private async member(tx: Tx, actor: Actor, id: string) {
    const m = await tx.membership.findFirst({
      where: { id, organizationId: actor.organizationId, removedAt: null },
    });
    if (!m) throw notFound('Member');
    return m;
  }

  /** A project as a grant target, with its workspace and department as ancestors (for delegation). */
  private async projectTarget(tx: Tx, organizationId: string, projectId: string) {
    const project = await tx.project.findFirst({
      where: { id: projectId, organizationId },
      select: { id: true, workspaceId: true, departmentId: true },
    });
    if (!project) return null;
    const ancestry = [
      ...(project.workspaceId ? [{ type: 'workspace' as const, id: project.workspaceId }] : []),
      ...(project.departmentId ? [{ type: 'department' as const, id: project.departmentId }] : []),
    ];
    return { organizationId, scopeType: 'project' as const, scopeId: project.id, ancestry };
  }

  /** Organization, workspace, department or project scope; the target must exist in this organization. */
  private async resolveScope(tx: Tx, actor: Actor, input: CreateGrantInput): Promise<GrantTarget> {
    const organizationId = actor.organizationId;
    if (input.scopeType === 'organization')
      return { organizationId, scopeType: 'org', scopeId: organizationId };
    const scopeId = input.scopeId as string;
    if (input.scopeType === 'project') {
      const target = await this.projectTarget(tx, organizationId, scopeId);
      if (!target)
        throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'The project does not exist', {
          field: 'scopeId',
        });
      return target;
    }
    const exists =
      input.scopeType === 'workspace'
        ? await tx.workspace.findFirst({ where: { id: scopeId, organizationId } })
        : await tx.department.findFirst({ where: { id: scopeId, organizationId } });
    if (!exists)
      throw unprocessable(ORG_ERROR.REFERENCE_INVALID, `The ${input.scopeType} does not exist`, {
        field: 'scopeId',
      });
    return { organizationId, scopeType: input.scopeType, scopeId };
  }
}

export type { RoleDefinition };
