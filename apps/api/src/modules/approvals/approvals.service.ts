import { Inject, Injectable, Optional } from '@nestjs/common';
import { flushAfterCommit } from '../../database/after-commit.js';
import { Prisma, withTenant, type PrismaClient, type Tx } from '@plan/database';
import { can, orgResource } from '@plan/permissions';
import {
  ApprovalEngine,
  EngineError,
  parseTemplateDefinition,
  type DelegationContext,
  type EngineResult,
  type RequestState,
  type TemplateDefinition,
  type TerminalStatus,
} from '@plan/workflow-engine';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange, recordDenied } from '../organizations/audit.js';
import { authorize, holdsAnywhere } from '../organizations/authz.js';
import { forbidden, notFound } from '../organizations/errors.js';
import {
  afterCursor,
  decodeCursor,
  ORDER,
  toPage,
  type Page,
} from '../organizations/pagination.js';
import { APPROVAL_CLOCK, type ApprovalClock } from './approvals.clock.js';
import {
  DENIED_ENGINE_CODES,
  duplicateSubmission,
  fromEngineError,
  resourceNotFound,
  stepNotFound,
  staleRevision,
  templateAmbiguous,
  templateArchived,
  templateNotFound,
  templateTypeMismatch,
} from './approvals.errors.js';
import {
  ApprovalHooks,
  type ApprovalResourceHook,
  type ApprovalSubject,
} from './approvals.hooks.js';
import { ApprovalNotifier } from './approvals.notifier.js';
import {
  APPROVAL_EVENT,
  createRequestRows,
  eventsFromEffects,
  fireRequestTimers,
  insertDecisions,
  loadRequest,
  PrismaDirectory,
  saveState,
  type LoadedRequest,
  type OutboxDraft,
  type RequestEventContext,
} from '@plan/workflow-engine/store';
import type {
  CancelBody,
  DecideBody,
  InboxQuery,
  RequestListQuery,
  SubmitBody,
} from './approvals.schemas.js';

// ---------------------------------------------------------------------------
// DTOs (the HTTP contract consumed by the approvals UI, task 2.10)
// ---------------------------------------------------------------------------

export interface MemberRefDto {
  membershipId: string;
  displayName: string | null;
}

export interface ApproverDto extends MemberRefDto {
  source: string;
  status: string;
  decision: {
    decision: string;
    reason: string | null;
    actor: MemberRefDto;
    delegationId: string | null;
    decidedAt: string;
  } | null;
}

export interface StepDto {
  id: string;
  index: number;
  key: string;
  name: string;
  status: string;
  rule: { mode: string; required?: number };
  activationResult: unknown;
  ruleResult: unknown;
  exceptionRouted: boolean;
  unroutable: boolean;
  activatedAt: string | null;
  dueAt: string | null;
  completedAt: string | null;
  remindedAt: string | null;
  escalatedAt: string | null;
  approvers: ApproverDto[];
}

export interface DecisionDto {
  id: string;
  stepId: string;
  stepIndex: number;
  approver: MemberRefDto;
  actor: MemberRefDto;
  delegationId: string | null;
  decision: string;
  reason: string | null;
  resourceRevision: number;
  requestVersion: number;
  ruleResult: unknown;
  createdAt: string;
}

export interface RequestSummaryDto {
  id: string;
  status: string;
  resourceType: string;
  resourceId: string;
  resourceRevision: number;
  templateId: string;
  templateKey: string;
  templateVersion: number;
  submitter: MemberRefDto;
  currentStep: { index: number; key: string; name: string; dueAt: string | null } | null;
  supersedesRequestId: string | null;
  createdAt: string;
  closedAt: string | null;
  /** What the request is about, in both UI languages; null when the resource's module does not name it. */
  subject: ApprovalSubject | null;
}

export interface RequestDto extends RequestSummaryDto {
  version: number;
  data: Record<string, unknown>;
  finalReason: string | null;
  closedBy: MemberRefDto | null;
  updatedAt: string;
  steps: StepDto[];
  decisions: DecisionDto[];
  /** Every request ever made for this resource, oldest first (revision history / diff). */
  revisions: { id: string; resourceRevision: number; status: string; createdAt: string }[];
  progress: { completed: number; total: number };
  my: {
    /** The caller may decide right now (directly or as a delegate). */
    canDecide: boolean;
    approverMembershipId: string | null;
    viaDelegationId: string | null;
    canCancel: boolean;
  };
}

export interface InboxItemDto {
  approverMembershipId: string;
  viaDelegationId: string | null;
  assignedAt: string;
  request: Pick<
    RequestSummaryDto,
    | 'id'
    | 'resourceType'
    | 'resourceId'
    | 'resourceRevision'
    | 'templateKey'
    | 'submitter'
    | 'createdAt'
    | 'subject'
  >;
  step: {
    id: string;
    index: number;
    key: string;
    name: string;
    dueAt: string | null;
    overdue: boolean;
  };
}

export interface SubmitOptions {
  /** Public API entry: reserved resource types are refused. */
  viaApi?: boolean;
  /** Trusted modules only: the exact approval definition of this request (validated like a template's). */
  definition?: unknown;
  /** Trusted modules only: members who may not decide this request, next to those the resource hook excludes. */
  excludedApproverIds?: readonly string[];
}

export interface SubmitInput {
  templateId?: string | undefined;
  templateKey?: string | undefined;
  resourceType: string;
  resourceId: string;
  resourceRevision: number;
  data?: Record<string, unknown> | undefined;
}

export interface TimerRunResult {
  processed: number;
  reminders: number;
  escalations: number;
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

@Injectable()
export class ApprovalsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly hooks: ApprovalHooks,
    @Inject(APPROVAL_CLOCK) private readonly clock: ApprovalClock,
    /** Absent in the engine-only tests: requests then raise no notifications. */
    @Optional() private readonly notifier?: ApprovalNotifier,
  ) {}

  private async tx<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    let last: Tx | undefined;
    const result = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) => {
        last = tx;
        return fn(tx);
      },
      { db: this.db },
    );
    await flushAfterCommit(last); // only a committed transaction gets here
    return result;
  }

  private engine(tx: Tx, actor: Actor): ApprovalEngine {
    return new ApprovalEngine(new PrismaDirectory(tx, actor.organizationId), () =>
      this.clock.now(),
    );
  }

  // -------------------------------------------------------------------------
  // Submission
  // -------------------------------------------------------------------------

  /** HTTP/API entry: own transaction. */
  async submit(actor: Actor, body: SubmitBody | SubmitInput): Promise<RequestDto> {
    if (!holdsAnywhere(actor.principal, 'approval.request')) throw forbidden();
    return this.submitTrusted(actor, body, { viaApi: true });
  }

  /**
   * Submission for a caller that authorized the action on the resource itself (the client portal: a project
   * manager with `client.manage_access` asks the client to decide on a shared deliverable revision). The engine
   * rules (revision match against the resource hook, duplicates, supersession, template) still apply.
   */
  async submitTrusted(
    actor: Actor,
    body: SubmitBody | SubmitInput,
    opts: SubmitOptions = {},
  ): Promise<RequestDto> {
    try {
      return await this.tx(actor, async (tx) => {
        const id = await this.submitInTx(tx, actor, body, opts);
        return this.detail(tx, actor, id, { enforceVisibility: false });
      });
    } catch (e) {
      throw this.mapEngineError(e);
    }
  }

  /**
   * Submission INSIDE the caller's transaction (`tx` must carry the tenant context, i.e. come from
   * `withTenant`). Modules that own the resource (tasks 2.3, timesheets) call this so that their own
   * state change and the approval request commit or roll back together. Returns the request id.
   *
   * The caller is responsible for its own authorization on the resource (e.g. `task.submit`);
   * this method enforces the engine rules (revision, duplicates, supersession, template, hook).
   */
  async submitInTx(
    tx: Tx,
    actor: Actor,
    input: SubmitInput,
    opts: SubmitOptions = {},
  ): Promise<string> {
    const template = await this.resolveTemplate(tx, actor, input);
    if (opts.viaApi && this.hooks.isReservedForOwner(template.resourceType)) throw forbidden();
    const version = await tx.approvalTemplateVersion.findFirst({
      where: {
        organizationId: actor.organizationId,
        templateId: template.id,
        version: template.latestVersion,
      },
    });
    if (!version) throw templateNotFound();
    // The owning module may route this ONE request to specific approvers instead of the template's own.
    const definition = parseTemplateDefinition(opts.definition ?? version.definition);

    // Serialize submissions per resource (supersede + duplicate checks are read-then-write).
    const lockKey = `${actor.organizationId}:${template.resourceType}:${input.resourceId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;

    const hook = this.hooks.get(template.resourceType);
    const ref = {
      organizationId: actor.organizationId,
      resourceType: template.resourceType,
      resourceId: input.resourceId,
    };
    let data: Record<string, unknown> = { ...(input.data ?? {}) };
    if (hook?.getSnapshot) {
      const snapshot = await hook.getSnapshot(tx, ref);
      if (!snapshot) throw resourceNotFound();
      if (snapshot.revision !== input.resourceRevision) {
        throw staleRevision({
          currentRevision: snapshot.revision,
          received: input.resourceRevision,
        });
      }
      // Data that comes from the resource itself wins over anything the submitter typed.
      data = { ...data, ...(snapshot.data ?? {}) };
      // Scope of the resource (role approvers at workspace / project level): only the resource module may say.
      delete data.workspaceId;
      delete data.projectId;
      const workspaceId = snapshot.scope?.workspaceId ?? snapshot.data?.workspaceId;
      const projectId = snapshot.scope?.projectId ?? snapshot.data?.projectId;
      if (workspaceId) data.workspaceId = workspaceId;
      if (projectId) data.projectId = projectId;
    }
    if (opts.excludedApproverIds?.length) {
      const own = Array.isArray(data.excludedApproverIds) ? data.excludedApproverIds : [];
      data.excludedApproverIds = [...new Set([...own, ...opts.excludedApproverIds])];
    }
    if (hook?.beforeSubmit) {
      await hook.beforeSubmit({
        ...ref,
        tx,
        resourceRevision: input.resourceRevision,
        submitterMembershipId: actor.membershipId,
        templateKey: template.key,
      });
    }

    const prior = await tx.approvalRequest.findMany({
      where: {
        organizationId: actor.organizationId,
        resourceType: template.resourceType,
        resourceId: input.resourceId,
      },
      select: { id: true, status: true, resourceRevision: true },
      orderBy: [{ resourceRevision: 'desc' }, { createdAt: 'desc' }],
    });
    const latest = prior[0]?.resourceRevision;
    if (latest !== undefined && input.resourceRevision < latest) {
      throw staleRevision({ latestSubmittedRevision: latest, received: input.resourceRevision });
    }
    const same = prior.find(
      (p) =>
        p.resourceRevision === input.resourceRevision &&
        p.status !== 'cancelled' &&
        p.status !== 'superseded',
    );
    if (same) throw duplicateSubmission(same.id, same.status);

    // A newer revision replaces the pending request for an older one.
    const pending = prior.find((p) => p.status === 'pending');
    if (pending) {
      await this.supersede(tx, actor, pending.id, 'A newer revision was submitted for approval');
    }

    const started = await this.engine(tx, actor).start({
      id: crypto.randomUUID(),
      resourceType: template.resourceType,
      resourceRevision: input.resourceRevision,
      submitterId: actor.membershipId,
      data,
      definition,
    });
    const requestId = await createRequestRows(
      tx,
      {
        organizationId: actor.organizationId,
        templateId: template.id,
        templateVersionId: version.id,
        templateVersion: version.version,
        templateKey: template.key,
        resourceType: template.resourceType,
        resourceId: input.resourceId,
        resourceRevision: input.resourceRevision,
        submitterMembershipId: actor.membershipId,
        supersedesRequestId: pending?.id ?? null,
        correlationId: actor.correlationId ?? null,
        data,
        definition,
      },
      started.state,
    );

    const ctx = this.eventContext(
      {
        id: requestId,
        templateKey: template.key,
        templateVersion: version.version,
        resourceType: template.resourceType,
        resourceId: input.resourceId,
        resourceRevision: input.resourceRevision,
        submitterMembershipId: actor.membershipId,
      },
      1,
      actor.membershipId,
    );
    await this.writeOutbox(tx, actor, requestId, 1, [
      {
        eventType: APPROVAL_EVENT.SUBMITTED,
        payload: {
          requestId,
          eventKey: `${requestId}:1:submitted`,
          resourceType: ctx.resourceType,
          resourceId: ctx.resourceId,
          resourceRevision: ctx.resourceRevision,
          templateKey: ctx.templateKey,
          templateVersion: ctx.templateVersion,
          submitterMembershipId: ctx.submitterMembershipId,
          supersedesRequestId: pending?.id ?? null,
        },
      },
      ...eventsFromEffects(started.effects, ctx, started.state),
    ]);
    await this.audit(tx, actor, 'approval.request.submit', requestId, {
      after: {
        resourceType: template.resourceType,
        resourceId: input.resourceId,
        resourceRevision: input.resourceRevision,
        template: `${template.key}@${version.version}`,
        status: started.state.status,
      },
    });

    // Every step was conditional and skipped: the request is approved outright.
    if (started.state.status !== 'pending') {
      await this.runOutcome(tx, actor, hook, {
        requestId,
        outcome: started.state.status as TerminalStatus,
        state: started.state,
        ctx,
        actorMembershipId: null,
      });
    }
    return requestId;
  }

  private async resolveTemplate(tx: Tx, actor: Actor, input: SubmitInput) {
    if (input.templateId) {
      const template = await tx.approvalTemplate.findFirst({
        where: { id: input.templateId, organizationId: actor.organizationId },
      });
      if (!template) throw templateNotFound();
      if (template.resourceType !== input.resourceType) {
        throw templateTypeMismatch(template.resourceType, input.resourceType);
      }
      if (template.archivedAt) throw templateArchived();
      return template;
    }
    const candidates = await tx.approvalTemplate.findMany({
      where: {
        organizationId: actor.organizationId,
        resourceType: input.resourceType,
        archivedAt: null,
        ...(input.templateKey ? { key: input.templateKey } : {}),
      },
      orderBy: { key: 'asc' },
    });
    if (candidates.length === 0) throw templateNotFound();
    if (candidates.length > 1) throw templateAmbiguous(candidates.map((c) => c.key));
    return candidates[0]!;
  }

  // -------------------------------------------------------------------------
  // Decisions
  // -------------------------------------------------------------------------

  async decide(actor: Actor, requestId: string, body: DecideBody): Promise<RequestDto> {
    if (!holdsAnywhere(actor.principal, 'approval.decide')) throw forbidden();
    return this.decideTrusted(actor, requestId, body);
  }

  /**
   * The decision itself, for a caller whose right to decide on THIS request was established by its own module
   * (the client portal: external identities hold no internal permission, so `holdsAnywhere` can never pass for them).
   * The engine still enforces that the actor is an assigned approver, one decision per step, separation of duties
   * and stale-revision protection. `guard` runs inside the decision's transaction, after the request is locked and
   * before the engine decides: it must throw to refuse (e.g. the client's access was revoked a moment ago).
   * `admit` lets an actor who is not an assigned approver decide the active step, with the authority of an escalation
   * approver (their decision settles it): for a module whose own rules put that person above the step, such as a
   * project's owner and managers on the gates of their project. Never pass it on the word of the client.
   */
  async decideTrusted(
    actor: Actor,
    requestId: string,
    body: DecideBody,
    guard?: (tx: Tx) => Promise<void>,
    admit = false,
  ): Promise<RequestDto> {
    try {
      const outcome = await this.tx(actor, async (tx) => {
        const loaded = await loadRequest(tx, actor.organizationId, requestId, { lock: true });
        if (!loaded) throw notFound('Approval request');
        if (guard) await guard(tx);

        // Stale-revision protection against the LIVE resource: if it moved past the frozen revision,
        // the request is superseded and nothing is released, whatever the approver decided.
        const hook = this.hooks.get(loaded.row.resourceType);
        if (hook?.getSnapshot && loaded.state.status === 'pending') {
          const snapshot = await hook.getSnapshot(tx, {
            organizationId: actor.organizationId,
            resourceType: loaded.row.resourceType,
            resourceId: loaded.row.resourceId,
          });
          if (!snapshot || snapshot.revision !== loaded.row.resourceRevision) {
            await this.supersede(
              tx,
              actor,
              requestId,
              'The resource moved past the submitted revision',
              loaded,
            );
            return {
              kind: 'stale' as const,
              details: {
                currentRevision: snapshot?.revision ?? null,
                requestRevision: loaded.row.resourceRevision,
              },
            };
          }
        }

        let stepIndex: number | undefined;
        if (body.stepId) {
          stepIndex = [...loaded.stepIds].find(([, id]) => id === body.stepId)?.[0];
          if (stepIndex === undefined) throw stepNotFound();
        }
        const delegations = await this.delegationsOf(tx, actor, body.onBehalfOf);
        const admitted = admit && (await this.admitApprover(tx, actor, loaded));

        const result = await this.engine(tx, actor).decide(loaded.state, {
          actorId: actor.membershipId,
          resourceRevision: body.resourceRevision,
          decision: body.decision,
          reason: body.reason ?? null,
          onBehalfOf: body.onBehalfOf,
          delegations,
          stepIndex,
        });
        await this.persist(tx, actor, loaded, result, actor.membershipId, {
          operation: `approval.decision.${body.decision}`,
          summary: {
            stepIndex: loaded.state.currentStepIndex,
            decision: body.decision,
            onBehalfOf: body.onBehalfOf ?? null,
            outcome: result.state.status,
            ...(admitted ? { admitted: true } : {}),
          },
        });
        return { kind: 'ok' as const, id: requestId };
      });
      if (outcome.kind === 'stale') throw staleRevision(outcome.details);
      return await this.tx(actor, (tx) =>
        this.detail(tx, actor, outcome.id, { enforceVisibility: false }),
      );
    } catch (e) {
      if (e instanceof EngineError && DENIED_ENGINE_CODES.has(e.code)) {
        await recordDenied(this.db, actor, {
          operation: `approval.decision.${body.decision}`,
          resourceType: 'approval_request',
          resourceId: requestId,
          summary: { code: e.code, onBehalfOf: body.onBehalfOf ?? null },
        });
      }
      throw this.mapEngineError(e);
    }
  }

  /** Adds the actor to the active step of a locked request, unless they are on it already. True when added. */
  private async admitApprover(tx: Tx, actor: Actor, loaded: LoadedRequest): Promise<boolean> {
    const index = loaded.state.currentStepIndex;
    if (loaded.state.status !== 'pending' || index === null) return false;
    const step = loaded.state.steps[index];
    const stepId = loaded.stepIds.get(index);
    if (!step || !stepId) return false;
    if (step.approvers.some((a) => a.membershipId === actor.membershipId)) return false;
    await tx.approvalStepApprover.create({
      data: {
        organizationId: actor.organizationId,
        requestId: loaded.row.id,
        stepId,
        membershipId: actor.membershipId,
        source: 'escalation',
        status: 'pending',
      },
    });
    step.approvers.push({
      membershipId: actor.membershipId,
      source: 'escalation',
      status: 'pending',
      decision: null,
    });
    return true;
  }

  async cancel(actor: Actor, requestId: string, body: CancelBody): Promise<RequestDto> {
    try {
      await this.tx(actor, async (tx) => {
        const loaded = await loadRequest(tx, actor.organizationId, requestId, { lock: true });
        if (!loaded) throw notFound('Approval request');
        const isSubmitter = loaded.row.submitterMembershipId === actor.membershipId;
        const isManager = can(
          actor.principal,
          'approval.manage_templates',
          orgResource(actor.organizationId),
        );
        if (!isSubmitter && !isManager) throw forbidden();
        const result = this.engine(tx, actor).cancel(loaded.state, {
          actorId: actor.membershipId,
          reason: body.reason ?? null,
        });
        await this.persist(tx, actor, loaded, result, actor.membershipId, {
          operation: 'approval.request.cancel',
          summary: { reason: body.reason ?? null, by: isSubmitter ? 'submitter' : 'manager' },
        });
      });
      return await this.get(actor, requestId);
    } catch (e) {
      throw this.mapEngineError(e);
    }
  }

  /**
   * Cancels a pending request INSIDE the caller's transaction, for a resource module that closes the resource the
   * request is about (a cancelled task). The caller has authorized the action on the resource; the resource hook
   * still sees the `cancelled` outcome. Throws REQUEST_NOT_PENDING when the request was decided meanwhile.
   */
  async cancelInTx(tx: Tx, actor: Actor, requestId: string, reason: string | null): Promise<void> {
    try {
      const loaded = await loadRequest(tx, actor.organizationId, requestId, { lock: true });
      if (!loaded) throw notFound('Approval request');
      const result = this.engine(tx, actor).cancel(loaded.state, {
        actorId: actor.membershipId,
        reason,
      });
      await this.persist(tx, actor, loaded, result, actor.membershipId, {
        operation: 'approval.request.cancel',
        summary: { reason, by: 'resource' },
      });
    } catch (e) {
      throw this.mapEngineError(e);
    }
  }

  /**
   * Cancels every pending request about the given resources INSIDE the caller's transaction (their project is being
   * archived or deleted). Returns how many were ended.
   */
  async cancelAllInTx(
    tx: Tx,
    actor: Actor,
    resourceType: string,
    resourceIds: readonly string[],
    reason: string,
  ): Promise<number> {
    if (resourceIds.length === 0) return 0;
    const rows = await tx.approvalRequest.findMany({
      where: {
        organizationId: actor.organizationId,
        resourceType,
        resourceId: { in: [...resourceIds] },
        status: 'pending',
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    for (const row of rows) await this.cancelInTx(tx, actor, row.id, reason);
    return rows.length;
  }

  /** Pending requests about something in a deleted project: nobody can act on them any more. */
  private async ofDeletedProjects(tx: Tx, organizationId: string): Promise<string[]> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT r."id" FROM "approval_requests" r
        JOIN "projects" p ON p."organization_id" = r."organization_id" AND p."id"::text = r."data"->>'projectId'
       WHERE r."organization_id" = ${organizationId}::uuid AND r."status" = 'pending' AND p."deleted_at" IS NOT NULL`;
    return rows.map((r) => r.id);
  }

  /**
   * Takes one undecided approver out of a pending request's active step, INSIDE the caller's transaction (the
   * resource module removed that person's access to the resource). The engine re-evaluates the step from its
   * original rule: it stays pending, completes when already satisfied, or is routed to the template's exception
   * owner (never rejected). Escalation approvers are not withdrawn. No-op (no version bump) when the request is not
   * pending, the member is not an undecided approver of the active step, or `only` does not match the request's
   * resource type / the active step's key.
   */
  async withdrawApproverInTx(
    tx: Tx,
    actor: Actor,
    requestId: string,
    membershipId: string,
    reason: string | null,
    only: { resourceType?: string; stepKey?: string } = {},
  ): Promise<void> {
    try {
      const loaded = await loadRequest(tx, actor.organizationId, requestId, { lock: true });
      if (!loaded || loaded.state.status !== 'pending' || loaded.state.currentStepIndex === null)
        return;
      if (only.resourceType && loaded.row.resourceType !== only.resourceType) return;
      const step = loaded.state.definition.steps[loaded.state.currentStepIndex];
      if (only.stepKey && step?.key !== only.stepKey) return;
      const result = await this.engine(tx, actor).withdrawApprover(loaded.state, {
        membershipId,
        actorId: actor.membershipId,
        reason,
      });
      if (result.effects.length === 0) return;
      await this.persist(tx, actor, loaded, result, actor.membershipId, {
        operation: 'approval.approver.withdraw',
        summary: { membershipId, reason },
      });
    } catch (e) {
      throw this.mapEngineError(e);
    }
  }

  /** Supersedes a pending request (a newer revision replaces it). Runs in the caller's transaction. */
  private async supersede(
    tx: Tx,
    actor: Actor,
    requestId: string,
    reason: string,
    preloaded?: LoadedRequest,
  ): Promise<void> {
    const loaded =
      preloaded ?? (await loadRequest(tx, actor.organizationId, requestId, { lock: true }));
    if (!loaded) throw notFound('Approval request');
    const result = this.engine(tx, actor).supersede(loaded.state, {
      actorId: actor.membershipId,
      reason,
    });
    await this.persist(tx, actor, loaded, result, actor.membershipId, {
      operation: 'approval.request.supersede',
      summary: { reason },
    });
  }

  /**
   * Persists an engine result in the caller's transaction: decisions, state, outbox, audit and (on a
   * terminal outcome) the resource-transition hook. All of it commits or rolls back together.
   */
  private async persist(
    tx: Tx,
    actor: Actor,
    loaded: LoadedRequest,
    result: EngineResult,
    actorMembershipId: string | null,
    audit: { operation: string; summary: Record<string, unknown> },
  ): Promise<void> {
    await insertDecisions(tx, loaded, result.effects);
    const version = await saveState(tx, loaded, result.state);
    const ctx = this.eventContext(loaded.row, version, actorMembershipId);
    await this.writeOutbox(
      tx,
      actor,
      loaded.row.id,
      version,
      eventsFromEffects(result.effects, ctx, result.state),
    );
    await this.audit(tx, actor, audit.operation, loaded.row.id, audit.summary);

    const closed = result.effects.find((e) => e.type === 'request_closed');
    if (closed && closed.type === 'request_closed') {
      await this.runOutcome(tx, actor, this.hooks.get(loaded.row.resourceType), {
        requestId: loaded.row.id,
        outcome: closed.status,
        state: result.state,
        ctx,
        actorMembershipId,
      });
    }
  }

  private async runOutcome(
    tx: Tx,
    actor: Actor,
    hook: ApprovalResourceHook | undefined,
    args: {
      requestId: string;
      outcome: TerminalStatus;
      state: RequestState;
      ctx: RequestEventContext;
      actorMembershipId: string | null;
    },
  ): Promise<void> {
    if (!hook) return;
    await hook.onOutcome({
      tx,
      organizationId: actor.organizationId,
      resourceType: args.ctx.resourceType,
      resourceId: args.ctx.resourceId,
      requestId: args.requestId,
      outcome: args.outcome,
      resourceRevision: args.ctx.resourceRevision,
      templateKey: args.ctx.templateKey,
      templateVersion: args.ctx.templateVersion,
      actorMembershipId: args.actorMembershipId,
      reason: args.state.finalReason,
      data: args.state.data,
      occurredAt: args.state.closedAt ?? this.clock.now(),
    });
  }

  // -------------------------------------------------------------------------
  // Reminders and escalation
  // -------------------------------------------------------------------------

  /**
   * Fires due reminders and escalations for the organization (each at most once per step). Escalation
   * keeps the request pending: it only adds an approver and notifies. Called by a scheduler (worker)
   * or an administrator; every request is processed in its own transaction.
   */
  async processTimers(actor: Actor): Promise<TimerRunResult> {
    authorize(actor.principal, 'approval.manage_templates', orgResource(actor.organizationId));
    const now = this.clock.now();
    const due = await this.tx(actor, (tx) =>
      tx.approvalRequestStep.findMany({
        where: {
          organizationId: actor.organizationId,
          status: 'active',
          request: { status: 'pending' },
          OR: [
            { reminderAt: { lte: now }, remindedAt: null },
            { escalationAt: { lte: now }, escalatedAt: null },
          ],
        },
        select: { requestId: true },
        orderBy: { dueAt: 'asc' },
        take: 200,
      }),
    );
    const result: TimerRunResult = { processed: 0, reminders: 0, escalations: 0 };
    for (const requestId of new Set(due.map((d) => d.requestId))) {
      await this.tx(actor, async (tx) => {
        const fired = await fireRequestTimers(tx, actor.organizationId, requestId, {
          now,
          actor: { userId: actor.userId, correlationId: actor.correlationId ?? null },
        });
        if (!fired.fired) return;
        result.processed += 1;
        result.reminders += fired.reminders;
        result.escalations += fired.escalations;
      });
    }
    return result;
  }

  // -------------------------------------------------------------------------
  // Queries
  // -------------------------------------------------------------------------

  async get(actor: Actor, requestId: string): Promise<RequestDto> {
    return this.tx(actor, (tx) => this.detail(tx, actor, requestId, { enforceVisibility: true }));
  }

  /** Requests visible to the caller (see `scope`). */
  async list(actor: Actor, query: RequestListQuery): Promise<Page<RequestSummaryDto>> {
    const seeAll = can(actor.principal, 'approval.read', orgResource(actor.organizationId));
    if (query.scope === 'all' && !seeAll) throw forbidden();
    const cursor = decodeCursor(query.cursor);
    return this.tx(actor, async (tx) => {
      const rows = await tx.approvalRequest.findMany({
        where: {
          organizationId: actor.organizationId,
          ...(query.scope === 'mine' ? { submitterMembershipId: actor.membershipId } : {}),
          ...(query.scope === 'assigned'
            ? { approvers: { some: { membershipId: actor.membershipId } } }
            : {}),
          ...(query.status ? { status: query.status } : {}),
          ...(query.resourceType ? { resourceType: query.resourceType } : {}),
          ...(query.resourceId ? { resourceId: query.resourceId } : {}),
          AND: [afterCursor(cursor)],
        },
        orderBy: ORDER,
        take: query.limit + 1,
        include: { steps: { orderBy: { stepIndex: 'asc' } } },
      });
      const page = toPage(rows, query.limit);
      const names = await this.names(
        tx,
        actor,
        page.items.map((r) => r.submitterMembershipId),
      );
      const subjects = await this.hooks.describe(tx, actor.organizationId, page.items);
      return {
        items: page.items.map((r) => {
          const current = r.currentStepIndex === null ? undefined : r.steps[r.currentStepIndex];
          return this.summary(r, names, current, subjects);
        }),
        nextCursor: page.nextCursor,
      };
    });
  }

  /** Work waiting on the caller: steps where they (or a member who delegated to them) must decide. */
  async inbox(actor: Actor, query: InboxQuery): Promise<Page<InboxItemDto>> {
    const now = this.clock.now();
    const cursor = decodeCursor(query.cursor);
    return this.tx(actor, async (tx) => {
      const delegations = query.includeDelegated
        ? await tx.approvalDelegation.findMany({
            where: {
              organizationId: actor.organizationId,
              delegateMembershipId: actor.membershipId,
              revokedAt: null,
              startsAt: { lte: now },
              endsAt: { gt: now },
            },
          })
        : [];
      const viaByApprover = new Map(delegations.map((d) => [d.delegatorMembershipId, d]));
      const gone = await this.ofDeletedProjects(tx, actor.organizationId);
      const rows = await tx.approvalStepApprover.findMany({
        where: {
          organizationId: actor.organizationId,
          status: 'pending',
          membershipId: { in: [actor.membershipId, ...viaByApprover.keys()] },
          step: {
            status: 'active',
            ...(query.overdue === true ? { dueAt: { lt: now } } : {}),
            ...(query.overdue === false ? { OR: [{ dueAt: null }, { dueAt: { gte: now } }] } : {}),
          },
          request: {
            status: 'pending',
            ...(gone.length ? { id: { notIn: gone } } : {}),
            ...(query.resourceType ? { resourceType: query.resourceType } : {}),
            // Separation of duties: the submitter never sees their own request as work, neither directly
            // nor as a delegate (unless the template explicitly switched the rule off).
            OR: [
              { submitterMembershipId: { not: actor.membershipId } },
              { definition: { path: ['separationOfDuties'], equals: false } },
            ],
          },
          AND: [afterCursor(cursor)],
        },
        orderBy: ORDER,
        take: query.limit + 1,
        include: { step: true, request: true },
      });
      const page = toPage(rows, query.limit);
      const names = await this.names(
        tx,
        actor,
        page.items.map((r) => r.request.submitterMembershipId),
      );
      const subjects = await this.hooks.describe(
        tx,
        actor.organizationId,
        page.items.map((r) => r.request),
      );
      const items = page.items.flatMap((a): InboxItemDto[] => {
        const direct = a.membershipId === actor.membershipId;
        const via = direct ? undefined : viaByApprover.get(a.membershipId);
        // A delegation that does not cover this resource type is not an assignment for the caller.
        if (
          !direct &&
          (!via ||
            (via.resourceTypes.length > 0 && !via.resourceTypes.includes(a.request.resourceType)))
        ) {
          return [];
        }
        return [
          {
            approverMembershipId: a.membershipId,
            viaDelegationId: via?.id ?? null,
            assignedAt: a.createdAt.toISOString(),
            request: {
              id: a.request.id,
              resourceType: a.request.resourceType,
              resourceId: a.request.resourceId,
              resourceRevision: a.request.resourceRevision,
              templateKey: a.request.templateKey,
              submitter: this.ref(names, a.request.submitterMembershipId),
              createdAt: a.request.createdAt.toISOString(),
              subject: subjects.get(`${a.request.resourceType}:${a.request.resourceId}`) ?? null,
            },
            step: {
              id: a.step.id,
              index: a.step.stepIndex,
              key: a.step.stepKey,
              name: a.step.name,
              dueAt: iso(a.step.dueAt),
              overdue: a.step.dueAt !== null && a.step.dueAt.getTime() < now.getTime(),
            },
          },
        ];
      });
      return { items, nextCursor: page.nextCursor };
    });
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private mapEngineError(e: unknown): unknown {
    return e instanceof EngineError ? fromEngineError(e) : e;
  }

  private async delegationsOf(
    tx: Tx,
    actor: Actor,
    onBehalfOf: string | undefined,
  ): Promise<DelegationContext[]> {
    if (!onBehalfOf || onBehalfOf === actor.membershipId) return [];
    const rows = await tx.approvalDelegation.findMany({
      where: {
        organizationId: actor.organizationId,
        delegateMembershipId: actor.membershipId,
        delegatorMembershipId: onBehalfOf,
      },
    });
    return rows.map((d) => ({
      id: d.id,
      delegatorId: d.delegatorMembershipId,
      delegateId: d.delegateMembershipId,
      startsAt: d.startsAt,
      endsAt: d.endsAt,
      revokedAt: d.revokedAt,
      resourceTypes: d.resourceTypes,
    }));
  }

  private eventContext(
    row: {
      id: string;
      templateKey: string;
      templateVersion: number;
      resourceType: string;
      resourceId: string;
      resourceRevision: number;
      submitterMembershipId: string;
    },
    version: number,
    actorMembershipId: string | null,
  ): RequestEventContext {
    return {
      requestId: row.id,
      version,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      resourceRevision: row.resourceRevision,
      templateKey: row.templateKey,
      templateVersion: row.templateVersion,
      submitterMembershipId: row.submitterMembershipId,
      actorMembershipId,
    };
  }

  private async writeOutbox(
    tx: Tx,
    actor: Actor,
    requestId: string,
    version: number,
    drafts: OutboxDraft[],
  ): Promise<void> {
    if (drafts.length === 0) return;
    await tx.outboxEvent.createMany({
      data: drafts.map((d) => ({
        organizationId: actor.organizationId,
        eventType: d.eventType,
        resourceId: requestId,
        revision: version,
        payload: d.payload as Prisma.InputJsonValue,
        correlationId: actor.correlationId ?? null,
      })),
    });
    // Same transaction: who must decide, and who is told the outcome, commits or rolls back with the events.
    await this.notifier?.afterEvents(
      tx,
      {
        organizationId: actor.organizationId,
        correlationId: actor.correlationId,
        actorMembershipId: actor.membershipId,
      },
      drafts,
    );
  }

  private audit(
    tx: Tx,
    actor: Actor,
    operation: string,
    requestId: string,
    summary: Record<string, unknown>,
  ): Promise<void> {
    return recordChange(tx, actor, {
      operation,
      resourceType: 'approval_request',
      resourceId: requestId,
      summary: summary as Prisma.InputJsonValue,
    });
  }

  private async names(
    tx: Tx,
    actor: Actor,
    ids: readonly (string | null)[],
  ): Promise<Map<string, string | null>> {
    const wanted = [...new Set(ids.filter((i): i is string => !!i))];
    if (wanted.length === 0) return new Map();
    const rows = await tx.membership.findMany({
      where: { organizationId: actor.organizationId, id: { in: wanted } },
      select: { id: true, user: { select: { displayName: true } } },
    });
    return new Map(rows.map((r) => [r.id, r.user.displayName]));
  }

  private ref(names: Map<string, string | null>, id: string): MemberRefDto {
    return { membershipId: id, displayName: names.get(id) ?? null };
  }

  private summary(
    r: {
      id: string;
      status: string;
      resourceType: string;
      resourceId: string;
      resourceRevision: number;
      templateId: string;
      templateKey: string;
      templateVersion: number;
      submitterMembershipId: string;
      supersedesRequestId: string | null;
      createdAt: Date;
      closedAt: Date | null;
    },
    names: Map<string, string | null>,
    current: { stepIndex: number; stepKey: string; name: string; dueAt: Date | null } | undefined,
    subjects: Map<string, ApprovalSubject>,
  ): RequestSummaryDto {
    return {
      id: r.id,
      status: r.status,
      resourceType: r.resourceType,
      resourceId: r.resourceId,
      resourceRevision: r.resourceRevision,
      templateId: r.templateId,
      templateKey: r.templateKey,
      templateVersion: r.templateVersion,
      submitter: this.ref(names, r.submitterMembershipId),
      currentStep: current
        ? {
            index: current.stepIndex,
            key: current.stepKey,
            name: current.name,
            dueAt: iso(current.dueAt),
          }
        : null,
      supersedesRequestId: r.supersedesRequestId,
      createdAt: r.createdAt.toISOString(),
      closedAt: iso(r.closedAt),
      subject: subjects.get(`${r.resourceType}:${r.resourceId}`) ?? null,
    };
  }

  /** Full request view. Invisible requests are 404 (never 403: no existence oracle inside the org either). */
  private async detail(
    tx: Tx,
    actor: Actor,
    id: string,
    options: { enforceVisibility: boolean },
  ): Promise<RequestDto> {
    const row = await tx.approvalRequest.findFirst({
      where: { id, organizationId: actor.organizationId },
      include: {
        steps: {
          orderBy: { stepIndex: 'asc' },
          include: {
            approvers: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
            decisions: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
          },
        },
      },
    });
    if (!row) throw notFound('Approval request');

    const now = this.clock.now();
    const approverIds = new Set(row.steps.flatMap((s) => s.approvers.map((a) => a.membershipId)));
    const myDelegations = await tx.approvalDelegation.findMany({
      where: {
        organizationId: actor.organizationId,
        delegateMembershipId: actor.membershipId,
        revokedAt: null,
      },
    });
    const effectiveFor = (approverId: string) =>
      myDelegations.find(
        (d) =>
          d.delegatorMembershipId === approverId &&
          d.startsAt.getTime() <= now.getTime() &&
          now.getTime() < d.endsAt.getTime() &&
          (d.resourceTypes.length === 0 || d.resourceTypes.includes(row.resourceType)),
      );
    const isSubmitter = row.submitterMembershipId === actor.membershipId;
    const isApprover = approverIds.has(actor.membershipId);
    const isDelegate = myDelegations.some((d) => approverIds.has(d.delegatorMembershipId));
    const seesAll = can(actor.principal, 'approval.read', orgResource(actor.organizationId));
    if (options.enforceVisibility && !isSubmitter && !isApprover && !isDelegate && !seesAll) {
      throw notFound('Approval request');
    }

    const allIds = [
      row.submitterMembershipId,
      row.closedByMembershipId,
      ...row.steps.flatMap((s) => [
        ...s.approvers.map((a) => a.membershipId),
        ...s.decisions.map((d) => d.actorMembershipId),
      ]),
    ];
    const names = await this.names(tx, actor, allIds);
    const revisions = await tx.approvalRequest.findMany({
      where: {
        organizationId: actor.organizationId,
        resourceType: row.resourceType,
        resourceId: row.resourceId,
      },
      select: { id: true, resourceRevision: true, status: true, createdAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    const steps: StepDto[] = row.steps.map((s) => ({
      id: s.id,
      index: s.stepIndex,
      key: s.stepKey,
      name: s.name,
      status: s.status,
      rule:
        s.ruleMode === 'quorum'
          ? { mode: 'quorum', required: s.quorumRequired ?? 1 }
          : { mode: s.ruleMode },
      activationResult: s.activationResult,
      ruleResult: s.ruleResult,
      exceptionRouted: s.exceptionRouted,
      unroutable: s.unroutable,
      activatedAt: iso(s.activatedAt),
      dueAt: iso(s.dueAt),
      completedAt: iso(s.completedAt),
      remindedAt: iso(s.remindedAt),
      escalatedAt: iso(s.escalatedAt),
      approvers: s.approvers.map((a) => {
        const d = s.decisions.find((x) => x.approverMembershipId === a.membershipId);
        return {
          ...this.ref(names, a.membershipId),
          source: a.source,
          status: a.status,
          decision: d
            ? {
                decision: d.decision,
                reason: d.reason,
                actor: this.ref(names, d.actorMembershipId),
                delegationId: d.delegationId,
                decidedAt: d.createdAt.toISOString(),
              }
            : null,
        };
      }),
    }));
    const decisions: DecisionDto[] = row.steps
      .flatMap((s) => s.decisions.map((d) => ({ s, d })))
      .sort((a, b) => a.d.createdAt.getTime() - b.d.createdAt.getTime())
      .map(({ s, d }) => ({
        id: d.id,
        stepId: s.id,
        stepIndex: s.stepIndex,
        approver: this.ref(names, d.approverMembershipId),
        actor: this.ref(names, d.actorMembershipId),
        delegationId: d.delegationId,
        decision: d.decision,
        reason: d.reason,
        resourceRevision: d.resourceRevision,
        requestVersion: d.requestVersion,
        ruleResult: d.ruleResult,
        createdAt: d.createdAt.toISOString(),
      }));

    // What can the caller do right now?
    let approverMembershipId: string | null = null;
    let viaDelegationId: string | null = null;
    const active = row.currentStepIndex === null ? undefined : row.steps[row.currentStepIndex];
    if (row.status === 'pending' && active) {
      const open = active.approvers.filter((a) => a.status === 'pending');
      const sod = (row.definition as unknown as TemplateDefinition).separationOfDuties;
      if (!(sod && isSubmitter)) {
        const direct = open.find((a) => a.membershipId === actor.membershipId);
        const alreadyActed = active.decisions.some(
          (d) => d.actorMembershipId === actor.membershipId,
        );
        if (direct && !alreadyActed) approverMembershipId = direct.membershipId;
        else if (!alreadyActed) {
          for (const a of open) {
            const via = effectiveFor(a.membershipId);
            if (via) {
              approverMembershipId = a.membershipId;
              viaDelegationId = via.id;
              break;
            }
          }
        }
      }
    }
    const completed = steps.filter((s) => s.status === 'approved').length;
    const total = steps.filter((s) => s.status !== 'skipped').length;

    const subjects = await this.hooks.describe(tx, actor.organizationId, [row]);
    return {
      ...this.summary(row, names, active, subjects),
      version: row.version,
      data: row.data as Record<string, unknown>,
      finalReason: row.finalReason,
      closedBy: row.closedByMembershipId ? this.ref(names, row.closedByMembershipId) : null,
      updatedAt: row.updatedAt.toISOString(),
      steps,
      decisions,
      revisions: revisions.map((r) => ({
        id: r.id,
        resourceRevision: r.resourceRevision,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
      })),
      progress: { completed, total },
      my: {
        canDecide: approverMembershipId !== null,
        approverMembershipId,
        viaDelegationId,
        canCancel:
          row.status === 'pending' &&
          (isSubmitter ||
            can(actor.principal, 'approval.manage_templates', orgResource(actor.organizationId))),
      },
    };
  }
}
