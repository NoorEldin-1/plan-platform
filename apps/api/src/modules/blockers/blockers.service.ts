import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { can } from '@plan/permissions';
import { DB } from '../../database/database.module.js';
import { NotificationsService } from '../notifications/index.js';
import type { Actor } from '../organizations/actor.js';
import { holdsAnywhere } from '../organizations/authz.js';
import { forbidden, ORG_ERROR, unprocessable } from '../organizations/errors.js';
import { canReadProject, projectResource } from '../projects/index.js';
import type { LoadedTask } from '../tasks/index.js';
import { TaskTransitionsService } from '../tasks/transitions/index.js';
import {
  BLOCKER_IMPACTS,
  BLOCKERS_SCAN_CAP,
  type BlockerDto,
  type BlockerImpact,
  type BlockerPersonDto,
  type BlockersPage,
  type BlockersQuery,
  type FlagBlockerBody,
} from './blockers.schemas.js';

const isImpact = (v: unknown): v is BlockerImpact =>
  typeof v === 'string' && (BLOCKER_IMPACTS as readonly string[]).includes(v);

/**
 * "Flag a blocker". A blocker is the task's own `block` transition, so the permission, the version check, the
 * status history, the audit record and the first notifications (the assignees and the project owner) are the
 * state machine's. This adds the impact and the person who can clear it (kept on the history row), and tells the
 * people the state machine does not: that person, the reviewer and whoever the flagging person reports to.
 *
 * An open blocker is not a row of its own: it is a task that is `blocked` right now, so unblocking the task
 * closes it and the lists can never disagree with the task.
 */
@Injectable()
export class BlockersService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly transitions: TaskTransitionsService,
    private readonly notifications: NotificationsService,
  ) {}

  async flag(actor: Actor, taskId: string, body: FlagBlockerBody): Promise<BlockerDto> {
    await this.transitions.transition(
      actor,
      taskId,
      { to: 'blocked', expectedVersion: body.expectedVersion, reason: body.reason },
      {
        meta: {
          impact: body.impact,
          ...(body.unblockerMembershipId
            ? { unblockerMembershipId: body.unblockerMembershipId }
            : {}),
        },
        afterMove: (tx, ctx) => this.afterFlag(tx, actor, ctx.loaded, ctx.version, body),
      },
    );
    const page = await this.read(actor, { taskIds: [taskId] });
    const found = page.items[0];
    // The task was blocked in this very request and the caller could see it: it is in the list.
    if (!found) throw forbidden();
    return found;
  }

  /** Blocked tasks: the caller's own (`mine`) or those in projects where they may assign work (`team`). */
  async list(actor: Actor, query: BlockersQuery): Promise<BlockersPage> {
    if (query.scope === 'team' && !holdsAnywhere(actor.principal, 'task.assign')) throw forbidden();
    return this.read(actor, { scope: query.scope, limit: query.limit });
  }

  private async afterFlag(
    tx: Tx,
    actor: Actor,
    loaded: LoadedTask,
    version: number,
    body: FlagBlockerBody,
  ): Promise<void> {
    const { task, project } = loaded;
    const unblocker = body.unblockerMembershipId;
    if (unblocker) {
      const person = await tx.membership.findFirst({
        where: { organizationId: actor.organizationId, id: unblocker, status: 'active' },
        select: { id: true },
      });
      const onProject =
        person !== null &&
        (project.ownerMembershipId === unblocker ||
          task.assignees.some((a) => a.membershipId === unblocker) ||
          (await tx.projectMember.count({
            where: {
              organizationId: actor.organizationId,
              projectId: project.id,
              membershipId: unblocker,
            },
          })) > 0);
      if (!onProject)
        throw unprocessable(ORG_ERROR.VALIDATION_FAILED, 'The request is not valid', {
          fields: { unblockerMembershipId: ['must be an active member of this project'] },
        });
    }

    const me = await tx.membership.findFirst({
      where: { organizationId: actor.organizationId, id: actor.membershipId },
      select: { reportsToMembershipId: true },
    });
    const already = new Set<string | null>([
      actor.membershipId,
      project.ownerMembershipId,
      ...task.assignees.map((a) => a.membershipId),
    ]);
    const extra = [unblocker ?? null, me?.reportsToMembershipId ?? null, task.reviewerMembershipId]
      .filter((m): m is string => m !== null && !already.has(m))
      .filter((m, i, all) => all.indexOf(m) === i);
    if (extra.length === 0) return;
    const people = await tx.membership.findMany({
      where: { organizationId: actor.organizationId, id: { in: extra }, status: 'active' },
      select: { userId: true },
    });
    if (people.length === 0) return;
    await this.notifications.notify(
      tx,
      {
        organizationId: actor.organizationId,
        ...(actor.correlationId ? { correlationId: actor.correlationId } : {}),
      },
      {
        eventType: 'task.blocker_flagged',
        recipients: people.map((p) => p.userId),
        title: {
          en: `${task.code} has a ${body.impact} impact blocker`,
          ar: `المهمة ${task.code} لديها عائق بتأثير ${{ low: 'منخفض', medium: 'متوسط', high: 'مرتفع' }[body.impact]}`,
        },
        body: { en: `${task.title}: ${body.reason}`.slice(0, 1500) },
        link: `/tasks/${task.id}`,
        resource: { type: 'task', id: task.id },
        data: {
          taskId: task.id,
          projectId: task.projectId,
          code: task.code,
          impact: body.impact,
          ...(unblocker ? { unblockerMembershipId: unblocker } : {}),
        },
        dedupKey: `blocker:${task.id}:v${version}`,
      },
    );
  }

  private async read(
    actor: Actor,
    q: { scope?: 'mine' | 'team'; limit?: number; taskIds?: string[] },
  ): Promise<BlockersPage> {
    const limit = q.limit ?? 50;
    const { tasks, projects, history, people } = await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const found = await tx.task.findMany({
          where: {
            organizationId: actor.organizationId,
            deletedAt: null,
            status: 'blocked',
            ...(q.taskIds ? { id: { in: q.taskIds } } : {}),
            ...(q.scope === 'mine'
              ? { assignees: { some: { membershipId: actor.membershipId } } }
              : {}),
          },
          orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
          take: BLOCKERS_SCAN_CAP + 1,
          include: { assignees: { select: { membershipId: true } } },
        });
        const projectIds = [...new Set(found.map((t) => t.projectId))];
        const list = await tx.project.findMany({
          where: { organizationId: actor.organizationId, id: { in: projectIds } },
          select: {
            id: true,
            organizationId: true,
            workspaceId: true,
            departmentId: true,
            ownerMembershipId: true,
            visibility: true,
            deletedAt: true,
            code: true,
            title: true,
            titleAr: true,
            members: { where: { membershipId: actor.membershipId }, select: { id: true } },
          },
        });
        const rows = await tx.taskStatusHistory.findMany({
          where: {
            organizationId: actor.organizationId,
            taskId: { in: found.map((t) => t.id) },
            toStatus: 'blocked',
          },
          orderBy: { seq: 'desc' },
          distinct: ['taskId'],
        });
        const ids = new Set<string>();
        for (const t of found) t.assignees.forEach((a) => ids.add(a.membershipId));
        for (const h of rows) {
          if (h.actorMembershipId) ids.add(h.actorMembershipId);
          const u = (h.meta as Record<string, unknown> | null)?.unblockerMembershipId;
          if (typeof u === 'string') ids.add(u);
        }
        const members = await tx.membership.findMany({
          where: { organizationId: actor.organizationId, id: { in: [...ids] } },
          select: { id: true, user: { select: { displayName: true } } },
        });
        return {
          tasks: found,
          projects: new Map(list.map((p) => [p.id, p])),
          history: new Map(rows.map((h) => [h.taskId, h])),
          people: new Map(members.map((m) => [m.id, m.user.displayName])),
        };
      },
      { db: this.db },
    );

    const person = (id: string | null | undefined): BlockerPersonDto | null =>
      id && people.has(id) ? { membershipId: id, displayName: people.get(id) ?? '' } : null;
    const items: BlockerDto[] = [];
    let truncated = tasks.length > BLOCKERS_SCAN_CAP;
    for (const t of tasks.slice(0, BLOCKERS_SCAN_CAP)) {
      const p = projects.get(t.projectId);
      if (!p) continue;
      if (!canReadProject(actor.principal, p, p.members.length > 0)) continue;
      const resource = projectResource(p);
      if (!can(actor.principal, 'task.read', resource)) continue;
      if (q.scope === 'team' && !can(actor.principal, 'task.assign', resource)) continue;
      if (items.length === limit) {
        truncated = true;
        break;
      }
      const h = history.get(t.id);
      const meta = (h?.meta ?? {}) as Record<string, unknown>;
      const unblocker =
        typeof meta.unblockerMembershipId === 'string' ? meta.unblockerMembershipId : null;
      items.push({
        taskId: t.id,
        taskCode: t.code,
        taskTitle: t.title,
        taskVersion: t.version,
        project: { id: p.id, code: p.code, title: p.title, titleAr: p.titleAr },
        reason: h?.reason ?? null,
        impact: isImpact(meta.impact) ? meta.impact : null,
        flaggedAt: h ? h.createdAt.toISOString() : null,
        flaggedBy: person(h?.actorMembershipId),
        unblocker: person(unblocker),
        assignees: t.assignees
          .map((a) => person(a.membershipId))
          .filter((x): x is BlockerPersonDto => x !== null),
      });
    }
    return { items, truncated };
  }
}
