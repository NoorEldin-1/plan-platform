import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { orgResource } from '@plan/permissions';
import { ROLE_KEYS, type ProcedureRoleAssignment, type RoleKey } from '@plan/validation';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { notFound } from '../organizations/errors.js';
import { TemplatesService } from './templates.service.js';

export interface RoleHolder {
  membershipId: string | null;
  teamId: string | null;
}

export interface RoleDefaultDto extends RoleHolder {
  role: RoleKey;
  label: string | null;
}

/**
 * The procedure roles (project owner, tech lead, QA, marketing, management, checklist). The organization keeps a default
 * person or team per role (Settings); a project starts from those defaults and may override them.
 */
@Injectable()
export class RolesService {
  constructor(private readonly templates: TemplatesService) {}

  /** Checks that every member/team belongs to the organization (another tenant's id is "not found"). */
  async assertHolders(
    tx: Tx,
    organizationId: string,
    roles: ProcedureRoleAssignment[],
  ): Promise<void> {
    const memberIds = [...new Set(roles.flatMap((r) => (r.membershipId ? [r.membershipId] : [])))];
    const teamIds = [...new Set(roles.flatMap((r) => (r.teamId ? [r.teamId] : [])))];
    if (memberIds.length) {
      const found = await tx.membership.count({
        where: { organizationId, id: { in: memberIds }, status: 'active' },
      });
      if (found !== memberIds.length) throw notFound('Member');
    }
    if (teamIds.length) {
      const found = await tx.team.count({ where: { organizationId, id: { in: teamIds } } });
      if (found !== teamIds.length) throw notFound('Team');
    }
  }

  async defaultsIn(tx: Tx, organizationId: string): Promise<Record<RoleKey, RoleHolder>> {
    const rows = await tx.orgRoleDefault.findMany({ where: { organizationId } });
    const out = {} as Record<RoleKey, RoleHolder>;
    for (const role of ROLE_KEYS) {
      const r = rows.find((x) => x.role === role);
      out[role] = { membershipId: r?.membershipId ?? null, teamId: r?.teamId ?? null };
    }
    return out;
  }

  /** Organization defaults with the project's overrides applied (an override with neither id clears the role). */
  async resolveForProject(
    tx: Tx,
    organizationId: string,
    overrides: ProcedureRoleAssignment[],
  ): Promise<Record<RoleKey, RoleHolder>> {
    const out = await this.defaultsIn(tx, organizationId);
    for (const o of overrides) {
      out[o.role] = { membershipId: o.membershipId ?? null, teamId: o.teamId ?? null };
    }
    return out;
  }

  private async labels(
    tx: Tx,
    organizationId: string,
    holders: RoleHolder[],
  ): Promise<{ members: Map<string, string>; teams: Map<string, string> }> {
    const memberIds = holders.flatMap((h) => (h.membershipId ? [h.membershipId] : []));
    const teamIds = holders.flatMap((h) => (h.teamId ? [h.teamId] : []));
    const [members, teams] = await Promise.all([
      memberIds.length
        ? tx.membership.findMany({
            where: { organizationId, id: { in: memberIds } },
            select: { id: true, user: { select: { displayName: true } } },
          })
        : [],
      teamIds.length
        ? tx.team.findMany({
            where: { organizationId, id: { in: teamIds } },
            select: { id: true, name: true },
          })
        : [],
    ]);
    return {
      members: new Map(members.map((m) => [m.id, m.user.displayName])),
      teams: new Map(teams.map((t) => [t.id, t.name])),
    };
  }

  async describe(
    tx: Tx,
    organizationId: string,
    holders: Record<RoleKey, RoleHolder>,
  ): Promise<RoleDefaultDto[]> {
    const { members, teams } = await this.labels(tx, organizationId, Object.values(holders));
    return ROLE_KEYS.map((role) => {
      const h = holders[role];
      const label = h.membershipId
        ? (members.get(h.membershipId) ?? null)
        : h.teamId
          ? (teams.get(h.teamId) ?? null)
          : null;
      return { role, ...h, label };
    });
  }

  getDefaults(actor: Actor): Promise<{ roles: RoleDefaultDto[] }> {
    authorize(actor.principal, 'procedure.read', orgResource(actor.organizationId));
    return this.templates.run(actor, async (tx) => ({
      roles: await this.describe(
        tx,
        actor.organizationId,
        await this.defaultsIn(tx, actor.organizationId),
      ),
    }));
  }

  setDefaults(
    actor: Actor,
    roles: ProcedureRoleAssignment[],
  ): Promise<{ roles: RoleDefaultDto[] }> {
    authorize(actor.principal, 'procedure.manage', orgResource(actor.organizationId));
    return this.templates.run(actor, async (tx) => {
      const org = actor.organizationId;
      await this.assertHolders(tx, org, roles);
      for (const r of roles) {
        const data = { membershipId: r.membershipId ?? null, teamId: r.teamId ?? null };
        await tx.orgRoleDefault.upsert({
          where: { organizationId_role: { organizationId: org, role: r.role } },
          create: { organizationId: org, role: r.role, ...data },
          update: data,
        });
      }
      await recordChange(tx, actor, {
        operation: 'procedure.roles.updated',
        resourceType: 'organization',
        resourceId: org,
        summary: {
          roles: roles.map((r) => ({
            role: r.role,
            membershipId: r.membershipId ?? null,
            teamId: r.teamId ?? null,
          })),
        },
      });
      return { roles: await this.describe(tx, org, await this.defaultsIn(tx, org)) };
    });
  }
}
