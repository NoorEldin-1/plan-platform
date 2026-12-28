import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type Prisma, type PrismaClient, type Tx } from '@plan/database';
import { can, orgResource } from '@plan/permissions';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { authorize } from '../organizations/authz.js';
import { notFound, ORG_ERROR, unprocessable } from '../organizations/errors.js';
import { ProjectsService } from '../projects/index.js';

/** What a person may see: rows of the company plan, and rows of the projects they may read. */
export interface PlanScope {
  projectIds: ReadonlySet<string>;
  where: { OR: ({ projectId: null } | { projectId: { in: string[] } })[] };
}

/**
 * Who may see and change the content plan. Reading needs `social.read`, writing `social.create_content`. A row of a
 * project also needs read access to that project; without it the row is a 404 and counts nowhere.
 */
@Injectable()
export class PlanAccess {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly projects: ProjectsService,
  ) {}

  run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>, timeoutMs?: number): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, {
      db: this.db,
      ...(timeoutMs ? { timeoutMs } : {}),
    });
  }

  canWrite(actor: Actor): boolean {
    return can(actor.principal, 'social.create_content', orgResource(actor.organizationId));
  }

  assertRead(actor: Actor): void {
    authorize(actor.principal, 'social.read', orgResource(actor.organizationId));
  }

  assertWrite(actor: Actor): void {
    this.assertRead(actor);
    authorize(actor.principal, 'social.create_content', orgResource(actor.organizationId));
  }

  async scope(tx: Tx, actor: Actor): Promise<PlanScope> {
    const ids = await this.projects.readableIds(tx, actor);
    return {
      projectIds: new Set(ids),
      where: { OR: [{ projectId: null }, { projectId: { in: ids } }] },
    };
  }

  assertProject(scope: PlanScope, projectId: string | null | undefined): void {
    if (projectId && !scope.projectIds.has(projectId)) throw notFound('Project');
  }

  async assertOwner(tx: Tx, actor: Actor, membershipId: string | null | undefined): Promise<void> {
    if (!membershipId) return;
    const found = await tx.membership.findFirst({
      where: { id: membershipId, organizationId: actor.organizationId, status: 'active' },
      select: { id: true },
    });
    if (!found) {
      throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'The owner is not an active member', {
        field: 'ownerMembershipId',
      });
    }
  }

  async timeZone(tx: Tx, actor: Actor): Promise<string> {
    const org = await tx.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: { timeZone: true },
    });
    return org.timeZone;
  }

  async projectNames(tx: Tx, actor: Actor, ids: (string | null)[]) {
    const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
    if (wanted.length === 0) return new Map<string, { title: string; titleAr: string | null }>();
    const rows = await tx.project.findMany({
      where: { organizationId: actor.organizationId, id: { in: wanted } },
      select: { id: true, title: true, titleAr: true },
    });
    return new Map(rows.map((r) => [r.id, { title: r.title, titleAr: r.titleAr }]));
  }
}

export const dayOf = (date: Date): string => date.toISOString().slice(0, 10);
export const toDay = (day: string): Date => new Date(`${day}T00:00:00Z`);
/** Prisma leaves LIKE wildcards active, so `50%` or `a_b` must be escaped to be found as typed. */
export const contains = (q: string): Prisma.StringFilter => ({
  contains: q.replace(/[\\%_]/g, '\\$&'),
  mode: 'insensitive',
});
