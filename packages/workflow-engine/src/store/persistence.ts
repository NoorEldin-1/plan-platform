import { Prisma, type Tx } from '@plan/database';
import type {
  ApproverState,
  EngineEffect,
  GroupRule,
  RequestState,
  StepState,
  TemplateDefinition,
} from '../index.js';

const stepInclude = {
  steps: {
    orderBy: { stepIndex: 'asc' },
    include: {
      approvers: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      decisions: true,
    },
  },
} satisfies Prisma.ApprovalRequestInclude;

export interface LoadedRequest {
  row: {
    id: string;
    organizationId: string;
    templateId: string;
    templateVersionId: string;
    templateVersion: number;
    templateKey: string;
    resourceType: string;
    resourceId: string;
    resourceRevision: number;
    submitterMembershipId: string;
    version: number;
    status: string;
  };
  state: RequestState;
  /** step index -> row id */
  stepIds: Map<number, string>;
}

type StepRow = NonNullable<Awaited<ReturnType<typeof loadRows>>>['steps'][number];

function loadRows(tx: Tx, organizationId: string, id: string) {
  return tx.approvalRequest.findFirst({
    where: { id, organizationId },
    include: stepInclude,
  });
}

function toRule(row: Pick<StepRow, 'ruleMode' | 'quorumRequired'>): GroupRule {
  if (row.ruleMode === 'quorum') return { mode: 'quorum', required: row.quorumRequired ?? 1 };
  return { mode: row.ruleMode === 'any' ? 'any' : 'all' };
}

function toStepState(row: StepRow): StepState {
  const decisionsByApprover = new Map(row.decisions.map((d) => [d.approverMembershipId, d]));
  const approvers: ApproverState[] = row.approvers.map((a) => {
    const d = decisionsByApprover.get(a.membershipId);
    return {
      membershipId: a.membershipId,
      source: a.source,
      status: a.status,
      decision: d
        ? {
            kind: d.decision,
            actorId: d.actorMembershipId,
            delegationId: d.delegationId,
            reason: d.reason,
            at: d.createdAt,
          }
        : null,
    };
  });
  return {
    index: row.stepIndex,
    key: row.stepKey,
    name: row.name,
    status: row.status,
    rule: toRule(row),
    approvers,
    activationResult: (row.activationResult as Record<string, unknown> | null) ?? null,
    ruleResult: (row.ruleResult as Record<string, unknown> | null) ?? null,
    exceptionRouted: row.exceptionRouted,
    unroutable: row.unroutable,
    activatedAt: row.activatedAt,
    dueAt: row.dueAt,
    reminderAt: row.reminderAt,
    escalationAt: row.escalationAt,
    remindedAt: row.remindedAt,
    escalatedAt: row.escalatedAt,
    completedAt: row.completedAt,
  };
}

/**
 * Loads the engine aggregate of a request. With `lock`, the request row is locked FOR UPDATE first,
 * so concurrent decisions on one request run strictly one after the other (the loser then sees the
 * winner's state and is refused by the engine; the unique constraints are the backstop).
 */
export async function loadRequest(
  tx: Tx,
  organizationId: string,
  id: string,
  options: { lock: boolean },
): Promise<LoadedRequest | null> {
  if (options.lock) {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "approval_requests"
       WHERE "organization_id" = ${organizationId}::uuid AND "id" = ${id}::uuid
         FOR UPDATE`;
    if (locked.length === 0) return null;
  }
  const row = await loadRows(tx, organizationId, id);
  if (!row) return null;
  const steps = row.steps.map(toStepState);
  return {
    row: {
      id: row.id,
      organizationId: row.organizationId,
      templateId: row.templateId,
      templateVersionId: row.templateVersionId,
      templateVersion: row.templateVersion,
      templateKey: row.templateKey,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      resourceRevision: row.resourceRevision,
      submitterMembershipId: row.submitterMembershipId,
      version: row.version,
      status: row.status,
    },
    state: {
      id: row.id,
      status: row.status,
      resourceType: row.resourceType,
      resourceRevision: row.resourceRevision,
      submitterId: row.submitterMembershipId,
      data: row.data as Record<string, unknown>,
      definition: row.definition as unknown as TemplateDefinition,
      currentStepIndex: row.currentStepIndex,
      steps,
      finalReason: row.finalReason,
      closedByMembershipId: row.closedByMembershipId,
      closedAt: row.closedAt,
    },
    stepIds: new Map(row.steps.map((s) => [s.stepIndex, s.id])),
  };
}

const json = (
  value: Record<string, unknown> | null,
): Prisma.InputJsonValue | typeof Prisma.DbNull =>
  value === null ? Prisma.DbNull : (value as Prisma.InputJsonValue);

const sameInstant = (a: Date | null, b: Date | null): boolean =>
  (a?.getTime() ?? null) === (b?.getTime() ?? null);

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Only the columns of a step that differ. Writing the minimum keeps a timer run (which changes nothing but
 * `reminded_at` / `escalated_at`) within the narrow UPDATE grant of the worker role.
 */
function stepChanges(
  before: StepState,
  after: StepState,
): Prisma.ApprovalRequestStepUpdateManyMutationInput {
  const data: Prisma.ApprovalRequestStepUpdateManyMutationInput = {};
  if (before.status !== after.status) data.status = after.status;
  if (!sameJson(before.activationResult, after.activationResult))
    data.activationResult = json(after.activationResult);
  if (!sameJson(before.ruleResult, after.ruleResult)) data.ruleResult = json(after.ruleResult);
  if (before.exceptionRouted !== after.exceptionRouted)
    data.exceptionRouted = after.exceptionRouted;
  if (before.unroutable !== after.unroutable) data.unroutable = after.unroutable;
  if (!sameInstant(before.activatedAt, after.activatedAt)) data.activatedAt = after.activatedAt;
  if (!sameInstant(before.dueAt, after.dueAt)) data.dueAt = after.dueAt;
  if (!sameInstant(before.reminderAt, after.reminderAt)) data.reminderAt = after.reminderAt;
  if (!sameInstant(before.escalationAt, after.escalationAt)) data.escalationAt = after.escalationAt;
  if (!sameInstant(before.remindedAt, after.remindedAt)) data.remindedAt = after.remindedAt;
  if (!sameInstant(before.escalatedAt, after.escalatedAt)) data.escalatedAt = after.escalatedAt;
  if (!sameInstant(before.completedAt, after.completedAt)) data.completedAt = after.completedAt;
  return data;
}

/** Inserts one decision row per `decision_recorded` effect. Must run BEFORE the new state is saved. */
export async function insertDecisions(
  tx: Tx,
  loaded: LoadedRequest,
  effects: readonly EngineEffect[],
): Promise<void> {
  for (const effect of effects) {
    if (effect.type !== 'decision_recorded') continue;
    const stepId = loaded.stepIds.get(effect.stepIndex);
    if (!stepId) throw new Error(`no step row for index ${effect.stepIndex}`);
    await tx.approvalDecision.create({
      data: {
        organizationId: loaded.row.organizationId,
        requestId: loaded.row.id,
        stepId,
        approverMembershipId: effect.approverId,
        actorMembershipId: effect.actorId,
        delegationId: effect.delegationId,
        decision: effect.decision,
        reason: effect.reason,
        resourceRevision: loaded.row.resourceRevision,
        requestVersion: loaded.row.version,
        ruleResult: effect.ruleResult as Prisma.InputJsonValue,
      },
    });
  }
}

/** Writes the difference between the loaded aggregate and `next`. Returns the new request version. */
export async function saveState(
  tx: Tx,
  loaded: LoadedRequest,
  next: RequestState,
): Promise<number> {
  const organizationId = loaded.row.organizationId;
  const before = loaded.state;

  for (const step of next.steps) {
    const stepId = loaded.stepIds.get(step.index);
    const prev = before.steps[step.index];
    if (!stepId || !prev) throw new Error(`no step row for index ${step.index}`);

    // approvers first: existing ones change status, new ones (escalation, activation) are created
    const existing = new Map(prev.approvers.map((a) => [a.membershipId, a]));
    const toCreate = step.approvers.filter((a) => !existing.has(a.membershipId));
    if (toCreate.length > 0) {
      await tx.approvalStepApprover.createMany({
        data: toCreate.map((a) => ({
          organizationId,
          requestId: loaded.row.id,
          stepId,
          membershipId: a.membershipId,
          source: a.source,
          status: a.status,
        })),
      });
    }
    for (const a of step.approvers) {
      const old = existing.get(a.membershipId);
      if (old && old.status !== a.status) {
        await tx.approvalStepApprover.updateMany({
          where: { organizationId, stepId, membershipId: a.membershipId },
          data: { status: a.status },
        });
      }
    }

    const changes = stepChanges(prev, step);
    if (Object.keys(changes).length > 0) {
      await tx.approvalRequestStep.updateMany({
        where: { id: stepId, organizationId },
        data: changes,
      });
    }
  }

  const newVersion = loaded.row.version + 1;
  const updated = await tx.approvalRequest.updateMany({
    where: { id: loaded.row.id, organizationId, version: loaded.row.version },
    data: {
      ...(next.status !== before.status ? { status: next.status } : {}),
      ...(next.currentStepIndex !== before.currentStepIndex
        ? { currentStepIndex: next.currentStepIndex }
        : {}),
      ...(next.finalReason !== before.finalReason ? { finalReason: next.finalReason } : {}),
      ...(next.closedByMembershipId !== before.closedByMembershipId
        ? { closedByMembershipId: next.closedByMembershipId }
        : {}),
      ...(!sameInstant(next.closedAt, before.closedAt) ? { closedAt: next.closedAt } : {}),
      version: newVersion,
      updatedAt: new Date(),
    },
  });
  if (updated.count !== 1) {
    // Cannot happen while the row is locked; if it ever does, refuse instead of overwriting.
    throw new Error(`approval request ${loaded.row.id} changed concurrently`);
  }
  return newVersion;
}

export interface NewRequestRows {
  organizationId: string;
  templateId: string;
  templateVersionId: string;
  templateVersion: number;
  templateKey: string;
  resourceType: string;
  resourceId: string;
  resourceRevision: number;
  submitterMembershipId: string;
  supersedesRequestId: string | null;
  correlationId: string | null;
  data: Record<string, unknown>;
  definition: TemplateDefinition;
}

/** Creates the request, all of its steps and the recorded approvers from a started aggregate. */
export async function createRequestRows(
  tx: Tx,
  input: NewRequestRows,
  state: RequestState,
): Promise<string> {
  const request = await tx.approvalRequest.create({
    data: {
      id: state.id,
      organizationId: input.organizationId,
      templateId: input.templateId,
      templateVersionId: input.templateVersionId,
      templateVersion: input.templateVersion,
      templateKey: input.templateKey,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      resourceRevision: input.resourceRevision,
      submitterMembershipId: input.submitterMembershipId,
      status: state.status,
      data: input.data as Prisma.InputJsonValue,
      definition: input.definition as unknown as Prisma.InputJsonValue,
      supersedesRequestId: input.supersedesRequestId,
      currentStepIndex: state.currentStepIndex,
      finalReason: state.finalReason,
      closedByMembershipId: state.closedByMembershipId,
      closedAt: state.closedAt,
      correlationId: input.correlationId,
    },
  });
  for (const step of state.steps) {
    const created = await tx.approvalRequestStep.create({
      data: {
        organizationId: input.organizationId,
        requestId: request.id,
        stepIndex: step.index,
        stepKey: step.key,
        name: step.name,
        status: step.status,
        ruleMode: step.rule.mode,
        quorumRequired: step.rule.mode === 'quorum' ? step.rule.required : null,
        activationResult:
          step.activationResult === null
            ? undefined
            : (step.activationResult as Prisma.InputJsonValue),
        ruleResult:
          step.ruleResult === null ? undefined : (step.ruleResult as Prisma.InputJsonValue),
        exceptionRouted: step.exceptionRouted,
        unroutable: step.unroutable,
        activatedAt: step.activatedAt,
        dueAt: step.dueAt,
        reminderAt: step.reminderAt,
        escalationAt: step.escalationAt,
        remindedAt: step.remindedAt,
        escalatedAt: step.escalatedAt,
        completedAt: step.completedAt,
      },
    });
    if (step.approvers.length > 0) {
      await tx.approvalStepApprover.createMany({
        data: step.approvers.map((a) => ({
          organizationId: input.organizationId,
          requestId: request.id,
          stepId: created.id,
          membershipId: a.membershipId,
          source: a.source,
          status: a.status,
        })),
      });
    }
  }
  return request.id;
}
