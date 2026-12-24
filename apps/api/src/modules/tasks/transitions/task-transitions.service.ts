import { Injectable, Logger } from '@nestjs/common';
import type { Prisma, Tx } from '@plan/database';
import { realtimeRooms } from '@plan/notifications';
import { can, type Permission } from '@plan/permissions';
import { EngineError } from '@plan/workflow-engine';
import { type SubmitTaskInput, type TaskStatus, type TransitionTaskInput } from '@plan/validation';
import { RealtimeService } from '../../../realtime/realtime.service.js';
import { fromEngineError } from '../../approvals/approvals.errors.js';
import { ApprovalsService } from '../../approvals/index.js';
import type { Actor } from '../../organizations/actor.js';
import { authorize } from '../../organizations/authz.js';
import { conflict, ORG_ERROR, unprocessable } from '../../organizations/errors.js';
import { projectResource } from '../../projects/index.js';
import { projectArchived } from '../../projects/projects.errors.js';
import { taskResource, reviewsWholeProject } from '../tasks.access.js';
import { loadPeople, type PersonDto, type TaskRow } from '../tasks.dto.js';
import { TasksService, type LoadedTask } from '../tasks.service.js';
import type {
  AvailableTransitionDto,
  HistoryEntryDto,
  SubmissionDto,
  SubmitResultDto,
  TransitionResultDto,
  WorkflowDto,
} from './transitions.dto.js';
import { TransitionGuards } from './transition-guards.js';
import { TransitionNotifier } from './transition-notifier.js';
import {
  blockedFrom,
  currentRevision,
  lockTask,
  writeTransition,
  type Doer,
  type TaskFacts,
} from './transition-store.js';
import {
  TRANSITION_RULES,
  evaluateTransition,
  requiredPermissions,
  type TransitionAction,
  type TransitionChannel,
  type TransitionVerdict,
} from './transition-table.js';
import {
  acceptanceIncomplete,
  approvalPolicyMissing,
  deliverableRequired,
  isStateConflict,
  noSubmission,
  notDesignatedReviewer,
  selfReview,
  submissionItemInvalid,
  transitionDenied,
} from './transitions.errors.js';

type HistoryRow = Prisma.TaskStatusHistoryGetPayload<object>;

/** What a caller that wraps a transition (flagging a blocker) adds to it, inside the same transaction. */
export interface TransitionExtras {
  /** Extra keys for the status history row's `meta` (the transition's own keys win). */
  meta?: Record<string, unknown>;
  /** Runs after the move, history and standard notifications, in the same transaction. */
  afterMove?: (tx: Tx, ctx: { loaded: LoadedTask; version: number }) => Promise<void>;
}

interface Criterion {
  id: string;
  text: string;
  done: boolean;
}
const REVIEW_ACTIONS: ReadonlySet<TransitionAction> = new Set([
  'claim_review',
  'request_changes',
  'pass_review',
  'complete',
]);
const criteriaOf = (json: unknown): Criterion[] =>
  Array.isArray(json) ? (json as Criterion[]).filter((c) => c && typeof c.text === 'string') : [];

export const doerOf = (actor: Actor): Doer => ({
  organizationId: actor.organizationId,
  membershipId: actor.membershipId,
  userId: actor.userId,
  correlationId: actor.correlationId,
  ...(actor.channel ? { channel: actor.channel } : {}),
  ...(actor.clientName ? { clientName: actor.clientName } : {}),
});

/**
 * The task state machine (task 2.3): every status change of a task goes through here.
 *
 * Concurrency: a move is a compare-and-swap on the task's `version` (`TasksService.updateVersioned`), so of two
 * concurrent moves exactly one wins and the other gets 409 STALE_VERSION. Everything a move causes (status,
 * history row, frozen submission, approval request, audit record, outbox events, notifications) is written in
 * the SAME transaction.
 *
 * Authorization order: 404 (cannot see) -> 403 (no `task.read`) -> 409 STALE_VERSION -> 409 illegal move ->
 * 403 (missing permission for THIS move) -> 409 archived project -> 422 (reason, policy, deliverables).
 */
@Injectable()
export class TaskTransitionsService {
  private readonly logger = new Logger(TaskTransitionsService.name);

  constructor(
    private readonly tasks: TasksService,
    private readonly approvals: ApprovalsService,
    private readonly notifier: TransitionNotifier,
    private readonly guards: TransitionGuards,
    private readonly realtime: RealtimeService,
  ) {}

  // ---- policy ------------------------------------------------------------------------------------

  /**
   * Is completion gated by an approval? Yes when an active approval template for tasks exists (the organization's
   * policy) or the task names an approver. A named approver without any template is a configuration error
   * the review cannot pass (fail closed): approval gates completion.
   */
  async approvalPolicy(
    tx: Tx,
    organizationId: string,
    task: Pick<TaskRow, 'approverMembershipId'>,
  ): Promise<{ required: boolean; templateKeys: string[] }> {
    const templates = await tx.approvalTemplate.findMany({
      where: { organizationId, resourceType: 'task', archivedAt: null },
      select: { key: true },
      orderBy: { key: 'asc' },
    });
    return {
      required: templates.length > 0 || task.approverMembershipId !== null,
      templateKeys: templates.map((t) => t.key),
    };
  }

  // ---- shared helpers ----------------------------------------------------------------------------

  private async staleConflict(
    tx: Tx,
    actor: Actor,
    taskId: string,
    expectedVersion: number,
  ): Promise<never> {
    const loaded = await this.tasks.loadTask(tx, actor, taskId);
    const detail = await this.tasks.toDetail(tx, actor, loaded);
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

  /**
   * The person named as a task's reviewer, and whoever runs the project, may review the task, whatever their role in
   * the organization is.
   */
  private holds(actor: Actor, permissions: readonly Permission[], loaded: LoadedTask): boolean {
    const resource = taskResource(loaded.project, loaded.participants);
    const named =
      actor.principal.membershipType === 'internal' &&
      (loaded.task.reviewerMembershipId === actor.membershipId ||
        reviewsWholeProject(actor.principal, loaded.project));
    return permissions.every(
      (p) => (named && p === 'task.review') || can(actor.principal, p, resource),
    );
  }

  private facts(
    task: { id: string; projectId: string; code: string; title: string },
    version: number,
  ): TaskFacts {
    return { id: task.id, projectId: task.projectId, code: task.code, title: task.title, version };
  }

  /** Moves the task row (compare-and-swap on `version`) and returns the version it now has. */
  private async move(
    tx: Tx,
    actor: Actor,
    task: TaskRow,
    expectedVersion: number,
    to: TaskStatus,
    completedAt: Date | null | undefined,
  ): Promise<number> {
    await this.tasks.updateVersioned(tx, actor, task.id, expectedVersion, {
      status: to,
      ...(completedAt !== undefined ? { completedAt } : {}),
    });
    const row = await tx.task.findFirstOrThrow({
      where: { id: task.id, organizationId: actor.organizationId },
      select: { version: true },
    });
    return row.version;
  }

  private async notify(
    tx: Tx,
    actor: Actor,
    loaded: LoadedTask,
    version: number,
    h: {
      from: TaskStatus | null;
      to: TaskStatus;
      action: TransitionAction;
      reason?: string | null;
    },
  ): Promise<void> {
    const { task, project } = loaded;
    await this.notifier.notify(tx, doerOf(actor), {
      task: this.facts(task, version),
      from: h.from,
      to: h.to,
      action: h.action,
      reason: h.reason,
      assigneeMembershipIds: task.assignees.map((a) => a.membershipId),
      reviewerMembershipId: task.reviewerMembershipId,
      creatorMembershipId: task.createdByMembershipId,
      projectOwnerMembershipId: project.ownerMembershipId,
    });
  }

  private async publish(actor: Actor, taskId: string, status: TaskStatus, version: number) {
    try {
      await this.realtime.publish(
        realtimeRooms.resource(actor.organizationId, 'task', taskId),
        'task.status_changed',
        { resourceType: 'task', resourceId: taskId, status, version },
      );
    } catch (error) {
      this.logger.warn(`realtime publish failed: ${String(error)}`);
    }
  }

  /**
   * Separation of duties (spec p.5, p.17): whoever does the work or submitted the revision cannot claim, pass,
   * complete or send back the review of it. The people who run the project are the exception. A formal approval still
   * needs somebody else: the approval engine decides that.
   */
  private async assertNotOwnWork(tx: Tx, actor: Actor, loaded: LoadedTask): Promise<void> {
    const { task } = loaded;
    if (reviewsWholeProject(actor.principal, loaded.project)) return;
    if (task.assignees.some((a) => a.membershipId === actor.membershipId)) throw selfReview();
    const last = await tx.taskSubmission.findFirst({
      where: { organizationId: actor.organizationId, taskId: task.id },
      orderBy: { revision: 'desc' },
      select: { submittedByMembershipId: true },
    });
    if (last?.submittedByMembershipId === actor.membershipId) throw selfReview();
  }

  /** The designated reviewer claims the review; a project manager who can review may take it over. */
  private assertMayClaim(actor: Actor, loaded: LoadedTask): void {
    const { task, project } = loaded;
    if (reviewsWholeProject(actor.principal, project)) return;
    if (!task.reviewerMembershipId || task.reviewerMembershipId === actor.membershipId) return;
    if (!can(actor.principal, 'project.manage_members', projectResource(project)))
      throw notDesignatedReviewer();
  }

  // ---- POST /tasks/:id/transitions ---------------------------------------------------------------

  async transition(
    actor: Actor,
    taskId: string,
    input: TransitionTaskInput,
    extras: TransitionExtras = {},
  ): Promise<TransitionResultDto> {
    const out = await this.tasks.run(actor, async (tx) => {
      const loaded = await this.tasks.loadTask(tx, actor, taskId);
      const { task, project } = loaded;
      authorize(actor.principal, 'task.read', projectResource(project));
      if (task.version !== input.expectedVersion)
        return this.staleConflict(tx, actor, taskId, input.expectedVersion);

      const from = task.status;
      const to = input.to;
      const policy = await this.approvalPolicy(tx, actor.organizationId, task);
      const previousStatus =
        from === 'blocked' ? await blockedFrom(tx, actor.organizationId, taskId) : null;
      const verdict = evaluateTransition({
        from,
        to,
        channel: 'user',
        reason: input.reason,
        approvalRequired: policy.required,
        previousStatus,
      });
      const refusal = (v: Extract<TransitionVerdict, { ok: false }>): Error =>
        transitionDenied(v.code, v.message, { from, to });
      if (!verdict.ok && isStateConflict(verdict.code)) throw refusal(verdict);

      // The permission THIS move needs (task.read alone never moves anything).
      const resource = taskResource(project, loaded.participants);
      for (const permission of requiredPermissions(from, to, 'user'))
        if (!this.holds(actor, [permission], loaded))
          authorize(actor.principal, permission, resource);
      if (project.status === 'archived') throw projectArchived();
      if (!verdict.ok) throw refusal(verdict);

      const { rule } = verdict;
      if (input.reviewDueAt && rule.action !== 'claim_review')
        throw unprocessable(ORG_ERROR.VALIDATION_FAILED, 'The request is not valid', {
          fields: { reviewDueAt: ['only when claiming a review'] },
        });
      if (input.approvalTemplateKey && rule.action !== 'pass_review')
        throw unprocessable(ORG_ERROR.VALIDATION_FAILED, 'The request is not valid', {
          fields: { approvalTemplateKey: ['only when passing a review into approval'] },
        });
      if (input.reviewDueAt && new Date(input.reviewDueAt).getTime() <= Date.now())
        throw unprocessable(ORG_ERROR.VALIDATION_FAILED, 'The request is not valid', {
          fields: { reviewDueAt: ['must be in the future'] },
        });

      if (rule.action === 'claim_review') this.assertMayClaim(actor, loaded);
      if (REVIEW_ACTIONS.has(rule.action)) await this.assertNotOwnWork(tx, actor, loaded);
      const revision = await currentRevision(tx, actor.organizationId, taskId);
      if ((rule.action === 'pass_review' || rule.action === 'complete') && revision < 1)
        throw noSubmission();
      if (rule.action === 'pass_review' && policy.templateKeys.length === 0)
        throw approvalPolicyMissing();
      await this.guards.run({ tx, actor, task, from, to, action: rule.action });

      let expectedVersion = input.expectedVersion;
      let effectiveFrom: TaskStatus = from;
      let withdrawnRequestId: string | null = null;
      if (rule.action === 'cancel' && from === 'pending_approval') {
        // Close the approval first: lock order is request -> task, the same as an approver's decision, so the
        // two can never deadlock. The hook puts the task back in review; the cancellation continues from there.
        const pending = await tx.approvalRequest.findFirst({
          where: {
            organizationId: actor.organizationId,
            resourceType: 'task',
            resourceId: taskId,
            status: 'pending',
          },
          select: { id: true },
        });
        if (pending) {
          await this.approvals.cancelInTx(tx, actor, pending.id, input.reason ?? null);
          withdrawnRequestId = pending.id;
          const fresh = await lockTask(tx, actor.organizationId, taskId);
          if (!fresh || fresh.status !== 'in_review')
            return this.staleConflict(tx, actor, taskId, input.expectedVersion);
          expectedVersion = fresh.version;
          effectiveFrom = fresh.status;
        }
      }

      const completedAt = to === 'completed' ? new Date() : from === 'completed' ? null : undefined;
      const version = await this.move(tx, actor, task, expectedVersion, to, completedAt);
      const meta: Record<string, unknown> = { ...extras.meta };
      if (input.reviewDueAt) meta.reviewDueAt = new Date(input.reviewDueAt).toISOString();
      if (rule.action === 'block') meta.previousStatus = from;
      if (withdrawnRequestId) meta.withdrawnApprovalRequestId = withdrawnRequestId;
      const entry = await writeTransition(tx, doerOf(actor), {
        task: this.facts(task, version),
        from: effectiveFrom,
        to,
        action: rule.action,
        reason: input.reason,
        revision,
        approvalRequestId: withdrawnRequestId,
        meta,
      });

      if (rule.action === 'pass_review') {
        try {
          await this.approvals.submitInTx(tx, actor, {
            ...(input.approvalTemplateKey ? { templateKey: input.approvalTemplateKey } : {}),
            resourceType: 'task',
            resourceId: taskId,
            resourceRevision: revision,
            data: {},
          });
        } catch (e) {
          throw e instanceof EngineError ? fromEngineError(e) : e;
        }
      }

      const fresh = await this.tasks.loadTask(tx, actor, taskId);
      await this.notify(tx, actor, fresh, version, {
        from: effectiveFrom,
        to,
        action: rule.action,
        reason: input.reason,
      });
      if (extras.afterMove) await extras.afterMove(tx, { loaded: fresh, version });
      return {
        result: {
          task: await this.tasks.toDetail(tx, actor, fresh),
          entry: await this.toHistoryDto(tx, actor.organizationId, entry),
        } satisfies TransitionResultDto,
        status: fresh.task.status,
        version: fresh.task.version,
      };
    });
    await this.publish(actor, taskId, out.status, out.version);
    return out.result;
  }

  // ---- POST /tasks/:id/submit --------------------------------------------------------------------

  async submit(actor: Actor, taskId: string, input: SubmitTaskInput): Promise<SubmitResultDto> {
    const out = await this.tasks.run(actor, async (tx) => {
      const loaded = await this.tasks.loadTask(tx, actor, taskId);
      const { task, project } = loaded;
      authorize(actor.principal, 'task.read', projectResource(project));
      if (task.version !== input.expectedVersion)
        return this.staleConflict(tx, actor, taskId, input.expectedVersion);

      const from = task.status;
      const verdict = evaluateTransition({
        from,
        to: 'submitted',
        channel: 'submit',
        approvalRequired: false,
      });
      if (!verdict.ok)
        throw transitionDenied(verdict.code, verdict.message, { from, to: 'submitted' });
      authorize(actor.principal, 'task.submit', taskResource(project, loaded.participants));
      if (project.status === 'archived') throw projectArchived();

      // Required deliverables and acceptance criteria (spec p.5).
      const open = criteriaOf(task.acceptanceCriteria).filter((c) => !c.done);
      if (open.length > 0)
        throw acceptanceIncomplete(open.map((c) => ({ id: c.id, text: c.text })));
      const items = await this.resolveItems(tx, actor, task, input);
      await this.guards.run({ tx, actor, task, from, to: 'submitted', action: 'submit' });

      const previous = await currentRevision(tx, actor.organizationId, taskId);
      const version = await this.move(
        tx,
        actor,
        task,
        input.expectedVersion,
        'submitted',
        undefined,
      );
      const submission = await tx.taskSubmission.create({
        data: {
          organizationId: actor.organizationId,
          projectId: task.projectId,
          taskId,
          revision: previous + 1,
          submittedByMembershipId: actor.membershipId,
          note: input.note?.trim() || null,
          acceptanceSnapshot: criteriaOf(
            task.acceptanceCriteria,
          ) as unknown as Prisma.InputJsonValue,
        },
      });
      await tx.taskSubmissionItem.createMany({
        data: items.map((item, position) => ({
          organizationId: actor.organizationId,
          submissionId: submission.id,
          position,
          fileId: item.fileId,
          deliverableVersionId: item.deliverableVersionId,
          fileName: item.fileName,
          mime: item.mime,
          sizeBytes: item.sizeBytes,
          sha256: item.sha256,
        })),
      });
      const entry = await writeTransition(tx, doerOf(actor), {
        task: this.facts(task, version),
        from,
        to: 'submitted',
        action: 'submit',
        reason: input.note,
        revision: submission.revision,
        submissionId: submission.id,
        meta: { items: items.length },
      });
      const fresh = await this.tasks.loadTask(tx, actor, taskId);
      await this.notify(tx, actor, fresh, version, {
        from,
        to: 'submitted',
        action: 'submit',
        reason: input.note,
      });
      const [dto] = await this.toSubmissionDtos(tx, actor.organizationId, [submission.id]);
      return {
        result: {
          task: await this.tasks.toDetail(tx, actor, fresh),
          submission: dto!,
          entry: await this.toHistoryDto(tx, actor.organizationId, entry),
        } satisfies SubmitResultDto,
        status: fresh.task.status,
        version: fresh.task.version,
      };
    });
    await this.publish(actor, taskId, out.status, out.version);
    return out.result;
  }

  /**
   * Resolves what the submission references. Only CLEAN files attached to this task, and versions of this
   * project's deliverables, can be frozen; the database trigger enforces the same.
   */
  private async resolveItems(tx: Tx, actor: Actor, task: TaskRow, input: SubmitTaskInput) {
    const org = actor.organizationId;
    const invalid: { id: string; kind: 'file' | 'deliverableVersion'; reason: string }[] = [];
    const items = new Map<
      string,
      {
        fileId: string;
        deliverableVersionId: string | null;
        fileName: string;
        mime: string;
        sizeBytes: bigint;
        sha256: string;
      }
    >();

    const fileIds = [...new Set(input.fileIds)];
    const files = fileIds.length
      ? await tx.storedFile.findMany({
          where: {
            organizationId: org,
            id: { in: fileIds },
            resourceType: 'task',
            resourceId: task.id,
            deletedAt: null,
          },
        })
      : [];
    for (const id of fileIds) {
      const f = files.find((x) => x.id === id);
      if (!f) invalid.push({ id, kind: 'file', reason: 'not_attached_to_task' });
      else if (f.status !== 'clean')
        invalid.push({ id, kind: 'file', reason: `not_clean:${f.status}` });
      else
        items.set(f.id, {
          fileId: f.id,
          deliverableVersionId: null,
          fileName: f.fileName,
          mime: f.detectedMime ?? f.declaredMime,
          sizeBytes: f.sizeBytes,
          sha256: f.sha256,
        });
    }

    const versionIds = [...new Set(input.deliverableVersionIds)];
    if (versionIds.length) {
      const versions = await tx.deliverableVersion.findMany({
        where: { organizationId: org, id: { in: versionIds }, file: { deletedAt: null } },
        include: { file: true },
      });
      const deliverables = await tx.deliverable.findMany({
        where: {
          organizationId: org,
          projectId: task.projectId,
          id: { in: [...new Set(versions.map((v) => v.deliverableId))] },
        },
        select: { id: true },
      });
      const inProject = new Set(deliverables.map((d) => d.id));
      for (const id of versionIds) {
        const v = versions.find((x) => x.id === id);
        if (!v || !inProject.has(v.deliverableId))
          invalid.push({ id, kind: 'deliverableVersion', reason: 'not_in_project' });
        else if (v.file.status !== 'clean')
          invalid.push({ id, kind: 'deliverableVersion', reason: `not_clean:${v.file.status}` });
        else if (!items.has(v.file.id))
          items.set(v.file.id, {
            fileId: v.file.id,
            deliverableVersionId: v.id,
            fileName: v.file.fileName,
            mime: v.file.detectedMime ?? v.file.declaredMime,
            sizeBytes: v.file.sizeBytes,
            sha256: v.file.sha256,
          });
      }
    }
    if (invalid.length > 0) throw submissionItemInvalid(invalid);
    // Work without a file (a call, a decision, a setting) is handed in with a written note.
    if (items.size === 0 && !input.note?.trim()) throw deliverableRequired();
    return [...items.values()];
  }

  // ---- GET /tasks/:id/workflow -------------------------------------------------------------------

  async workflow(actor: Actor, taskId: string): Promise<WorkflowDto> {
    return this.tasks.run(actor, async (tx) => {
      const loaded = await this.tasks.loadTask(tx, actor, taskId);
      const { task, project } = loaded;
      authorize(actor.principal, 'task.read', projectResource(project));
      const org = actor.organizationId;
      const [policy, revision, historyRows, submissionRows] = await Promise.all([
        this.approvalPolicy(tx, org, task),
        currentRevision(tx, org, taskId),
        tx.taskStatusHistory.findMany({
          where: { organizationId: org, taskId },
          orderBy: { seq: 'desc' },
          take: 100,
        }),
        tx.taskSubmission.findMany({
          where: { organizationId: org, taskId },
          orderBy: { revision: 'desc' },
          take: 50,
        }),
      ]);

      const blockedRow =
        task.status === 'blocked' ? historyRows.find((h) => h.toStatus === 'blocked') : undefined;
      const reviewRow =
        task.status === 'in_review'
          ? historyRows.find((h) => h.toStatus === 'in_review' && h.action === 'claim_review')
          : undefined;
      const approvalRow =
        task.status === 'pending_approval' ||
        task.status === 'completed' ||
        task.status === 'changes_requested'
          ? await tx.approvalRequest.findFirst({
              where: { organizationId: org, resourceType: 'task', resourceId: taskId },
              orderBy: [{ resourceRevision: 'desc' }, { createdAt: 'desc' }],
              select: { id: true, status: true, resourceRevision: true },
            })
          : null;

      const people = await loadPeople(
        tx,
        org,
        [],
        [
          ...historyRows.map((h) => h.actorMembershipId),
          ...submissionRows.map((s) => s.submittedByMembershipId),
        ].filter((m): m is string => !!m),
      );
      const personOf = (id: string | null): PersonDto | null =>
        id ? (people.get(id) ?? null) : null;

      return {
        taskId,
        status: task.status,
        version: task.version,
        revision,
        approvalRequired: policy.required,
        approvalPolicyMissing: policy.required && policy.templateKeys.length === 0,
        transitions: await this.availableFor(tx, actor, loaded, policy.required),
        warnings: {
          // Spec p.5 is silent on parents: completing one with open subtasks is allowed, but flagged.
          openSubtasks: await tx.task.count({
            where: {
              organizationId: org,
              parentId: taskId,
              deletedAt: null,
              status: { notIn: ['completed', 'cancelled'] },
            },
          }),
        },
        blocked: blockedRow
          ? {
              reason: blockedRow.reason,
              previousStatus: blockedRow.fromStatus,
              at: blockedRow.createdAt.toISOString(),
              by: personOf(blockedRow.actorMembershipId),
            }
          : null,
        review: reviewRow
          ? {
              owner: personOf(reviewRow.actorMembershipId),
              claimedAt: reviewRow.createdAt.toISOString(),
              dueAt:
                typeof (reviewRow.meta as Record<string, unknown>).reviewDueAt === 'string'
                  ? ((reviewRow.meta as Record<string, unknown>).reviewDueAt as string)
                  : null,
            }
          : null,
        approval: approvalRow
          ? {
              requestId: approvalRow.id,
              status: approvalRow.status,
              resourceRevision: approvalRow.resourceRevision,
            }
          : null,
        submissions: await this.toSubmissionDtos(
          tx,
          org,
          submissionRows.map((s) => s.id),
          people,
        ),
        history: historyRows.map((h) => this.historyDto(h, people)),
      } satisfies WorkflowDto;
    });
  }

  /** The moves the caller can make right now: legal for the state AND permitted AND not vetoed by the project. */
  private async availableFor(
    tx: Tx,
    actor: Actor,
    loaded: LoadedTask,
    approvalRequired: boolean,
  ): Promise<AvailableTransitionDto[]> {
    const { task, project } = loaded;
    if (project.status === 'archived') return [];
    const previousStatus =
      task.status === 'blocked' ? await blockedFrom(tx, actor.organizationId, task.id) : null;
    const out: AvailableTransitionDto[] = [];
    for (const rule of TRANSITION_RULES) {
      if (rule.from !== task.status || rule.channel === 'engine') continue;
      const verdict = evaluateTransition({
        from: rule.from,
        to: rule.to,
        channel: rule.channel as TransitionChannel,
        reason: 'x',
        approvalRequired,
        previousStatus,
      });
      if (!verdict.ok || verdict.rule !== rule) continue;
      if (!this.holds(actor, rule.permissions, loaded)) continue;
      if (rule.action === 'claim_review') {
        try {
          this.assertMayClaim(actor, loaded);
        } catch {
          continue;
        }
      }
      if (REVIEW_ACTIONS.has(rule.action)) {
        try {
          await this.assertNotOwnWork(tx, actor, loaded);
        } catch {
          continue;
        }
      }
      out.push({
        to: rule.to,
        action: rule.action,
        channel: rule.channel,
        reasonRequired: rule.reasonRequired,
      });
    }
    return out;
  }

  // ---- DTO mapping -------------------------------------------------------------------------------

  private historyDto(h: HistoryRow, people: ReadonlyMap<string, PersonDto>): HistoryEntryDto {
    return {
      id: h.id,
      from: h.fromStatus,
      to: h.toStatus,
      action: h.action,
      actor: h.actorMembershipId ? (people.get(h.actorMembershipId) ?? null) : null,
      reason: h.reason,
      revision: h.revision,
      submissionId: h.submissionId,
      approvalRequestId: h.approvalRequestId,
      taskVersion: h.taskVersion,
      meta: (h.meta ?? {}) as Record<string, unknown>,
      createdAt: h.createdAt.toISOString(),
    };
  }

  private async toHistoryDto(
    tx: Tx,
    organizationId: string,
    h: HistoryRow,
  ): Promise<HistoryEntryDto> {
    const people = await loadPeople(
      tx,
      organizationId,
      [],
      h.actorMembershipId ? [h.actorMembershipId] : [],
    );
    return this.historyDto(h, people);
  }

  private async toSubmissionDtos(
    tx: Tx,
    organizationId: string,
    ids: readonly string[],
    knownPeople?: ReadonlyMap<string, PersonDto>,
  ): Promise<SubmissionDto[]> {
    if (ids.length === 0) return [];
    const rows = await tx.taskSubmission.findMany({
      where: { organizationId, id: { in: [...ids] } },
      orderBy: { revision: 'desc' },
    });
    const items = await tx.taskSubmissionItem.findMany({
      where: { organizationId, submissionId: { in: [...ids] } },
      orderBy: [{ submissionId: 'asc' }, { position: 'asc' }],
    });
    const people =
      knownPeople ??
      (await loadPeople(
        tx,
        organizationId,
        [],
        rows.map((r) => r.submittedByMembershipId),
      ));
    return rows.map((s) => ({
      id: s.id,
      revision: s.revision,
      submittedAt: s.submittedAt.toISOString(),
      submittedBy: people.get(s.submittedByMembershipId) ?? null,
      note: s.note,
      acceptance: criteriaOf(s.acceptanceSnapshot),
      items: items
        .filter((i) => i.submissionId === s.id)
        .map((i) => ({
          id: i.id,
          fileId: i.fileId,
          deliverableVersionId: i.deliverableVersionId,
          fileName: i.fileName,
          mime: i.mime,
          sizeBytes: Number(i.sizeBytes),
          sha256: i.sha256,
        })),
    }));
  }
}
