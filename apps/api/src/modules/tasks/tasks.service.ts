import { assertNoLegalHold } from '../legal-holds/legal-hold.guard.js';
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma, Tx } from '@plan/database';
import type { Permission } from '@plan/permissions';
import {
  resolveCustomFields,
  type CreateTaskInput,
  type CustomFieldDef,
  type TaskListQuery,
  type UpdateTaskInput,
} from '@plan/validation';
import { NotificationsService } from '../notifications/index.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { conflict, forbidden, notFound, ORG_ERROR } from '../organizations/errors.js';
import {
  afterCursor,
  decodeCursor,
  ORDER,
  toPage,
  type Page,
} from '../organizations/pagination.js';
import { ProjectsService, projectResource } from '../projects/index.js';
import type { ProjectDetailRow } from '../projects/projects.service.js';
import { projectArchived } from '../projects/projects.errors.js';
import { MATERIAL_FIELDS, TaskEditHooks } from './task-edit-hooks.js';
import { canDeleteTasks, taskCapabilities, taskResource } from './tasks.access.js';
import {
  TASK_INCLUDE,
  criteriaOf,
  day,
  loadCounts,
  loadPeople,
  toChecklistItemDto,
  toDefinitionDto,
  toTaskDto,
  type TaskDetailDto,
  type TaskDto,
  type TaskRow,
} from './tasks.dto.js';
import {
  invalidFields,
  parentCycle,
  referenceInvalid,
  taskGuardViolation,
} from './tasks.errors.js';

/** A task together with the project it lives in and the people its access decisions depend on. */
export interface LoadedTask {
  task: TaskRow;
  project: ProjectDetailRow;
  /** User ids of the assignees and the creator: the task's participants for `participantOnly` permissions. */
  participants: string[];
}

/**
 * Tasks core (task 2.2). Every method runs in the caller's tenant transaction (RLS) and re-checks authorization
 * against the task's project ancestry (workspace > department > project) plus the task's participants.
 *
 * Interfaces for later tasks:
 *  - `loadTask(tx, actor, id)` resolves a task to a row the caller may SEE (404 otherwise);
 *  - `requireTask(loaded, actor, permission)` is the exact permission check with participants (403) followed by
 *    the archive check (409 PROJECT_ARCHIVED);
 *  - `updateVersioned(tx, actor, taskId, expectedVersion, data)` is the way to write a task row: optimistic
 *    concurrency (409 STALE_VERSION with context). The database trigger bumps `version` on every UPDATE;
 *  - `toDetail(tx, actor, loaded)` builds the API representation.
 */
@Injectable()
export class TasksService {
  constructor(
    private readonly projects: ProjectsService,
    private readonly notifications: NotificationsService,
    private readonly editHooks: TaskEditHooks,
  ) {}

  /** Runs `fn` in the tenant transaction; trigger errors that mean "archived" / "cycle" become API errors. */
  async run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.projects.run(actor, fn);
    } catch (e) {
      const kind = taskGuardViolation(e);
      if (kind === 'cycle') throw parentCycle();
      if (kind === 'parent_missing')
        throw referenceInvalid('parentId', 'The parent task does not exist');
      if (kind === 'phase_mismatch')
        throw referenceInvalid('phaseId', 'The phase does not exist in this project');
      throw e;
    }
  }

  // ---- loading -----------------------------------------------------------------------------------

  /** 404 for unknown ids, other organizations' tasks, deleted tasks and tasks of projects the caller cannot see. */
  async loadTask(tx: Tx, actor: Actor, id: string): Promise<LoadedTask> {
    const task = await tx.task.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
      include: TASK_INCLUDE,
    });
    if (!task) throw notFound('Task');
    const project = await this.projects.loadReadable(tx, actor, task.projectId);
    const people = await tx.membership.findMany({
      where: {
        organizationId: actor.organizationId,
        id: { in: [task.createdByMembershipId, ...task.assignees.map((a) => a.membershipId)] },
      },
      select: { userId: true },
    });
    return { task, project, participants: people.map((m) => m.userId) };
  }

  /** Exact permission on the task (403), then not archived (409). */
  requireTask(
    loaded: LoadedTask,
    actor: Actor,
    permission: Permission,
    options: { allowArchived?: boolean } = {},
  ): void {
    authorize(actor.principal, permission, taskResource(loaded.project, loaded.participants));
    if (loaded.project.status === 'archived' && !options.allowArchived) throw projectArchived();
  }

  /** Optimistic-concurrency write. Throws 409 STALE_VERSION (with the current state) unless the version matches. */
  async updateVersioned(
    tx: Tx,
    actor: Actor,
    taskId: string,
    expectedVersion: number,
    data: Prisma.TaskUncheckedUpdateManyInput,
  ): Promise<void> {
    const res = await tx.task.updateMany({
      where: {
        id: taskId,
        organizationId: actor.organizationId,
        version: expectedVersion,
        deletedAt: null,
      },
      data: { ...data, updatedByMembershipId: actor.membershipId },
    });
    if (res.count === 1) return;
    await this.throwStale(tx, actor, taskId, expectedVersion);
  }

  private async throwStale(
    tx: Tx,
    actor: Actor,
    taskId: string,
    expectedVersion: number,
  ): Promise<never> {
    const loaded = await this.loadTask(tx, actor, taskId); // 404 when it was deleted meanwhile
    const detail = await this.toDetail(tx, actor, loaded);
    throw conflict(
      ORG_ERROR.STALE_VERSION,
      'The task was changed by someone else; reload and retry',
      {
        expectedVersion,
        currentVersion: loaded.task.version,
        updatedAt: detail.updatedAt,
        updatedBy: detail.updatedBy,
        current: detail,
      },
    );
  }

  // ---- DTOs --------------------------------------------------------------------------------------

  async activeDefinitions(tx: Tx, actor: Actor, projectId: string) {
    return tx.customFieldDefinition.findMany({
      where: { organizationId: actor.organizationId, projectId, archivedAt: null },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async toDetail(tx: Tx, actor: Actor, loaded: LoadedTask): Promise<TaskDetailDto> {
    const { task, project } = loaded;
    const [kids, items, defs, parent] = await Promise.all([
      tx.task.findMany({
        where: { organizationId: actor.organizationId, parentId: task.id, deletedAt: null },
        include: TASK_INCLUDE,
        orderBy: [{ number: 'asc' }],
      }),
      tx.taskChecklistItem.findMany({
        where: { organizationId: actor.organizationId, taskId: task.id },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      }),
      this.activeDefinitions(tx, actor, project.id),
      task.parentId
        ? tx.task.findFirst({
            where: { id: task.parentId, organizationId: actor.organizationId },
            select: { id: true, code: true, title: true },
          })
        : Promise.resolve(null),
    ]);
    const people = await loadPeople(tx, actor.organizationId, [task, ...kids]);
    const counts = await loadCounts(tx, actor.organizationId, [task.id]);
    const base = toTaskDto(task, people, counts, {
      readOnly: project.status === 'archived',
      capabilities: taskCapabilities(
        actor.principal,
        project,
        taskResource(project, loaded.participants),
      ),
      today: day(new Date()),
    });
    const none = { update: false, assign: false, delete: false };
    return {
      ...base,
      project: {
        id: project.id,
        code: project.code,
        title: project.title,
        titleAr: project.titleAr,
        status: project.status,
      },
      parent,
      checklistItems: items.map(toChecklistItemDto),
      subtaskList: kids.map((k) => ({
        id: k.id,
        code: k.code,
        title: k.title,
        status: k.status,
        assignees: toTaskDto(k, people, counts, { readOnly: false, capabilities: none, today: '' })
          .assignees,
      })),
      customFieldDefinitions: defs.map(toDefinitionDto),
    };
  }

  // ---- reads -------------------------------------------------------------------------------------

  async get(actor: Actor, id: string): Promise<TaskDetailDto> {
    return this.run(actor, async (tx) => {
      const loaded = await this.loadTask(tx, actor, id);
      authorize(actor.principal, 'task.read', projectResource(loaded.project));
      return this.toDetail(tx, actor, loaded);
    });
  }

  async list(actor: Actor, projectId: string, query: TaskListQuery): Promise<Page<TaskDto>> {
    const cursor = decodeCursor(query.cursor);
    return this.run(actor, async (tx) => {
      const project = await this.projects.loadReadable(tx, actor, projectId);
      authorize(actor.principal, 'task.read', projectResource(project));
      const where: Prisma.TaskWhereInput = {
        organizationId: actor.organizationId,
        projectId,
        deletedAt: null,
        ...(query.status ? { status: query.status } : {}),
        ...(query.priority ? { priority: query.priority } : {}),
        ...(query.assigneeMembershipId
          ? { assignees: { some: { membershipId: query.assigneeMembershipId } } }
          : {}),
        ...(query.parentId === 'none'
          ? { parentId: null }
          : query.parentId
            ? { parentId: query.parentId }
            : {}),
        ...(query.tag ? { tags: { has: query.tag } } : {}),
        ...(query.q
          ? {
              OR: [
                { title: { contains: query.q, mode: 'insensitive' as const } },
                { code: { contains: query.q, mode: 'insensitive' as const } },
              ],
            }
          : {}),
        ...afterCursor(cursor),
      };
      const rows = await tx.task.findMany({
        where,
        orderBy: ORDER,
        take: query.limit + 1,
        include: TASK_INCLUDE,
      });
      const page = toPage(rows, query.limit);
      const [people, counts] = await Promise.all([
        loadPeople(tx, actor.organizationId, page.items),
        loadCounts(
          tx,
          actor.organizationId,
          page.items.map((r) => r.id),
        ),
      ]);
      const today = day(new Date());
      const readOnly = project.status === 'archived';
      return {
        items: page.items.map((r) =>
          toTaskDto(r, people, counts, {
            readOnly,
            today,
            capabilities: taskCapabilities(
              actor.principal,
              project,
              taskResource(project, [
                ...r.assignees.flatMap((a) => people.get(a.membershipId)?.userId ?? []),
                ...(people.get(r.createdByMembershipId)?.userId ?? []),
              ]),
            ),
          }),
        ),
        nextCursor: page.nextCursor,
      };
    });
  }

  // ---- reference checks --------------------------------------------------------------------------

  /** Every person must be an ACTIVE member of the organization AND a member of the project (owner included). */
  private async assertProjectPeople(
    tx: Tx,
    actor: Actor,
    projectId: string,
    entries: { field: string; ids: readonly string[] }[],
  ): Promise<void> {
    const all = [...new Set(entries.flatMap((e) => e.ids))];
    if (all.length === 0) return;
    const rows = await tx.projectMember.findMany({
      where: {
        organizationId: actor.organizationId,
        projectId,
        membershipId: { in: all },
        membership: { status: 'active' },
      },
      select: { membershipId: true },
    });
    const ok = new Set(rows.map((r) => r.membershipId));
    for (const e of entries) {
      if (e.ids.some((id) => !ok.has(id))) {
        throw referenceInvalid(e.field, 'Every person must be an active member of the project');
      }
    }
  }

  private async assertPlacement(
    tx: Tx,
    actor: Actor,
    projectId: string,
    input: { departmentId?: string | null | undefined; phaseId?: string | null | undefined },
  ): Promise<void> {
    if (input.departmentId) {
      const d = await tx.department.findFirst({
        where: { id: input.departmentId, organizationId: actor.organizationId },
        select: { id: true },
      });
      if (!d) throw referenceInvalid('departmentId', 'The department does not exist');
    }
    if (input.phaseId) {
      const p = await tx.projectPhase.findFirst({
        where: { id: input.phaseId, organizationId: actor.organizationId, projectId },
        select: { id: true },
      });
      if (!p) throw referenceInvalid('phaseId', 'The phase does not exist in this project');
    }
  }

  /** The parent must be a live task of the same project and must not be the task itself or one of its descendants. */
  private async assertParent(
    tx: Tx,
    actor: Actor,
    projectId: string,
    parentId: string,
    selfId: string | null,
  ): Promise<void> {
    if (selfId && parentId === selfId) throw parentCycle();
    let cursor: string | null = parentId;
    let hops = 0;
    while (cursor) {
      if (++hops > 1000) throw parentCycle();
      const node: { id: string; parentId: string | null; projectId: string } | null =
        await tx.task.findFirst({
          where: { id: cursor, organizationId: actor.organizationId, deletedAt: null },
          select: { id: true, parentId: true, projectId: true },
        });
      if (!node || (hops === 1 && node.projectId !== projectId)) {
        throw referenceInvalid('parentId', 'The parent task does not exist in this project');
      }
      if (selfId && node.parentId === selfId) throw parentCycle();
      cursor = node.parentId;
    }
  }

  private async resolveCustomFields(
    tx: Tx,
    actor: Actor,
    projectId: string,
    current: Record<string, unknown>,
    patch: Record<string, unknown>,
  ): Promise<Record<string, string | number | boolean>> {
    const defs = await this.activeDefinitions(tx, actor, projectId);
    const asDefs: CustomFieldDef[] = defs.map((d) => ({
      key: d.key,
      type: d.type,
      required: d.required,
      options: Array.isArray(d.options) ? (d.options as unknown as CustomFieldDef['options']) : [],
    }));
    const { values, errors } = resolveCustomFields(asDefs, current, patch);
    if (Object.keys(errors).length > 0) {
      throw invalidFields(
        Object.fromEntries(Object.entries(errors).map(([k, v]) => [`customFields.${k}`, v])),
      );
    }
    return values;
  }

  // ---- create ------------------------------------------------------------------------------------

  /**
   * `options.inTransaction` runs inside the creating transaction (after the task is written): a caller that must
   * record the creation atomically with it (automation step idempotency) does so there.
   */
  async create(
    actor: Actor,
    projectId: string,
    input: CreateTaskInput,
    options: { inTransaction?: (tx: Tx, taskId: string) => Promise<void> } = {},
  ): Promise<TaskDetailDto> {
    return this.run(actor, async (tx) => {
      const project = await this.projects.loadWritable(tx, actor, projectId, 'task.create');
      const people = [
        { field: 'assigneeMembershipIds', ids: input.assigneeMembershipIds ?? [] },
        {
          field: 'reviewerMembershipId',
          ids: input.reviewerMembershipId ? [input.reviewerMembershipId] : [],
        },
        {
          field: 'approverMembershipId',
          ids: input.approverMembershipId ? [input.approverMembershipId] : [],
        },
      ];
      if (people.some((p) => p.ids.length > 0)) {
        authorize(actor.principal, 'task.assign', projectResource(project));
        await this.assertProjectPeople(tx, actor, projectId, people);
      }
      await this.assertPlacement(tx, actor, projectId, input);
      if (input.parentId) await this.assertParent(tx, actor, projectId, input.parentId, null);
      const customFields = await this.resolveCustomFields(
        tx,
        actor,
        projectId,
        {},
        input.customFields ?? {},
      );

      // Concurrency-safe numbering: the counter row stays locked by the upsert until this transaction ends.
      const counter = await tx.$queryRaw<{ last_number: number }[]>`
        INSERT INTO "project_task_counters" ("organization_id", "project_id", "last_number")
        VALUES (${actor.organizationId}::uuid, ${projectId}::uuid, 1)
        ON CONFLICT ("organization_id", "project_id")
        DO UPDATE SET "last_number" = "project_task_counters"."last_number" + 1
        RETURNING "last_number"`;
      const number = counter[0]!.last_number;
      const code = `${project.code}-${number}`;
      const assigneeIds = [...new Set(input.assigneeMembershipIds ?? [])];

      const created = await tx.task.create({
        data: {
          organizationId: actor.organizationId,
          projectId,
          number,
          code,
          title: input.title,
          description: input.description ?? null,
          status: input.status,
          priority: input.priority,
          parentId: input.parentId ?? null,
          departmentId: input.departmentId ?? null,
          phaseId: input.phaseId ?? null,
          reviewerMembershipId: input.reviewerMembershipId ?? null,
          approverMembershipId: input.approverMembershipId ?? null,
          startDate: input.startDate ? new Date(input.startDate) : null,
          dueDate: input.dueDate ? new Date(input.dueDate) : null,
          estimateMinutes: input.estimateMinutes ?? null,
          stageCode: input.stageCode ?? null,
          buildTrack: input.buildTrack ?? null,
          acceptanceCriteria: (input.acceptanceCriteria ?? []).map((c) => ({
            id: c.id ?? randomUUID(),
            text: c.text,
            done: c.done,
          })),
          tags: input.tags ?? [],
          customFields,
          createdByMembershipId: actor.membershipId,
          updatedByMembershipId: actor.membershipId,
        },
        select: { id: true },
      });
      if (assigneeIds.length) {
        await tx.taskAssignee.createMany({
          data: assigneeIds.map((membershipId) => ({
            organizationId: actor.organizationId,
            projectId,
            taskId: created.id,
            membershipId,
            assignedByMembershipId: actor.membershipId,
          })),
        });
      }
      if (input.checklist?.length) {
        await tx.taskChecklistItem.createMany({
          data: input.checklist.map((text, position) => ({
            organizationId: actor.organizationId,
            projectId,
            taskId: created.id,
            text,
            position,
          })),
        });
      }

      await recordChange(tx, actor, {
        operation: 'task.create',
        resourceType: 'task',
        resourceId: created.id,
        summary: {
          after: {
            code,
            projectId,
            title: input.title,
            status: input.status,
            priority: input.priority,
            parentId: input.parentId ?? null,
            assignees: assigneeIds,
          },
        },
        eventType: 'task.created',
        payload: { taskId: created.id, projectId, code },
      });
      if (options.inTransaction) await options.inTransaction(tx, created.id);

      const loaded = await this.loadTask(tx, actor, created.id);
      await this.notifyAssigned(tx, actor, loaded, assigneeIds);
      return this.toDetail(tx, actor, loaded);
    });
  }

  /** Tells newly assigned people (never the actor) about the task. Runs in the caller's transaction. */
  private async notifyAssigned(
    tx: Tx,
    actor: Actor,
    loaded: LoadedTask,
    membershipIds: readonly string[],
  ): Promise<void> {
    const targets = membershipIds.filter((id) => id !== actor.membershipId);
    if (targets.length === 0) return;
    const people = await loadPeople(tx, actor.organizationId, [], targets);
    const recipients = targets.flatMap((id) => people.get(id)?.userId ?? []);
    const { task } = loaded;
    await this.notifications.notify(
      tx,
      { organizationId: actor.organizationId, correlationId: actor.correlationId },
      {
        eventType: 'task.assigned',
        recipients,
        title: { en: `You were assigned ${task.code}`, ar: `تم تكليفك بالمهمة ${task.code}` },
        body: { en: task.title },
        link: `/tasks/${task.id}`,
        resource: { type: 'task', id: task.id },
        data: { taskId: task.id, projectId: task.projectId, code: task.code },
        dedupKey: `task:${task.id}:assigned:v${task.version}`,
      },
    );
  }

  // ---- update ------------------------------------------------------------------------------------

  async update(actor: Actor, id: string, input: UpdateTaskInput): Promise<TaskDetailDto> {
    return this.run(actor, async (tx) => {
      const loaded = await this.loadTask(tx, actor, id);
      const { task, project } = loaded;
      const resource = taskResource(project, loaded.participants);
      const peopleKeys = ['assigneeMembershipIds', 'reviewerMembershipId', 'approverMembershipId'];
      const touchesPeople = peopleKeys.some(
        (k) => (input as Record<string, unknown>)[k] !== undefined,
      );
      const touchesFields = Object.entries(input).some(
        ([k, v]) => v !== undefined && k !== 'expectedVersion' && !peopleKeys.includes(k),
      );
      if (touchesFields) authorize(actor.principal, 'task.update', resource);
      if (touchesPeople) authorize(actor.principal, 'task.assign', resource);
      if (project.status === 'archived') throw projectArchived();
      if (task.version !== input.expectedVersion)
        return this.throwStale(tx, actor, id, input.expectedVersion);

      const assigneeIds =
        input.assigneeMembershipIds === undefined
          ? undefined
          : [...new Set(input.assigneeMembershipIds)];
      await this.assertProjectPeople(tx, actor, task.projectId, [
        { field: 'assigneeMembershipIds', ids: assigneeIds ?? [] },
        {
          field: 'reviewerMembershipId',
          ids: input.reviewerMembershipId ? [input.reviewerMembershipId] : [],
        },
        {
          field: 'approverMembershipId',
          ids: input.approverMembershipId ? [input.approverMembershipId] : [],
        },
      ]);
      await this.assertPlacement(tx, actor, task.projectId, input);
      if (input.parentId && input.parentId !== task.parentId)
        await this.assertParent(tx, actor, task.projectId, input.parentId, task.id);

      const startDate =
        input.startDate !== undefined
          ? input.startDate
          : task.startDate
            ? day(task.startDate)
            : null;
      const dueDate =
        input.dueDate !== undefined ? input.dueDate : task.dueDate ? day(task.dueDate) : null;
      if (startDate && dueDate && dueDate < startDate) {
        throw invalidFields({ dueDate: ['due date must be on or after the start date'] });
      }

      let customFields: Record<string, string | number | boolean> | undefined;
      if (input.customFields !== undefined) {
        customFields = await this.resolveCustomFields(
          tx,
          actor,
          task.projectId,
          task.customFields as Record<string, unknown>,
          input.customFields,
        );
      }

      const data: Prisma.TaskUncheckedUpdateManyInput = {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
        ...(input.departmentId !== undefined ? { departmentId: input.departmentId } : {}),
        ...(input.phaseId !== undefined ? { phaseId: input.phaseId } : {}),
        ...(input.reviewerMembershipId !== undefined
          ? { reviewerMembershipId: input.reviewerMembershipId }
          : {}),
        ...(input.approverMembershipId !== undefined
          ? { approverMembershipId: input.approverMembershipId }
          : {}),
        ...(input.startDate !== undefined
          ? { startDate: input.startDate ? new Date(input.startDate) : null }
          : {}),
        ...(input.dueDate !== undefined
          ? { dueDate: input.dueDate ? new Date(input.dueDate) : null }
          : {}),
        ...(input.estimateMinutes !== undefined ? { estimateMinutes: input.estimateMinutes } : {}),
        ...(input.stageCode !== undefined ? { stageCode: input.stageCode } : {}),
        ...(input.buildTrack !== undefined ? { buildTrack: input.buildTrack } : {}),
        ...(input.acceptanceCriteria !== undefined
          ? {
              acceptanceCriteria: input.acceptanceCriteria.map((c) => ({
                id: c.id ?? randomUUID(),
                text: c.text,
                done: c.done,
              })),
            }
          : {}),
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
        ...(customFields !== undefined ? { customFields } : {}),
      };
      // A material edit of a task under or after approval reopens the review (task 2.3), before the write.
      const sameCriteria =
        input.acceptanceCriteria === undefined ||
        JSON.stringify(input.acceptanceCriteria.map((c) => [c.text, c.done])) ===
          JSON.stringify(criteriaOf(task.acceptanceCriteria).map((c) => [c.text, c.done]));
      const material = MATERIAL_FIELDS.filter((f) =>
        f === 'title'
          ? input.title !== undefined && input.title !== task.title
          : f === 'description'
            ? input.description !== undefined && input.description !== task.description
            : !sameCriteria,
      );
      let writeVersion = input.expectedVersion;
      if (
        material.length > 0 &&
        (task.status === 'completed' || task.status === 'pending_approval')
      )
        writeVersion = await this.editHooks.beforeMaterialEdit(
          tx,
          actor,
          { taskId: id, projectId: task.projectId, fields: [...material] },
          input.expectedVersion,
        );
      await this.updateVersioned(tx, actor, id, writeVersion, data);

      let added: string[] = [];
      if (assigneeIds !== undefined) {
        const before = new Set(task.assignees.map((a) => a.membershipId));
        added = assigneeIds.filter((m) => !before.has(m));
        const removed = [...before].filter((m) => !assigneeIds.includes(m));
        if (removed.length)
          await tx.taskAssignee.deleteMany({
            where: {
              organizationId: actor.organizationId,
              taskId: id,
              membershipId: { in: removed },
            },
          });
        if (added.length)
          await tx.taskAssignee.createMany({
            data: added.map((membershipId) => ({
              organizationId: actor.organizationId,
              projectId: task.projectId,
              taskId: id,
              membershipId,
              assignedByMembershipId: actor.membershipId,
            })),
          });
      }

      const changed = Object.keys(input).filter((k) => k !== 'expectedVersion');
      await recordChange(tx, actor, {
        operation: 'task.update',
        resourceType: 'task',
        resourceId: id,
        summary: {
          code: task.code,
          changed,
          before: {
            title: task.title,
            priority: task.priority,
            parentId: task.parentId,
            dueDate: task.dueDate ? day(task.dueDate) : null,
            assignees: task.assignees.map((a) => a.membershipId),
          },
          after: {
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.priority !== undefined ? { priority: input.priority } : {}),
            ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
            ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
            ...(assigneeIds !== undefined ? { assignees: assigneeIds } : {}),
          },
        },
        eventType: 'task.updated',
        payload: { taskId: id, projectId: task.projectId, code: task.code, changed },
      });

      const fresh = await this.loadTask(tx, actor, id);
      await this.notifyAssigned(tx, actor, fresh, added);
      return this.toDetail(tx, actor, fresh);
    });
  }

  // ---- delete ------------------------------------------------------------------------------------

  /** Soft delete: the task and all its subtasks disappear from every read; their codes stay reserved. */
  async remove(actor: Actor, id: string, expectedVersion: number): Promise<void> {
    await this.run(actor, async (tx) => {
      const loaded = await this.loadTask(tx, actor, id);
      if (!canDeleteTasks(actor.principal, loaded.project)) throw forbidden();
      if (loaded.project.status === 'archived') throw projectArchived();
      if (loaded.task.version !== expectedVersion)
        return this.throwStale(tx, actor, id, expectedVersion);
      await assertNoLegalHold(tx, actor.organizationId, { projectId: loaded.task.projectId });

      const ids = [id];
      let frontier = [id];
      while (frontier.length) {
        const kids = await tx.task.findMany({
          where: {
            organizationId: actor.organizationId,
            parentId: { in: frontier },
            deletedAt: null,
          },
          select: { id: true },
        });
        frontier = kids.map((k) => k.id);
        ids.push(...frontier);
      }
      const now = new Date();
      await this.updateVersioned(tx, actor, id, expectedVersion, { deletedAt: now });
      if (ids.length > 1) {
        await tx.task.updateMany({
          where: {
            organizationId: actor.organizationId,
            id: { in: ids.slice(1) },
            deletedAt: null,
          },
          data: { deletedAt: now, updatedByMembershipId: actor.membershipId },
        });
      }
      await recordChange(tx, actor, {
        operation: 'task.delete',
        resourceType: 'task',
        resourceId: id,
        summary: {
          code: loaded.task.code,
          title: loaded.task.title,
          subtasksDeleted: ids.length - 1,
        },
        eventType: 'task.deleted',
        payload: { taskId: id, projectId: loaded.task.projectId, code: loaded.task.code },
      });
    });
  }
}
