import { Injectable } from '@nestjs/common';
import { Prisma, type Tx } from '@plan/database';
import {
  firstOccurrence,
  occurrenceDate,
  recurrenceRule,
  taskBlueprint,
  type CreateTaskInput,
  type CreateTaskTemplateInput,
  type InstantiateTaskTemplateInput,
  type RecurrenceInput,
  type TaskBlueprint,
  type UpdateTaskTemplateInput,
} from '@plan/validation';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import {
  conflict,
  forbidden,
  notFound,
  staleVersion,
  unprocessable,
} from '../organizations/errors.js';
import { ProjectsService, projectResource } from '../projects/index.js';
import { isUniqueViolation, referenceInvalid } from '../projects/projects.errors.js';
import type { ProjectDetailRow } from '../projects/projects.service.js';
import { TasksService, type TaskDetailDto } from '../tasks/index.js';

export const TASK_TEMPLATE_ERROR = {
  NAME_TAKEN: 'TASK_TEMPLATE_NAME_TAKEN',
  LIMIT: 'TASK_TEMPLATE_LIMIT',
  RECURRENCE_ENDED: 'RECURRENCE_NEVER_FIRES',
} as const;

export const MAX_TEMPLATES_PER_PROJECT = 100;

export interface TaskTemplateDto {
  id: string;
  projectId: string;
  name: string;
  blueprint: TaskBlueprint;
  recurrence: {
    rule: ReturnType<typeof recurrenceRule.parse>;
    timeZone: string;
    enabled: boolean;
    nextOccurrenceAt: string | null;
    lastGeneratedAt: string | null;
  } | null;
  createdBy: { membershipId: string; displayName: string };
  /** The caller may change or delete it: its author, or anyone who manages the project. */
  canEdit: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface TemplateOccurrenceDto {
  id: string;
  key: string;
  scheduledFor: string;
  outcome: 'created' | 'skipped';
  reason: string | null;
  taskId: string | null;
}

interface RecurrenceColumns {
  recurrenceRule: Prisma.InputJsonValue | typeof Prisma.DbNull;
  recurrenceTimeZone: string | null;
  recurrenceEnabled: boolean;
  nextOccurrenceAt: Date | null;
  recurrenceByMembershipId: string | null;
}

type Row = Awaited<ReturnType<Tx['taskTemplate']['findMany']>>[number];

/**
 * Task templates and recurring tasks. Everyone who can read a project's tasks sees its templates; creating, changing
 * and using them needs `task.create` on the project (assigning people in a template also needs `task.assign`), and
 * changing or deleting someone else's template needs `project.update`. A template stores a blueprint only: a task made
 * from it goes through the ordinary task rules, and the worker's recurring generation acts on behalf of the member who
 * set the recurrence up (see `plan_generate_recurring_task`).
 */
@Injectable()
export class TaskTemplatesService {
  constructor(
    private readonly projects: ProjectsService,
    private readonly tasks: TasksService,
  ) {}

  private manages(actor: Actor, project: ProjectDetailRow): boolean {
    try {
      authorize(actor.principal, 'project.update', projectResource(project));
      return true;
    } catch {
      return false;
    }
  }

  private async toDtos(
    tx: Tx,
    actor: Actor,
    project: ProjectDetailRow,
    rows: Row[],
  ): Promise<TaskTemplateDto[]> {
    const people = await tx.membership.findMany({
      where: {
        organizationId: actor.organizationId,
        id: { in: [...new Set(rows.map((r) => r.createdByMembershipId))] },
      },
      select: { id: true, user: { select: { displayName: true } } },
    });
    const name = new Map(people.map((p) => [p.id, p.user.displayName]));
    const manages = this.manages(actor, project);
    return rows.map((r) => {
      const rule = recurrenceRule.safeParse(r.recurrenceRule);
      const blueprint = taskBlueprint.safeParse(r.blueprint);
      return {
        id: r.id,
        projectId: r.projectId,
        name: r.name,
        blueprint: blueprint.success ? blueprint.data : taskBlueprint.parse({ title: r.name }),
        recurrence:
          rule.success && r.recurrenceTimeZone
            ? {
                rule: rule.data,
                timeZone: r.recurrenceTimeZone,
                enabled: r.recurrenceEnabled,
                nextOccurrenceAt: r.nextOccurrenceAt?.toISOString() ?? null,
                lastGeneratedAt: r.lastGeneratedAt?.toISOString() ?? null,
              }
            : null,
        createdBy: {
          membershipId: r.createdByMembershipId,
          displayName: name.get(r.createdByMembershipId) ?? '',
        },
        canEdit: r.createdByMembershipId === actor.membershipId || manages,
        version: r.version,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      };
    });
  }

  async list(actor: Actor, projectId: string): Promise<{ items: TaskTemplateDto[] }> {
    return this.projects.run(actor, async (tx) => {
      const project = await this.projects.loadReadable(tx, actor, projectId);
      authorize(actor.principal, 'task.read', projectResource(project));
      const rows = await tx.taskTemplate.findMany({
        where: { organizationId: actor.organizationId, projectId, archivedAt: null },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      return { items: await this.toDtos(tx, actor, project, rows) };
    });
  }

  private async loadRow(
    tx: Tx,
    actor: Actor,
    id: string,
  ): Promise<{ row: Row; project: ProjectDetailRow }> {
    const row = await tx.taskTemplate.findFirst({
      where: { id, organizationId: actor.organizationId, archivedAt: null },
    });
    if (!row) throw notFound('Task template');
    const project = await this.projects.loadReadable(tx, actor, row.projectId);
    authorize(actor.principal, 'task.read', projectResource(project));
    return { row, project };
  }

  async get(actor: Actor, id: string): Promise<TaskTemplateDto> {
    return this.projects.run(actor, async (tx) => {
      const { row, project } = await this.loadRow(tx, actor, id);
      return (await this.toDtos(tx, actor, project, [row]))[0] as TaskTemplateDto;
    });
  }

  /** Assigning people in a template is an assignment: the caller needs `task.assign`, and the people must be members. */
  private async checkAssignees(
    tx: Tx,
    actor: Actor,
    project: ProjectDetailRow,
    ids: readonly string[] | undefined,
  ): Promise<void> {
    if (!ids || ids.length === 0) return;
    authorize(actor.principal, 'task.assign', projectResource(project));
    const rows = await tx.projectMember.findMany({
      where: {
        organizationId: actor.organizationId,
        projectId: project.id,
        membershipId: { in: [...ids] },
        membership: { status: 'active' },
      },
      select: { membershipId: true },
    });
    const ok = new Set(rows.map((r) => r.membershipId));
    if (ids.some((id) => !ok.has(id))) {
      throw referenceInvalid(
        'blueprint.assigneeMembershipIds',
        'Every person must be an active member of the project',
      );
    }
  }

  /** The recurrence columns for a rule the caller set: the next occurrence is the first one from now on. */
  private recurrenceColumns(
    actor: Actor,
    input: RecurrenceInput | null,
    now: Date,
  ): RecurrenceColumns {
    if (input === null) {
      return {
        recurrenceRule: Prisma.DbNull,
        recurrenceTimeZone: null,
        recurrenceEnabled: false,
        nextOccurrenceAt: null,
        recurrenceByMembershipId: null,
      };
    }
    const first = input.enabled ? firstOccurrence(input.rule, input.timeZone, now) : null;
    if (input.enabled && !first) {
      throw unprocessable(
        TASK_TEMPLATE_ERROR.RECURRENCE_ENDED,
        'The recurrence never fires: its end date has already passed',
      );
    }
    return {
      recurrenceRule: input.rule as unknown as Prisma.InputJsonValue,
      recurrenceTimeZone: input.timeZone,
      recurrenceEnabled: input.enabled,
      nextOccurrenceAt: first?.at ?? null,
      recurrenceByMembershipId: actor.membershipId,
    };
  }

  async create(
    actor: Actor,
    projectId: string,
    body: CreateTaskTemplateInput,
  ): Promise<TaskTemplateDto> {
    try {
      return await this.projects.run(actor, async (tx) => {
        const project = await this.projects.loadWritable(tx, actor, projectId, 'task.create');
        await this.checkAssignees(tx, actor, project, body.blueprint.assigneeMembershipIds);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan:task-templates:${projectId}`}, 0))`;
        const count = await tx.taskTemplate.count({
          where: { organizationId: actor.organizationId, projectId, archivedAt: null },
        });
        if (count >= MAX_TEMPLATES_PER_PROJECT) {
          throw unprocessable(
            TASK_TEMPLATE_ERROR.LIMIT,
            `At most ${MAX_TEMPLATES_PER_PROJECT} task templates per project`,
          );
        }
        const recurrence = body.recurrence
          ? this.recurrenceColumns(actor, body.recurrence, new Date())
          : null;
        const row = await tx.taskTemplate.create({
          data: {
            organizationId: actor.organizationId,
            projectId,
            name: body.name,
            blueprint: body.blueprint as unknown as Prisma.InputJsonValue,
            createdByMembershipId: actor.membershipId,
            ...(recurrence ?? {}),
          },
        });
        await recordChange(tx, actor, {
          operation: 'task_template.create',
          resourceType: 'task_template',
          resourceId: row.id,
          summary: {
            projectId,
            name: row.name,
            recurring: body.recurrence !== undefined,
            ...(body.recurrence
              ? { frequency: body.recurrence.rule.frequency, timeZone: body.recurrence.timeZone }
              : {}),
          },
        });
        return (await this.toDtos(tx, actor, project, [row]))[0] as TaskTemplateDto;
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw this.nameTaken(body.name);
      throw e;
    }
  }

  private nameTaken(name: string) {
    return conflict(
      TASK_TEMPLATE_ERROR.NAME_TAKEN,
      `A task template named ${name} already exists`,
      {
        name,
      },
    );
  }

  private assertMayEdit(actor: Actor, row: Row, project: ProjectDetailRow): void {
    if (row.createdByMembershipId === actor.membershipId) return;
    if (this.manages(actor, project)) return;
    throw forbidden('Only the author of a template or a project manager can change it');
  }

  async update(actor: Actor, id: string, body: UpdateTaskTemplateInput): Promise<TaskTemplateDto> {
    try {
      return await this.projects.run(actor, async (tx) => {
        const found = await this.loadRow(tx, actor, id);
        const project = await this.projects.loadWritable(
          tx,
          actor,
          found.row.projectId,
          'task.create',
        );
        this.assertMayEdit(actor, found.row, project);
        if (body.blueprint) {
          await this.checkAssignees(tx, actor, project, body.blueprint.assigneeMembershipIds);
        }
        const recurrence =
          body.recurrence !== undefined
            ? this.recurrenceColumns(actor, body.recurrence, new Date())
            : null;
        const res = await tx.taskTemplate.updateMany({
          where: { id, organizationId: actor.organizationId, version: body.expectedVersion },
          data: {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.blueprint !== undefined
              ? { blueprint: body.blueprint as unknown as Prisma.InputJsonValue }
              : {}),
            ...(recurrence ?? {}),
            version: { increment: 1 },
            updatedAt: new Date(),
          },
        });
        if (res.count !== 1) throw staleVersion('Task template');
        const fresh = await tx.taskTemplate.findFirstOrThrow({
          where: { id, organizationId: actor.organizationId },
        });
        await recordChange(tx, actor, {
          operation: 'task_template.update',
          resourceType: 'task_template',
          resourceId: id,
          summary: {
            projectId: fresh.projectId,
            changed: Object.keys(body).filter((k) => k !== 'expectedVersion'),
            recurring: fresh.recurrenceRule !== null,
            enabled: fresh.recurrenceEnabled,
          },
        });
        return (await this.toDtos(tx, actor, project, [fresh]))[0] as TaskTemplateDto;
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw this.nameTaken(body.name ?? '');
      throw e;
    }
  }

  /** Deleting archives the template and stops its recurrence; tasks already made from it stay. */
  async remove(actor: Actor, id: string, expectedVersion: number): Promise<void> {
    await this.projects.run(actor, async (tx) => {
      const found = await this.loadRow(tx, actor, id);
      const project = await this.projects.loadWritable(
        tx,
        actor,
        found.row.projectId,
        'task.create',
      );
      this.assertMayEdit(actor, found.row, project);
      const res = await tx.taskTemplate.updateMany({
        where: { id, organizationId: actor.organizationId, version: expectedVersion },
        data: {
          archivedAt: new Date(),
          recurrenceEnabled: false,
          nextOccurrenceAt: null,
          version: { increment: 1 },
          updatedAt: new Date(),
        },
      });
      if (res.count !== 1) throw staleVersion('Task template');
      await recordChange(tx, actor, {
        operation: 'task_template.delete',
        resourceType: 'task_template',
        resourceId: id,
        summary: { projectId: found.row.projectId, name: found.row.name },
      });
    });
  }

  /** The latest occurrences of a recurring template (what the worker created or skipped). */
  async occurrences(actor: Actor, id: string): Promise<{ items: TemplateOccurrenceDto[] }> {
    return this.projects.run(actor, async (tx) => {
      await this.loadRow(tx, actor, id);
      const rows = await tx.taskTemplateOccurrence.findMany({
        where: { organizationId: actor.organizationId, templateId: id },
        orderBy: [{ scheduledFor: 'desc' }, { id: 'desc' }],
        take: 20,
      });
      return {
        items: rows.map((r) => ({
          id: r.id,
          key: r.occurrenceKey,
          scheduledFor: r.scheduledFor.toISOString(),
          outcome: r.outcome === 'created' ? ('created' as const) : ('skipped' as const),
          reason: r.reason,
          taskId: r.taskId,
        })),
      };
    });
  }

  /** Creates a task from the template through the normal task rules (so access, people and dates are all checked). */
  async instantiate(
    actor: Actor,
    id: string,
    body: InstantiateTaskTemplateInput,
  ): Promise<TaskDetailDto> {
    const loaded = await this.projects.run(actor, async (tx) => this.loadRow(tx, actor, id));
    const parsed = taskBlueprint.safeParse(loaded.row.blueprint);
    if (!parsed.success) {
      throw unprocessable('TASK_TEMPLATE_DAMAGED', 'The template definition is damaged');
    }
    const bp = parsed.data;
    const today = new Date().toISOString().slice(0, 10);
    const dueDate =
      body.dueDate !== undefined
        ? body.dueDate
        : bp.dueOffsetDays !== undefined
          ? occurrenceDate(today, bp.dueOffsetDays)
          : null;
    const assignees = body.assigneeMembershipIds ?? bp.assigneeMembershipIds;
    const input: CreateTaskInput = {
      title: body.title ?? bp.title,
      status: bp.status,
      priority: bp.priority,
      ...(bp.description !== undefined ? { description: bp.description } : {}),
      ...(assignees && assignees.length ? { assigneeMembershipIds: assignees } : {}),
      ...(bp.estimateMinutes !== undefined ? { estimateMinutes: bp.estimateMinutes } : {}),
      ...(bp.tags !== undefined ? { tags: bp.tags } : {}),
      ...(bp.acceptanceCriteria?.length
        ? { acceptanceCriteria: bp.acceptanceCriteria.map((text) => ({ text, done: false })) }
        : {}),
      ...(bp.checklist?.length ? { checklist: bp.checklist } : {}),
      ...(dueDate ? { dueDate } : {}),
    };
    return this.tasks.create(actor, loaded.row.projectId, input);
  }
}
