import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type Prisma, type PrismaClient, type Tx } from '@plan/database';
import type { ActivityItemDto, ActivityQuery } from '@plan/validation';
import { DB } from '../../database/database.module.js';
import { decodeCursor, encodeCursor } from '../audit/audit.cursor.js';
import { CommentTargets } from '../comments/comment-targets.js';
import type { Actor } from '../organizations/actor.js';
import { notFound } from '../organizations/errors.js';
import { ProjectsService } from '../projects/projects.service.js';

export interface ActivityPage {
  items: ActivityItemDto[];
  nextCursor: string | null;
}

/**
 * Activity feeds, built from the audit log (the same rows that feed the outbox). A row belongs to
 *  - a PROJECT feed when `resource_type = 'project' AND resource_id = <project>` or `summary.projectId = <project>`;
 *  - a RESOURCE feed when `resource_type/resource_id` is the resource, or `summary.targetType/targetId` is.
 * Tasks (2.2) and later modules join the feeds simply by writing audit rows with `summary.projectId` and
 * `summary.targetType/targetId` (see `recordChange`); no registration is needed. Reads are authorized against the
 * project / the comment target of the resource, exactly like the REST reads. Denied attempts never appear.
 */
@Injectable()
export class ActivityService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly projects: ProjectsService,
    private readonly targets: CommentTargets,
  ) {}

  forProject(actor: Actor, projectId: string, query: ActivityQuery): Promise<ActivityPage> {
    return this.page(actor, query, async (tx) => {
      await this.projects.loadReadable(tx, actor, projectId);
      return {
        OR: [
          { resourceType: 'project', resourceId: projectId },
          // project_ref is summary.projectId as a generated uuid column (4.9): a jsonb path filter cannot use an
          // index under RLS, the uuid equality can (audit_logs_project_ref_idx).
          { projectRef: projectId },
        ],
      };
    });
  }

  forResource(
    actor: Actor,
    resourceType: string,
    resourceId: string,
    query: ActivityQuery,
  ): Promise<ActivityPage> {
    return this.page(actor, query, async (tx) => {
      const target = this.targets.get(resourceType);
      const loaded = target ? await target.load(tx, actor.organizationId, resourceId) : null;
      if (!loaded?.canRead({ principal: actor.principal, membershipId: actor.membershipId }))
        throw notFound('Resource');
      return {
        OR: [
          { resourceType, resourceId },
          {
            AND: [
              { summary: { path: ['targetType'], equals: resourceType } },
              { summary: { path: ['targetId'], equals: resourceId } },
            ],
          },
        ],
      };
    });
  }

  private page(
    actor: Actor,
    query: ActivityQuery,
    scope: (tx: Tx) => Promise<Prisma.AuditLogWhereInput>,
  ): Promise<ActivityPage> {
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;
    return withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const where = await scope(tx);
        const rows = await tx.auditLog.findMany({
          where: {
            AND: [
              { organizationId: actor.organizationId, outcome: 'success' },
              where,
              ...(after
                ? [
                    {
                      OR: [
                        { createdAt: { lt: after.createdAt } },
                        { createdAt: after.createdAt, id: { lt: after.id } },
                      ],
                    },
                  ]
                : []),
            ],
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
        });
        const page = rows.slice(0, query.limit);
        const userIds = [...new Set(page.flatMap((r) => (r.actorUserId ? [r.actorUserId] : [])))];
        const people = userIds.length
          ? await tx.membership.findMany({
              where: { organizationId: actor.organizationId, userId: { in: userIds } },
              select: { userId: true, user: { select: { displayName: true } } },
            })
          : [];
        const names = new Map(people.map((p) => [p.userId, p.user.displayName]));
        const last = page[page.length - 1];
        return {
          items: page.map((r): ActivityItemDto => ({
            id: r.id,
            operation: r.operation,
            resourceType: r.resourceType,
            resourceId: r.resourceId,
            actor: r.actorUserId
              ? { userId: r.actorUserId, displayName: names.get(r.actorUserId) ?? '' }
              : null,
            createdAt: r.createdAt.toISOString(),
          })),
          nextCursor: rows.length > query.limit && last ? encodeCursor(last) : null,
        };
      },
      { db: this.db },
    );
  }
}
