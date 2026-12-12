import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { notFound, staleVersion } from '../organizations/errors.js';
import { ProjectsService, projectResource } from '../projects/index.js';
import type { ProjectDetailRow } from '../projects/projects.service.js';
import { TasksService } from '../tasks/index.js';
import {
  livePoints,
  toSprintDto,
  type SprintDetailDto,
  type SprintDto,
  type SprintMoveEventDto,
  type SprintRow,
  type SprintTaskDto,
} from './sprints.dto.js';
import {
  alreadyActive,
  anchorInvalid,
  badCloseTarget,
  datesOverlap,
  invalidDates,
  nameTaken,
  notActive,
  notPlanned,
  referenceInvalid,
  sprintClosed,
  sprintGuardViolation,
  taskNotPlannable,
} from './sprints.errors.js';
import { MAX_RANK_LENGTH, rankBetween, spreadRanks } from './sprints.rank.js';
import {
  isPlannable,
  planClose,
  rangesOverlap,
  validDateRange,
  type CloseTask,
} from './sprints.rules.js';
import type {
  CloseSprintBody,
  CreateSprintBody,
  MoveTaskBody,
  StartSprintBody,
  UpdateSprintBody,
} from './sprints.schemas.js';

const asDate = (s: string): Date => new Date(`${s}T00:00:00Z`);
const dayOf = (d: Date): string => d.toISOString().slice(0, 10);

/** A task of a container, read under row lock. */
interface LockedTask {
  id: string;
  version: number;
  rank: string | null;
  status: string;
  storyPoints: number | null;
  createdAt: Date;
}

/**
 * Sprints and the ordered backlog (task 2.6). Everything that orders or moves tasks of a project runs under one
 * per-project advisory lock, so reorders and sprint closes never interleave; task rows are only ever written
 * through `TasksService.updateVersioned` (optimistic concurrency + the task triggers).
 *
 * Containers: the backlog (`sprint_id IS NULL`) and each sprint. Rank is unique inside a container.
 * Permissions: reading needs `task.read`; planning (create/start/close sprints, moving and ordering) needs
 * `task.assign` on the project, like the reference design; story points need `task.update` on the task.
 */
@Injectable()
export class SprintsService {
  constructor(
    private readonly tasks: TasksService,
    private readonly projects: ProjectsService,
  ) {}

  /** Tenant transaction; database guards that race the API's own checks become the same API errors. */
  private async run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.tasks.run(actor, fn);
    } catch (e) {
      const kind = sprintGuardViolation(e);
      if (kind === 'closed') throw sprintClosed();
      if (kind === 'active_taken') throw alreadyActive('another sprint');
      if (kind === 'name_taken') throw nameTaken('that name');
      throw e;
    }
  }

  private async lockPlanning(tx: Tx, projectId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan:planning:${projectId}`}, 0))`;
  }

  private async readable(tx: Tx, actor: Actor, projectId: string): Promise<ProjectDetailRow> {
    const project = await this.projects.loadReadable(tx, actor, projectId);
    authorize(actor.principal, 'task.read', projectResource(project));
    return project;
  }

  private writable(tx: Tx, actor: Actor, projectId: string): Promise<ProjectDetailRow> {
    return this.projects.loadWritable(tx, actor, projectId, 'task.assign');
  }

  private async sprintRow(tx: Tx, actor: Actor, id: string): Promise<SprintRow> {
    const row = await tx.sprint.findFirst({ where: { id, organizationId: actor.organizationId } });
    if (!row) throw notFound('Sprint');
    return row as SprintRow;
  }

  private async statsByProject(tx: Tx, actor: Actor, projectId: string) {
    const rows = await tx.task.findMany({
      where: {
        organizationId: actor.organizationId,
        projectId,
        deletedAt: null,
        sprintId: { not: null },
      },
      select: { sprintId: true, status: true, storyPoints: true },
    });
    const by = new Map<string, { status: string; storyPoints: number | null }[]>();
    for (const r of rows) {
      const list = by.get(r.sprintId as string) ?? [];
      list.push(r);
      by.set(r.sprintId as string, list);
    }
    return by;
  }

  // ---- reads ---------------------------------------------------------------------------------------

  async list(actor: Actor, projectId: string): Promise<{ items: SprintDto[]; canPlan: boolean }> {
    return this.run(actor, async (tx) => {
      const project = await this.readable(tx, actor, projectId);
      const [rows, by] = await Promise.all([
        tx.sprint.findMany({
          where: { organizationId: actor.organizationId, projectId },
          orderBy: [{ startDate: 'desc' }, { id: 'asc' }],
        }),
        this.statsByProject(tx, actor, projectId),
      ]);
      const ro = project.status === 'archived';
      return {
        items: rows.map((r) => toSprintDto(r as SprintRow, by.get(r.id) ?? [], ro)),
        canPlan: this.canPlan(actor, project),
      };
    });
  }

  private canPlan(actor: Actor, project: ProjectDetailRow): boolean {
    try {
      authorize(actor.principal, 'task.assign', projectResource(project));
      return project.status !== 'archived';
    } catch {
      return false;
    }
  }

  async get(actor: Actor, id: string): Promise<SprintDetailDto> {
    return this.run(actor, async (tx) => {
      const row = await this.sprintRow(tx, actor, id);
      const project = await this.readable(tx, actor, row.projectId);
      return this.detail(tx, actor, row, project.status === 'archived');
    });
  }

  private async detail(
    tx: Tx,
    actor: Actor,
    row: SprintRow,
    projectReadOnly: boolean,
  ): Promise<SprintDetailDto> {
    const tasks = await this.containerTasks(tx, actor, row.projectId, row.id, false);
    const events = await tx.sprintTaskEvent.findMany({
      where: {
        organizationId: actor.organizationId,
        OR: [{ closingSprintId: row.id }, { fromSprintId: row.id }, { toSprintId: row.id }],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 500,
    });
    const codes = await tx.task.findMany({
      where: { organizationId: actor.organizationId, id: { in: events.map((e) => e.taskId) } },
      select: { id: true, code: true },
    });
    const codeOf = new Map(codes.map((c) => [c.id, c.code]));
    const history: SprintMoveEventDto[] = events.map((e) => ({
      id: e.id,
      taskId: e.taskId,
      taskCode: codeOf.get(e.taskId) ?? null,
      fromSprintId: e.fromSprintId,
      toSprintId: e.toSprintId,
      reason: e.reason,
      closingSprintId: e.closingSprintId,
      actorMembershipId: e.actorMembershipId,
      createdAt: e.createdAt.toISOString(),
    }));
    return { ...toSprintDto(row, tasks, projectReadOnly), tasks, history };
  }

  /** Tasks of a container (a sprint id, or null = backlog) in rank order. */
  private async containerTasks(
    tx: Tx,
    actor: Actor,
    projectId: string,
    sprintId: string | null,
    openOnly: boolean,
  ): Promise<SprintTaskDto[]> {
    const rows = await tx.task.findMany({
      where: {
        organizationId: actor.organizationId,
        projectId,
        deletedAt: null,
        sprintId,
        ...(openOnly ? { status: { notIn: ['completed', 'cancelled'] } } : {}),
      },
      orderBy: [
        { backlogRank: { sort: 'asc', nulls: 'last' } },
        { createdAt: 'asc' },
        { id: 'asc' },
      ],
      include: { assignees: true },
    });
    const people = await tx.membership.findMany({
      where: {
        organizationId: actor.organizationId,
        id: { in: rows.flatMap((r) => r.assignees.map((a) => a.membershipId)) },
      },
      select: { id: true, user: { select: { displayName: true } } },
    });
    const name = new Map(people.map((p) => [p.id, p.user.displayName]));
    return rows.map((r, i) => ({
      id: r.id,
      code: r.code,
      title: r.title,
      status: r.status,
      priority: r.priority,
      storyPoints: r.storyPoints,
      rank: r.backlogRank,
      version: r.version,
      position: i + 1,
      dueDate: r.dueDate ? dayOf(r.dueDate) : null,
      assignees: r.assignees.map((a) => ({
        membershipId: a.membershipId,
        displayName: name.get(a.membershipId) ?? '',
      })),
    }));
  }

  async backlog(actor: Actor, projectId: string) {
    return this.run(actor, async (tx) => {
      const project = await this.readable(tx, actor, projectId);
      const items = await this.containerTasks(tx, actor, projectId, null, true);
      return {
        items,
        totals: {
          count: items.length,
          points: items.reduce((a, t) => a + (t.storyPoints ?? 0), 0),
        },
        canPlan: this.canPlan(actor, project),
        readOnly: project.status === 'archived',
      };
    });
  }

  // ---- sprint life cycle ---------------------------------------------------------------------------

  /** 409 when the range overlaps another sprint that is not closed (closed sprints are history). */
  private async assertNoOverlap(
    tx: Tx,
    actor: Actor,
    projectId: string,
    range: { start: string; end: string },
    exceptId?: string,
  ): Promise<void> {
    const others = await tx.sprint.findMany({
      where: {
        organizationId: actor.organizationId,
        projectId,
        status: { not: 'closed' },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { name: true, startDate: true, endDate: true },
    });
    for (const o of others) {
      if (rangesOverlap(range, { start: dayOf(o.startDate), end: dayOf(o.endDate) })) {
        throw datesOverlap(o.name);
      }
    }
  }

  async create(actor: Actor, projectId: string, body: CreateSprintBody): Promise<SprintDetailDto> {
    if (!validDateRange({ start: body.startDate, end: body.endDate })) throw invalidDates();
    return this.run(actor, async (tx) => {
      await this.writable(tx, actor, projectId);
      await this.lockPlanning(tx, projectId);
      const dup = await tx.sprint.findFirst({
        where: { organizationId: actor.organizationId, projectId, name: body.name },
        select: { id: true },
      });
      if (dup) throw nameTaken(body.name);
      await this.assertNoOverlap(tx, actor, projectId, {
        start: body.startDate,
        end: body.endDate,
      });
      const row = await tx.sprint.create({
        data: {
          organizationId: actor.organizationId,
          projectId,
          name: body.name,
          goal: body.goal ?? null,
          startDate: asDate(body.startDate),
          endDate: asDate(body.endDate),
          createdByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'sprint.create',
        resourceType: 'sprint',
        resourceId: row.id,
        summary: { projectId, name: body.name, startDate: body.startDate, endDate: body.endDate },
      });
      return this.detail(tx, actor, row as SprintRow, false);
    });
  }

  async update(actor: Actor, id: string, body: UpdateSprintBody): Promise<SprintDetailDto> {
    return this.run(actor, async (tx) => {
      const current = await this.sprintRow(tx, actor, id);
      await this.writable(tx, actor, current.projectId);
      await this.lockPlanning(tx, current.projectId);
      const fresh = await this.sprintRow(tx, actor, id);
      if (fresh.status === 'closed') throw sprintClosed();
      if (fresh.version !== body.expectedVersion) throw staleVersion('Sprint');
      const start = body.startDate ?? dayOf(fresh.startDate);
      const end = body.endDate ?? dayOf(fresh.endDate);
      if (!validDateRange({ start, end })) throw invalidDates();
      if (body.startDate !== undefined || body.endDate !== undefined) {
        await this.assertNoOverlap(tx, actor, fresh.projectId, { start, end }, id);
      }
      if (body.name !== undefined && body.name !== fresh.name) {
        const dup = await tx.sprint.findFirst({
          where: {
            organizationId: actor.organizationId,
            projectId: fresh.projectId,
            name: body.name,
            id: { not: id },
          },
          select: { id: true },
        });
        if (dup) throw nameTaken(body.name);
      }
      const res = await tx.sprint.updateMany({
        where: { id, organizationId: actor.organizationId, version: body.expectedVersion },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.goal !== undefined ? { goal: body.goal } : {}),
          ...(body.startDate !== undefined ? { startDate: asDate(body.startDate) } : {}),
          ...(body.endDate !== undefined ? { endDate: asDate(body.endDate) } : {}),
        },
      });
      if (res.count !== 1) throw staleVersion('Sprint');
      await recordChange(tx, actor, {
        operation: 'sprint.update',
        resourceType: 'sprint',
        resourceId: id,
        summary: {
          projectId: fresh.projectId,
          changed: Object.keys(body).filter((k) => k !== 'expectedVersion'),
        },
      });
      return this.detail(tx, actor, await this.sprintRow(tx, actor, id), false);
    });
  }

  async start(actor: Actor, id: string, body: StartSprintBody): Promise<SprintDetailDto> {
    return this.run(actor, async (tx) => {
      const current = await this.sprintRow(tx, actor, id);
      await this.writable(tx, actor, current.projectId);
      await this.lockPlanning(tx, current.projectId);
      const fresh = await this.sprintRow(tx, actor, id);
      if (fresh.version !== body.expectedVersion) throw staleVersion('Sprint');
      if (fresh.status !== 'planned') throw notPlanned();
      const active = await tx.sprint.findFirst({
        where: {
          organizationId: actor.organizationId,
          projectId: fresh.projectId,
          status: 'active',
        },
        select: { name: true },
      });
      if (active) throw alreadyActive(active.name);
      const res = await tx.sprint.updateMany({
        where: { id, organizationId: actor.organizationId, version: body.expectedVersion },
        data: { status: 'active', startedAt: new Date() },
      });
      if (res.count !== 1) throw staleVersion('Sprint');
      await recordChange(tx, actor, {
        operation: 'sprint.start',
        resourceType: 'sprint',
        resourceId: id,
        summary: { projectId: fresh.projectId, name: fresh.name },
        eventType: 'sprint.started',
      });
      return this.detail(tx, actor, await this.sprintRow(tx, actor, id), false);
    });
  }

  /**
   * Closes an active sprint. ONE transaction: finished work stays, unfinished work moves to the chosen sprint or
   * the backlog (appended in its current order), every move is recorded, the sprint is stamped closed with its
   * points snapshot. Anything failing rolls the whole close back.
   */
  async close(actor: Actor, id: string, body: CloseSprintBody): Promise<SprintDetailDto> {
    return this.run(actor, async (tx) => {
      const current = await this.sprintRow(tx, actor, id);
      await this.writable(tx, actor, current.projectId);
      await this.lockPlanning(tx, current.projectId);
      const sprint = await this.sprintRow(tx, actor, id);
      if (sprint.version !== body.expectedVersion) throw staleVersion('Sprint');
      if (sprint.status !== 'active') throw notActive();

      const targetId = body.moveTo.type === 'sprint' ? body.moveTo.sprintId : null;
      if (targetId !== null) {
        if (targetId === id) throw badCloseTarget('The sprint cannot be moved into itself');
        const target = await tx.sprint.findFirst({
          where: {
            id: targetId,
            organizationId: actor.organizationId,
            projectId: sprint.projectId,
          },
        });
        if (!target) throw badCloseTarget('The target sprint does not exist in this project');
        if (target.status === 'closed') throw badCloseTarget('The target sprint is already closed');
      }

      const locked = await this.lockContainer(tx, actor, sprint.projectId, id);
      const plan = planClose(
        locked.map((t): CloseTask => ({
          id: t.id,
          status: t.status,
          storyPoints: t.storyPoints,
          rank: t.rank,
          createdAt: t.createdAt.toISOString(),
        })),
      );
      const byId = new Map(locked.map((t) => [t.id, t]));

      if (plan.carried.length > 0) {
        const targetItems = await this.lockContainer(tx, actor, sprint.projectId, targetId);
        const lastRank = [...targetItems].reverse().find((t) => t.rank !== null)?.rank ?? null;
        const suffixes = spreadRanks(plan.carried.length);
        const ranks = plan.carried.map((_, i) => `${lastRank ?? ''}${suffixes[i]}`);
        for (const [i, taskId] of plan.carried.entries()) {
          const t = byId.get(taskId) as LockedTask;
          await this.tasks.updateVersioned(tx, actor, taskId, t.version, {
            sprintId: targetId,
            backlogRank: ranks[i] as string,
          });
          await tx.sprintTaskEvent.create({
            data: {
              organizationId: actor.organizationId,
              projectId: sprint.projectId,
              taskId,
              fromSprintId: id,
              toSprintId: targetId,
              reason: targetId ? 'carried_over' : 'returned_to_backlog',
              closingSprintId: id,
              actorMembershipId: actor.membershipId,
            },
          });
        }
        if (ranks.some((r) => r.length > MAX_RANK_LENGTH)) {
          await this.rebalance(tx, actor, sprint.projectId, targetId);
        }
      }

      const res = await tx.sprint.updateMany({
        where: {
          id,
          organizationId: actor.organizationId,
          version: body.expectedVersion,
          status: 'active',
        },
        data: {
          status: 'closed',
          closedAt: new Date(),
          closedByMembershipId: actor.membershipId,
          closeTargetSprintId: targetId,
          carriedCount: plan.carried.length,
          pointsPlanned: plan.pointsPlanned,
          pointsCompleted: plan.pointsCompleted,
        },
      });
      if (res.count !== 1) throw staleVersion('Sprint');
      await recordChange(tx, actor, {
        operation: 'sprint.close',
        resourceType: 'sprint',
        resourceId: id,
        summary: {
          projectId: sprint.projectId,
          name: sprint.name,
          moveTo: targetId ? { type: 'sprint', sprintId: targetId } : { type: 'backlog' },
          finished: plan.finished.length,
          carried: plan.carried.length,
          carriedTaskIds: plan.carried,
          pointsPlanned: plan.pointsPlanned,
          pointsCompleted: plan.pointsCompleted,
        },
        eventType: 'sprint.closed',
      });
      return this.detail(tx, actor, await this.sprintRow(tx, actor, id), false);
    });
  }

  // ---- ordering ------------------------------------------------------------------------------------

  /** Rows of a container under FOR UPDATE, in rank order (unranked last). The caller holds the planning lock. */
  private async lockContainer(
    tx: Tx,
    actor: Actor,
    projectId: string,
    sprintId: string | null,
  ): Promise<LockedTask[]> {
    const rows = await tx.$queryRaw<
      {
        id: string;
        version: number;
        rank: string | null;
        status: string;
        story_points: number | null;
        created_at: Date;
      }[]
    >`SELECT "id", "version", "backlog_rank" AS "rank", "status"::text AS "status", "story_points", "created_at"
        FROM "tasks"
       WHERE "organization_id" = ${actor.organizationId}::uuid
         AND "project_id" = ${projectId}::uuid
         AND "deleted_at" IS NULL
         AND "sprint_id" IS NOT DISTINCT FROM ${sprintId}::uuid
       ORDER BY "backlog_rank" ASC NULLS LAST, "created_at" ASC, "id" ASC
         FOR UPDATE`;
    return rows.map((r) => ({
      id: r.id,
      version: r.version,
      rank: r.rank,
      status: r.status,
      storyPoints: r.story_points,
      createdAt: r.created_at,
    }));
  }

  /**
   * Re-spreads every rank of a container, keeping its order. Used when ranks grew past MAX_RANK_LENGTH. Ranks
   * are cleared first so the partial unique index never sees a clash while they are rewritten.
   */
  private async rebalance(
    tx: Tx,
    actor: Actor,
    projectId: string,
    sprintId: string | null,
  ): Promise<void> {
    const items = await this.lockContainer(tx, actor, projectId, sprintId);
    for (const t of items) {
      await this.tasks.updateVersioned(tx, actor, t.id, t.version, { backlogRank: null });
    }
    const ranks = spreadRanks(items.length);
    for (const [i, t] of items.entries()) {
      await this.tasks.updateVersioned(tx, actor, t.id, t.version + 1, {
        backlogRank: ranks[i] as string,
      });
    }
  }

  /**
   * Moves a task to a sprint or the backlog and/or reorders it: it lands right after `afterTaskId` (null = first)
   * in the target container. Concurrency-safe: serialized per project, neighbour ranks are read under row lock, and
   * the moved task's own `expectedVersion` is enforced (409 STALE_VERSION).
   */
  async moveTask(
    actor: Actor,
    projectId: string,
    body: MoveTaskBody,
  ): Promise<{ item: SprintTaskDto }> {
    return this.run(actor, async (tx) => {
      await this.writable(tx, actor, projectId);
      await this.lockPlanning(tx, projectId);

      const targetSprintId = body.sprintId;
      if (targetSprintId !== null) {
        const target = await tx.sprint.findFirst({
          where: { id: targetSprintId, organizationId: actor.organizationId, projectId },
          select: { status: true },
        });
        if (!target)
          throw referenceInvalid('sprintId', 'The sprint does not exist in this project');
        if (target.status === 'closed') throw sprintClosed();
      }
      if (body.afterTaskId === body.taskId) throw anchorInvalid();

      const moved = await tx.$queryRaw<
        {
          id: string;
          version: number;
          status: string;
          sprint_id: string | null;
          rank: string | null;
        }[]
      >`SELECT "id", "version", "status"::text AS "status", "sprint_id", "backlog_rank" AS "rank" FROM "tasks"
         WHERE "organization_id" = ${actor.organizationId}::uuid AND "project_id" = ${projectId}::uuid
           AND "id" = ${body.taskId}::uuid AND "deleted_at" IS NULL FOR UPDATE`;
      const task = moved[0];
      if (!task) throw notFound('Task');
      if (!isPlannable(task.status)) throw taskNotPlannable();
      const sourceSprintId = task.sprint_id;
      // The moved task keeps its old rank until it is rewritten: nothing else may be given that rank meanwhile.
      const heldRank = sourceSprintId === targetSprintId ? task.rank : null;

      const others = (await this.lockContainer(tx, actor, projectId, targetSprintId)).filter(
        (t) => t.id !== body.taskId,
      );
      let anchorIdx = -1;
      if (body.afterTaskId !== null) {
        anchorIdx = others.findIndex((t) => t.id === body.afterTaskId);
        if (anchorIdx < 0) throw anchorInvalid();
      }

      // Unranked tasks sort last: an unranked anchor first gives everything up to it a rank (in current order).
      let lower: string | null = null;
      if (anchorIdx >= 0) {
        let last: string | null = null;
        for (let i = 0; i <= anchorIdx; i++) {
          const t = others[i] as LockedTask;
          if (t.rank === null) {
            const rank = rankBetween(
              heldRank !== null && (last === null || heldRank > last) ? heldRank : last,
              null,
            );
            await this.tasks.updateVersioned(tx, actor, t.id, t.version, { backlogRank: rank });
            t.version += 1;
            t.rank = rank;
          }
          last = t.rank;
        }
        lower = last;
      }
      const next = others[anchorIdx + 1];
      const upper = next && next.rank !== null ? next.rank : null;
      const rank = rankBetween(lower, upper);

      await this.tasks.updateVersioned(tx, actor, body.taskId, body.expectedVersion, {
        sprintId: targetSprintId,
        backlogRank: rank,
      });
      if (rank.length > MAX_RANK_LENGTH) {
        await this.rebalance(tx, actor, projectId, targetSprintId);
      }

      const changedContainer = sourceSprintId !== targetSprintId;
      if (changedContainer) {
        await tx.sprintTaskEvent.create({
          data: {
            organizationId: actor.organizationId,
            projectId,
            taskId: body.taskId,
            fromSprintId: sourceSprintId,
            toSprintId: targetSprintId,
            reason: targetSprintId ? 'planned' : 'unplanned',
            actorMembershipId: actor.membershipId,
          },
        });
      }
      await recordChange(tx, actor, {
        operation: changedContainer ? 'backlog.move' : 'backlog.reorder',
        resourceType: 'task',
        resourceId: body.taskId,
        summary: {
          projectId,
          fromSprintId: sourceSprintId,
          toSprintId: targetSprintId,
          afterTaskId: body.afterTaskId,
        },
      });
      const list = await this.containerTasks(tx, actor, projectId, targetSprintId, false);
      return { item: list.find((t) => t.id === body.taskId) as SprintTaskDto };
    });
  }

  /** Story points of one task (1-21 or cleared). Needs `task.update` on the task (participants included). */
  async setStoryPoints(
    actor: Actor,
    taskId: string,
    expectedVersion: number,
    storyPoints: number | null,
  ): Promise<{ id: string; storyPoints: number | null; version: number }> {
    return this.run(actor, async (tx) => {
      const loaded = await this.tasks.loadTask(tx, actor, taskId);
      this.tasks.requireTask(loaded, actor, 'task.update');
      await this.tasks.updateVersioned(tx, actor, taskId, expectedVersion, { storyPoints });
      await recordChange(tx, actor, {
        operation: 'task.story_points',
        resourceType: 'task',
        resourceId: taskId,
        summary: {
          projectId: loaded.task.projectId,
          from: (loaded.task as { storyPoints?: number | null }).storyPoints ?? null,
          to: storyPoints,
        },
      });
      return tx.task.findFirstOrThrow({
        where: { id: taskId, organizationId: actor.organizationId },
        select: { id: true, storyPoints: true, version: true },
      });
    });
  }

  /** Read model for dashboards (task 2.13): the active sprint of each given project with its live points. */
  async activeSprintSummary(tx: Tx, organizationId: string, projectIds: string[]) {
    const sprints = await tx.sprint.findMany({
      where: { organizationId, projectId: { in: projectIds }, status: 'active' },
    });
    const tasks = await tx.task.findMany({
      where: { organizationId, sprintId: { in: sprints.map((s) => s.id) }, deletedAt: null },
      select: { sprintId: true, status: true, storyPoints: true },
    });
    return sprints.map((s) => ({
      projectId: s.projectId,
      sprintId: s.id,
      name: s.name,
      endDate: dayOf(s.endDate),
      points: livePoints(tasks.filter((t) => t.sprintId === s.id)),
    }));
  }
}
