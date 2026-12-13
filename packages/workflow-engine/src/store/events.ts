import type { EngineEffect, RequestState } from '../index.js';

/** What the engine's effects become on the outbox. Consumers must treat `eventKey` as the idempotency key. */
export interface OutboxDraft {
  eventType: string;
  payload: Record<string, unknown>;
}

export interface RequestEventContext {
  requestId: string;
  /** Request version AFTER the change: makes (requestId, version, index) a stable idempotency key. */
  version: number;
  resourceType: string;
  resourceId: string;
  resourceRevision: number;
  templateKey: string;
  templateVersion: number;
  submitterMembershipId: string;
  /** Member who triggered the change. */
  actorMembershipId: string | null;
}

/** Stable outbox event types of the approval engine (part of the contract with consumers). */
export const APPROVAL_EVENT = {
  SUBMITTED: 'approval.request.submitted',
  STEP_ACTIVATED: 'approval.step.activated',
  STEP_SKIPPED: 'approval.step.skipped',
  DECISION_RECORDED: 'approval.decision.recorded',
  APPROVER_WITHDRAWN: 'approval.approver.withdrawn',
  STEP_COMPLETED: 'approval.step.completed',
  REQUEST_CLOSED: 'approval.request.closed',
  REMINDER_DUE: 'approval.reminder.due',
  ESCALATED: 'approval.escalated',
  DELEGATION_CREATED: 'approval.delegation.created',
  DELEGATION_REVOKED: 'approval.delegation.revoked',
} as const;

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

/** Maps engine effects (in order) to outbox drafts. Pure. */
export function eventsFromEffects(
  effects: readonly EngineEffect[],
  ctx: RequestEventContext,
  state: RequestState,
): OutboxDraft[] {
  const base = {
    requestId: ctx.requestId,
    resourceType: ctx.resourceType,
    resourceId: ctx.resourceId,
    resourceRevision: ctx.resourceRevision,
    templateKey: ctx.templateKey,
    templateVersion: ctx.templateVersion,
    submitterMembershipId: ctx.submitterMembershipId,
    requestVersion: ctx.version,
  };
  return effects.map((effect, i): OutboxDraft => {
    const eventKey = `${ctx.requestId}:${ctx.version}:${i}`;
    switch (effect.type) {
      case 'step_activated': {
        const step = state.steps[effect.stepIndex]!;
        return {
          eventType: APPROVAL_EVENT.STEP_ACTIVATED,
          payload: {
            ...base,
            eventKey,
            stepIndex: effect.stepIndex,
            stepKey: step.key,
            approverMembershipIds: effect.approverIds,
            exceptionRouted: effect.exceptionRouted,
            unroutable: effect.unroutable,
            dueAt: iso(step.dueAt),
          },
        };
      }
      case 'step_skipped':
        return {
          eventType: APPROVAL_EVENT.STEP_SKIPPED,
          payload: { ...base, eventKey, stepIndex: effect.stepIndex, result: effect.result },
        };
      case 'decision_recorded':
        return {
          eventType: APPROVAL_EVENT.DECISION_RECORDED,
          payload: {
            ...base,
            eventKey,
            stepIndex: effect.stepIndex,
            approverMembershipId: effect.approverId,
            actorMembershipId: effect.actorId,
            delegationId: effect.delegationId,
            decision: effect.decision,
            reason: effect.reason,
            ruleResult: effect.ruleResult,
          },
        };
      case 'approver_withdrawn':
        return {
          eventType: APPROVAL_EVENT.APPROVER_WITHDRAWN,
          payload: {
            ...base,
            eventKey,
            stepIndex: effect.stepIndex,
            approverMembershipId: effect.approverId,
            reason: effect.reason,
          },
        };
      case 'step_completed':
        return {
          eventType: APPROVAL_EVENT.STEP_COMPLETED,
          payload: {
            ...base,
            eventKey,
            stepIndex: effect.stepIndex,
            outcome: effect.outcome,
            ruleResult: effect.ruleResult,
          },
        };
      case 'request_closed':
        return {
          eventType: APPROVAL_EVENT.REQUEST_CLOSED,
          payload: {
            ...base,
            eventKey,
            status: effect.status,
            reason: state.finalReason,
            closedByMembershipId: state.closedByMembershipId,
            closedAt: iso(state.closedAt),
            data: state.data,
          },
        };
      case 'reminder_due':
        return {
          eventType: APPROVAL_EVENT.REMINDER_DUE,
          payload: {
            ...base,
            eventKey,
            stepIndex: effect.stepIndex,
            approverMembershipIds: effect.approverIds,
          },
        };
      case 'escalated':
        return {
          eventType: APPROVAL_EVENT.ESCALATED,
          payload: {
            ...base,
            eventKey,
            stepIndex: effect.stepIndex,
            escalatedToMembershipIds: effect.approverIds,
            unresolved: effect.unresolved,
          },
        };
    }
  });
}
