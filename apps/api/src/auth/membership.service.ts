import { Inject, Injectable } from '@nestjs/common';
import { withTenant, withUser, type PrismaClient } from '@plan/database';
import { withProjectLead, withProjectReviewer } from '@plan/permissions';
import { DB } from '../database/database.module.js';
import { membershipSuspended, notAMember, organizationUnavailable } from './auth.errors.js';
import type { ActiveOrganization, RoleSummary } from './auth.types.js';
import { toPrincipal, type MembershipRecord } from './principal.js';
import { actorFromMembership, type Actor } from '../modules/organizations/actor.js';

export interface MembershipSummary {
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  organizationStatus: 'active' | 'suspended' | 'archived';
  membershipId: string;
  status: 'active' | 'suspended';
  roles: RoleSummary[];
  /** Active members in the organization. */
  memberCount: number;
}

@Injectable()
export class MembershipService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  /**
   * Resolves the acting membership for `userId` in `organizationId`, read under that
   * tenant's RLS context on EVERY request (nothing is cached, so suspension and
   * removal take effect on the next call). Throws 403 for everything but an active
   * membership of an active organization.
   */
  async loadActiveOrganization(
    userId: string,
    organizationId: string,
  ): Promise<ActiveOrganization> {
    const row = await withTenant(
      organizationId,
      userId,
      (tx) =>
        tx.membership.findUnique({
          where: { organizationId_userId: { organizationId, userId } },
          include: {
            organization: true,
            ownedProjects: { where: { deletedAt: null }, select: { id: true } },
            projectMemberships: {
              where: { role: { in: ['manager', 'reviewer'] }, project: { deletedAt: null } },
              select: { projectId: true, role: true },
            },
            grants: {
              where: { revokedAt: null },
              orderBy: { createdAt: 'asc' },
              include: { role: { include: { permissions: { include: { permission: true } } } } },
            },
          },
        }),
      { db: this.db },
    );
    if (!row || row.removedAt) throw notAMember();
    if (row.status !== 'active') throw membershipSuspended();
    if (row.organization.status !== 'active') throw organizationUnavailable();

    const record: MembershipRecord = {
      id: row.id,
      organizationId: row.organizationId,
      userId: row.userId,
      status: row.status,
      grants: row.grants.map((g) => ({
        id: g.id,
        scopeType: g.scopeType,
        scopeId: g.scopeId,
        role: {
          key: g.role.key,
          name: g.role.name,
          isSystem: g.role.isSystem,
          permissions: g.role.permissions.map((rp) => ({ permission: { key: rp.permission.key } })),
        },
      })),
    };
    const projectsAs = (role: string) =>
      row.projectMemberships.filter((m) => m.role === role).map((m) => m.projectId);
    return {
      organizationId: row.organizationId,
      organizationName: row.organization.name,
      organizationSlug: row.organization.slug,
      membershipId: row.id,
      roles: uniqueRoles(row.grants.map((g) => ({ key: g.role.key, name: g.role.name }))),
      principal: withProjectReviewer(
        withProjectLead(toPrincipal(record), [
          ...row.ownedProjects.map((p) => p.id),
          ...projectsAs('manager'),
        ]),
        projectsAs('reviewer'),
      ),
    };
  }

  /**
   * The Actor for `userId` in `organizationId`, built the way `AuthGuard` + `CurrentActor` build it for a request
   * (same membership read, same 403s). For callers that authenticate outside the guard (the MCP server).
   */
  async buildActorForMembership(
    userId: string,
    organizationId: string,
    correlationId?: string,
  ): Promise<Actor> {
    const org = await this.loadActiveOrganization(userId, organizationId);
    return actorFromMembership(userId, org, correlationId);
  }

  /**
   * All organizations the user has a membership in (any status), for the switcher.
   * Step 1 reads the user's own memberships under an identity-only context; step 2
   * reads each organization's display data under that organization's own context.
   */
  async listMemberships(userId: string): Promise<MembershipSummary[]> {
    const own = await withUser(
      userId,
      (tx) =>
        tx.membership.findMany({
          where: { userId, removedAt: null },
          select: { id: true, organizationId: true, status: true },
        }),
      { db: this.db },
    );
    const summaries = await Promise.all(
      own.map((m) =>
        withTenant(
          m.organizationId,
          userId,
          async (tx): Promise<MembershipSummary | undefined> => {
            const org = await tx.organization.findUnique({ where: { id: m.organizationId } });
            if (!org) return undefined;
            const [grants, memberCount] = await Promise.all([
              tx.membershipRoleGrant.findMany({
                where: { membershipId: m.id, revokedAt: null },
                orderBy: { createdAt: 'asc' },
                include: { role: true },
              }),
              tx.membership.count({
                where: { organizationId: m.organizationId, status: 'active' },
              }),
            ]);
            return {
              organizationId: org.id,
              organizationName: org.name,
              organizationSlug: org.slug,
              organizationStatus: org.status,
              membershipId: m.id,
              status: m.status,
              roles: uniqueRoles(grants.map((g) => ({ key: g.role.key, name: g.role.name }))),
              memberCount,
            };
          },
          { db: this.db },
        ),
      ),
    );
    return summaries
      .filter((s): s is MembershipSummary => s !== undefined)
      .sort((a, b) => a.organizationName.localeCompare(b.organizationName));
  }
}

function uniqueRoles(roles: RoleSummary[]): RoleSummary[] {
  const seen = new Set<string>();
  return roles.filter((r) => (seen.has(r.key) ? false : (seen.add(r.key), true)));
}
