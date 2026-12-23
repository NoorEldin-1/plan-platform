import { HttpException, Injectable, Logger } from '@nestjs/common';
import { normalizeTags, TASK_LIMITS } from '@plan/validation';
import type { BulkUpdateTasksInput, TaskStatus, UpdateTaskInput } from '@plan/validation';
import type { Actor } from '../../organizations/actor.js';
import { recordChange } from '../../organizations/audit.js';
import { authorize } from '../../organizations/authz.js';
import { notFound, staleVersion } from '../../organizations/errors.js';
import { ProjectsService, projectResource } from '../../projects/index.js';
import { invalidFields } from '../tasks.errors.js';
import type { TaskRow } from '../tasks.dto.js';
import { TasksService } from '../tasks.service.js';
import { TaskTransitionsService } from '../transitions/task-transitions.service.js';
import { TRANSITION_DENIAL } from '../transitions/transition-table.js';
import { transitionDenied } from '../transitions/transitions.errors.js';

export interface BulkItemError {
  code: string;
  status: number;
  message: string;
}

export interface BulkItemResult {
  id: string;
  ok: boolean;
  /** The task's version after the changes that went through (the next `expectedVersion`). */
  version?: number;
  /** What was applied before a failure; a failed item may have been changed in part. */
  applied: string[];
  error?: BulkItemError;
}

export interface BulkResultDto {
  succeeded: number;
  failed: number;
  results: BulkItemResult[];
}

/**
 * Bulk edit (list and backlog). Each task is handled on its own, through the same services as a single edit
 * (`TasksService.update` for fields, `TaskTransitionsService` for the status): the same permission checks
 * (including participant-only grants), the same archived-project and optimistic-concurrency rules, the same
 * audit rows and notifications. One task failing never blocks the others, and the answer says which failed and why.
 * The request is limited to one project, so a task of another project (or another organization) is just "not found".
 */
@Injectable()
export class TaskBulkService {
  private readonly logger = new Logger(TaskBulkService.name);

  constructor(
    private readonly tasks: TasksService,
    private readonly transitions: TaskTransitionsService,
    private readonly projects: ProjectsService,
  ) {}

  async bulk(actor: Actor, projectId: string, input: BulkUpdateTasksInput): Promise<BulkResultDto> {
    await this.tasks.run(actor, async (tx) => {
      const project = await this.projects.loadReadable(tx, actor, projectId);
      authorize(actor.principal, 'task.read', projectResource(project));
    });

    const results: BulkItemResult[] = [];
    for (const item of input.items) {
      results.push(await this.one(actor, projectId, item, input.changes));
    }
    const failed = results.filter((r) => !r.ok);
    const changed = Object.keys(input.changes).filter((k) => k !== 'reason');
    await this.tasks.run(actor, (tx) =>
      recordChange(tx, actor, {
        operation: 'task.bulk_update',
        resourceType: 'project',
        resourceId: projectId,
        summary: {
          requested: results.length,
          succeeded: results.length - failed.length,
          failed: failed.length,
          changed,
          failures: failed.slice(0, 20).map((r) => ({ id: r.id, code: r.error?.code ?? null })),
        },
      }),
    );
    return { succeeded: results.length - failed.length, failed: failed.length, results };
  }

  /**
   * One status change, the way the board does it: handing work in goes through the submission (the reason is its
   * note), and handed-in work is completed in one move, its review starting on the way.
   */
  private async move(
    actor: Actor,
    task: Pick<TaskRow, 'id' | 'status' | 'approverMembershipId'>,
    expectedVersion: number,
    to: TaskStatus,
    reason: string | undefined,
  ): Promise<number> {
    if (to === 'submitted') {
      const handedIn = await this.transitions.submit(actor, task.id, {
        expectedVersion,
        ...(reason ? { note: reason } : {}),
        fileIds: [],
        deliverableVersionIds: [],
      });
      return handedIn.task.version;
    }
    let version = expectedVersion;
    if (task.status === 'submitted' && to === 'completed') {
      const policy = await this.tasks.run(actor, (tx) =>
        this.transitions.approvalPolicy(tx, actor.organizationId, task),
      );
      if (policy.required)
        throw transitionDenied(
          TRANSITION_DENIAL.APPROVAL_REQUIRED,
          'An approval policy applies: review the task and request its approval instead',
          { from: task.status, to },
        );
      const claimed = await this.transitions.transition(actor, task.id, {
        to: 'in_review',
        expectedVersion: version,
      });
      version = claimed.task.version;
    }
    const moved = await this.transitions.transition(actor, task.id, {
      to,
      expectedVersion: version,
      ...(reason ? { reason } : {}),
    });
    return moved.task.version;
  }

  private async one(
    actor: Actor,
    projectId: string,
    item: BulkUpdateTasksInput['items'][number],
    changes: BulkUpdateTasksInput['changes'],
  ): Promise<BulkItemResult> {
    const applied: string[] = [];
    let version = item.expectedVersion;
    try {
      const loaded = await this.tasks.run(actor, (tx) => this.tasks.loadTask(tx, actor, item.id));
      if (loaded.task.projectId !== projectId) throw notFound('Task');
      const { task } = loaded;
      if (task.version !== version) throw staleVersion('Task');

      const fields: Omit<UpdateTaskInput, 'expectedVersion'> = {};
      if (changes.priority !== undefined && changes.priority !== task.priority)
        fields.priority = changes.priority;
      if (changes.startDate !== undefined) fields.startDate = changes.startDate;
      if (changes.dueDate !== undefined) fields.dueDate = changes.dueDate;
      if (changes.assignees) {
        const current = task.assignees.map((a) => a.membershipId);
        const wanted = new Set(changes.assignees.membershipIds);
        const next =
          changes.assignees.mode === 'set'
            ? [...wanted]
            : changes.assignees.mode === 'add'
              ? [...new Set([...current, ...wanted])]
              : current.filter((m) => !wanted.has(m));
        if (next.length > TASK_LIMITS.assignees)
          throw invalidFields({
            assignees: [`a task can have at most ${TASK_LIMITS.assignees} assignees`],
          });
        if (next.length !== current.length || next.some((m) => !current.includes(m)))
          fields.assigneeMembershipIds = next;
      }
      if (changes.addTags || changes.removeTags) {
        const drop = new Set((changes.removeTags ?? []).map((t) => t.toLowerCase()));
        const next = normalizeTags([...task.tags, ...(changes.addTags ?? [])]).filter(
          (t) => !drop.has(t.toLowerCase()),
        );
        if (next.length > TASK_LIMITS.tags)
          throw invalidFields({ tags: [`a task can have at most ${TASK_LIMITS.tags} labels`] });
        if (next.length !== task.tags.length || next.some((t, i) => t !== task.tags[i]))
          fields.tags = next;
      }

      const keys = Object.keys(fields);
      if (keys.length > 0) {
        const updated = await this.tasks.update(actor, item.id, {
          ...fields,
          expectedVersion: version,
        });
        version = updated.version;
        applied.push(...keys);
      }

      if (changes.status !== undefined && changes.status !== task.status) {
        version = await this.move(actor, task, version, changes.status, changes.reason);
        applied.push('status');
      }
      return { id: item.id, ok: true, version, applied };
    } catch (error) {
      if (error instanceof HttpException) {
        const body = error.getResponse();
        const o =
          typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
        const nested = (o.error ?? o) as Record<string, unknown>;
        return {
          id: item.id,
          ok: false,
          applied,
          error: {
            status: error.getStatus(),
            code: typeof nested.code === 'string' ? nested.code : `HTTP_${error.getStatus()}`,
            message: typeof nested.message === 'string' ? nested.message : error.message,
          },
        };
      }
      this.logger.error(`bulk edit of task ${item.id} failed`, error as Error);
      return {
        id: item.id,
        ok: false,
        applied,
        error: { status: 500, code: 'INTERNAL_ERROR', message: 'The change could not be applied' },
      };
    }
  }
}
