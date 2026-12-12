import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { can } from '@plan/permissions';
import { checkNewEdge, type CreateDependencyInput, type DependencyEdge } from '@plan/validation';
import type { Actor } from '../../organizations/actor.js';
import { recordChange } from '../../organizations/audit.js';
import { authorize } from '../../organizations/authz.js';
import { notFound } from '../../organizations/errors.js';
import { ProjectsService, projectResource } from '../../projects/index.js';
import { TasksService } from '../tasks.service.js';
import {
  toLinkedTask,
  violationOf,
  type DependencyDto,
  type TaskDependenciesDto,
  type TaskDependencyItemDto,
  type TaskLite,
  type TimelineDto,
} from './dependencies.dto.js';
import {
  dependencyCycle,
  dependencyExists,
  dependencyGuardViolation,
  dependencySelf,
  isPairViolation,
  predecessorInvalid,
} from './dependencies.errors.js';

/** Most tasks one timeline response carries; beyond it the response says `truncated`. */
export const TIMELINE_TASK_LIMIT = 5000;

const TASK_LITE = {
  id: true,
  code: true,
  title: true,
  status: true,
  startDate: true,
  dueDate: true,
} as const;

const lockKey = (projectId: string): string => `plan:task-dependencies:${projectId}`;

/**
 * Task dependencies (task 2.4). A link says "the successor waits for the predecessor" (finish-to-start). Every
 * method runs in the caller's tenant transaction (RLS). Adding a link takes a per-project advisory lock BEFORE it
 * reads the graph, so two concurrent inserts are serialised and the second one sees the first; the database
 * guard trigger takes the same lock and re-checks, so no other writer can form a cycle either.
 */
@Injectable()
export class DependenciesService {
  constructor(
    private readonly tasks: TasksService,
    private readonly projects: ProjectsService,
  ) {}

  /** Trigger/constraint errors that mean "invalid link" become API errors; everything else propagates. */
  private async run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.tasks.run(actor, fn);
    } catch (e) {
      const kind = dependencyGuardViolation(e);
      if (kind === 'self') throw dependencySelf();
      if (kind === 'cycle') throw dependencyCycle([]);
      if (kind === 'deleted') throw predecessorInvalid();
      if (isPairViolation(e)) throw dependencyExists();
      throw e;
    }
  }

  /** Links between live tasks of the project (a deleted task's links are dormant and never constrain anything). */
  private async liveEdges(tx: Tx, actor: Actor, projectId: string) {
    const [rows, deleted] = await Promise.all([
      tx.taskDependency.findMany({
        where: { organizationId: actor.organizationId, projectId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      tx.task.findMany({
        where: { organizationId: actor.organizationId, projectId, deletedAt: { not: null } },
        select: { id: true },
      }),
    ]);
    const gone = new Set(deleted.map((t) => t.id));
    return rows.filter((r) => !gone.has(r.predecessorId) && !gone.has(r.successorId));
  }

  // ---- reads -------------------------------------------------------------------------------------

  async listForTask(actor: Actor, taskId: string): Promise<TaskDependenciesDto> {
    return this.run(actor, async (tx) => {
      const loaded = await this.tasks.loadTask(tx, actor, taskId);
      authorize(actor.principal, 'task.read', projectResource(loaded.project));
      const { projectId } = loaded.task;
      const edges = (await this.liveEdges(tx, actor, projectId)).filter(
        (e) => e.predecessorId === taskId || e.successorId === taskId,
      );
      const otherIds = [
        ...new Set(
          edges.map((e) => (e.predecessorId === taskId ? e.successorId : e.predecessorId)),
        ),
      ];
      const others = await tx.task.findMany({
        where: { organizationId: actor.organizationId, projectId, id: { in: otherIds } },
        select: TASK_LITE,
      });
      const byId = new Map<string, TaskLite>(others.map((t) => [t.id, t]));
      const self: TaskLite = loaded.task;
      const item = (e: (typeof edges)[number], otherId: string, pred: TaskLite, succ: TaskLite) => {
        const other = byId.get(otherId) as TaskLite;
        return {
          id: e.id,
          type: e.type,
          task: toLinkedTask(other),
          violation: violationOf(pred, succ),
          createdAt: e.createdAt.toISOString(),
        } satisfies TaskDependencyItemDto;
      };
      const predecessors = edges
        .filter((e) => e.successorId === taskId)
        .map((e) => item(e, e.predecessorId, byId.get(e.predecessorId) as TaskLite, self));
      const successors = edges
        .filter((e) => e.predecessorId === taskId)
        .map((e) => item(e, e.successorId, self, byId.get(e.successorId) as TaskLite));
      return {
        taskId,
        predecessors,
        successors,
        startsTooEarly: predecessors.some((p) => p.violation),
        blocksViolatingTasks: successors.some((s) => s.violation),
        readOnly: loaded.project.status === 'archived',
        canManage: can(actor.principal, 'task.assign', projectResource(loaded.project)),
      };
    });
  }

  async timeline(actor: Actor, projectId: string): Promise<TimelineDto> {
    return this.run(actor, async (tx) => {
      const project = await this.projects.loadReadable(tx, actor, projectId);
      authorize(actor.principal, 'task.read', projectResource(project));
      const where = { organizationId: actor.organizationId, projectId };
      const [rows, milestones, edges] = await Promise.all([
        tx.task.findMany({
          where: { ...where, deletedAt: null },
          select: { ...TASK_LITE, parentId: true, phaseId: true, number: true },
          orderBy: [{ number: 'asc' }],
          take: TIMELINE_TASK_LIMIT + 1,
        }),
        tx.milestone.findMany({ where, orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }] }),
        this.liveEdges(tx, actor, projectId),
      ]);
      const truncated = rows.length > TIMELINE_TASK_LIMIT;
      const shown = truncated ? rows.slice(0, TIMELINE_TASK_LIMIT) : rows;
      const byId = new Map(shown.map((t) => [t.id, t]));
      const links = edges.filter((e) => byId.has(e.predecessorId) && byId.has(e.successorId));
      const dependencies = links.map((e) => ({
        id: e.id,
        projectId,
        predecessorId: e.predecessorId,
        successorId: e.successorId,
        type: e.type,
        violation: violationOf(
          byId.get(e.predecessorId) as TaskLite,
          byId.get(e.successorId) as TaskLite,
        ),
        createdAt: e.createdAt.toISOString(),
      }));
      const violations = dependencies.flatMap((d) =>
        d.violation
          ? [
              {
                ...d.violation,
                dependencyId: d.id,
                predecessorId: d.predecessorId,
                successorId: d.successorId,
              },
            ]
          : [],
      );
      const violating = new Set(violations.map((v) => v.successorId));
      const tasks = shown
        .map((t) => ({
          ...toLinkedTask(t),
          parentId: t.parentId,
          phaseId: t.phaseId,
          scheduled: t.startDate !== null && t.dueDate !== null,
          scheduleViolation: violating.has(t.id),
        }))
        .sort((a, b) =>
          a.scheduled !== b.scheduled
            ? a.scheduled
              ? -1
              : 1
            : (a.startDate ?? '').localeCompare(b.startDate ?? '') ||
              a.code.localeCompare(b.code, 'en', { numeric: true }),
        );
      const dates = [
        ...tasks.flatMap((t) => (t.scheduled ? [t.startDate as string, t.dueDate as string] : [])),
        ...milestones.map((m) => m.dueDate.toISOString().slice(0, 10)),
      ].sort();
      return {
        projectId,
        range: dates.length
          ? { start: dates[0] as string, end: dates[dates.length - 1] as string }
          : null,
        tasks,
        unscheduled: tasks.filter((t) => !t.scheduled).map((t) => t.id),
        milestones: milestones.map((m) => ({
          id: m.id,
          name: m.name,
          nameAr: m.nameAr,
          dueDate: m.dueDate.toISOString().slice(0, 10),
          status: m.status,
        })),
        dependencies,
        violations,
        truncated,
        readOnly: project.status === 'archived',
        canManage: can(actor.principal, 'task.assign', projectResource(project)),
      };
    });
  }

  // ---- writes ------------------------------------------------------------------------------------

  /** `taskId` is the successor. Needs `task.assign` on both tasks and a writable project. */
  async add(actor: Actor, taskId: string, input: CreateDependencyInput): Promise<DependencyDto> {
    return this.run(actor, async (tx) => {
      const successor = await this.tasks.loadTask(tx, actor, taskId);
      this.tasks.requireTask(successor, actor, 'task.assign');
      const { projectId } = successor.task;
      if (input.predecessorId === taskId) throw dependencySelf();

      // Same project and organization or nothing: the answer is identical for "missing" and "elsewhere".
      const inProject = await tx.task.findFirst({
        where: {
          id: input.predecessorId,
          organizationId: actor.organizationId,
          projectId,
          deletedAt: null,
        },
        select: { id: true },
      });
      if (!inProject) throw predecessorInvalid();
      const predecessor = await this.tasks.loadTask(tx, actor, input.predecessorId);
      this.tasks.requireTask(predecessor, actor, 'task.assign');

      // Serialise the project's graph BEFORE reading it: a concurrent insert holds this lock until it commits.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey(projectId)}, 0))`;
      const edges = await this.liveEdges(tx, actor, projectId);
      if (edges.some((e) => e.predecessorId === input.predecessorId && e.successorId === taskId))
        throw dependencyExists();
      const graph: DependencyEdge[] = edges;
      const check = checkNewEdge(graph, input.predecessorId, taskId);
      if (!check.ok) {
        if (check.reason === 'self') throw dependencySelf();
        const tasks = await tx.task.findMany({
          where: { organizationId: actor.organizationId, projectId, id: { in: check.path } },
          select: { id: true, code: true },
        });
        const codes = new Map(tasks.map((t) => [t.id, t.code]));
        throw dependencyCycle(check.path.map((id) => ({ id, code: codes.get(id) ?? id })));
      }

      const created = await tx.taskDependency.create({
        data: {
          organizationId: actor.organizationId,
          projectId,
          predecessorId: input.predecessorId,
          successorId: taskId,
          type: input.type,
          createdByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'task.dependency.add',
        resourceType: 'task',
        resourceId: taskId,
        summary: {
          projectId,
          dependencyId: created.id,
          predecessor: predecessor.task.code,
          successor: successor.task.code,
          type: input.type,
        },
      });
      return {
        id: created.id,
        projectId,
        predecessorId: created.predecessorId,
        successorId: created.successorId,
        type: created.type,
        violation: violationOf(predecessor.task, successor.task),
        createdAt: created.createdAt.toISOString(),
      };
    });
  }

  /** `taskId` is the successor of the link. */
  async remove(actor: Actor, taskId: string, dependencyId: string): Promise<void> {
    await this.run(actor, async (tx) => {
      const successor = await this.tasks.loadTask(tx, actor, taskId);
      const link = await tx.taskDependency.findFirst({
        where: {
          id: dependencyId,
          organizationId: actor.organizationId,
          projectId: successor.task.projectId,
          successorId: taskId,
        },
      });
      if (!link) throw notFound('Dependency');
      this.tasks.requireTask(successor, actor, 'task.assign');
      const predecessor = await this.tasks
        .loadTask(tx, actor, link.predecessorId)
        .catch(() => null);
      if (predecessor) this.tasks.requireTask(predecessor, actor, 'task.assign');
      const res = await tx.taskDependency.deleteMany({
        where: { id: dependencyId, organizationId: actor.organizationId },
      });
      if (res.count !== 1) throw notFound('Dependency');
      await recordChange(tx, actor, {
        operation: 'task.dependency.remove',
        resourceType: 'task',
        resourceId: taskId,
        summary: {
          projectId: successor.task.projectId,
          dependencyId,
          predecessor: predecessor?.task.code ?? link.predecessorId,
          successor: successor.task.code,
        },
      });
    });
  }
}
