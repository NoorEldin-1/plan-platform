import { evaluateCondition, isStepRequired } from './conditions.js';
import { findEffectiveDelegation } from './delegation.js';
import { EngineError, ENGINE_ERROR } from './errors.js';
import { evaluateGroup, groupMembers } from './group.js';
import { excludedFromData, resolveApproverSpec, scopeFromData } from './resolve.js';
import type {
  ApproverSource,
  ApproverState,
  DecisionKind,
  DelegationContext,
  DirectoryPort,
  EngineEffect,
  EngineResult,
  ExceptionOwnerSpec,
  MemberInfo,
  RequestState,
  StepDefinition,
  StepState,
  TemplateDefinition,
  TerminalStatus,
} from './types.js';

export interface StartInput {
  id: string;
  resourceType: string;
  resourceRevision: number;
  submitterId: string;
  data: Record<string, unknown>;
  /** The (already validated) template definition; it is frozen into the request. */
  definition: TemplateDefinition;
}

export interface DecideInput {
  actorId: string;
  /** The revision the approver reviewed. Must equal the frozen revision of the request. */
  resourceRevision: number;
  decision: DecisionKind;
  reason?: string | null;
  /** The approver the decision is for when the actor is a delegate. */
  onBehalfOf?: string | undefined;
  /** Delegations the actor holds (any; the engine picks the effective one). */
  delegations?: readonly DelegationContext[];
  /** Step the caller saw. A mismatch means the request moved on. */
  stepIndex?: number | undefined;
}

const HOUR_MS = 3_600_000;

const clone = <T>(value: T): T => structuredClone(value);

function newStep(def: StepDefinition, index: number): StepState {
  return {
    index,
    key: def.key,
    name: def.name,
    status: 'waiting',
    rule: def.rule,
    approvers: [],
    activationResult: null,
    ruleResult: null,
    exceptionRouted: false,
    unroutable: false,
    activatedAt: null,
    dueAt: null,
    reminderAt: null,
    escalationAt: null,
    remindedAt: null,
    escalatedAt: null,
    completedAt: null,
  };
}

const addHours = (from: Date, hours: number): Date => new Date(from.getTime() + hours * HOUR_MS);

/**
 * The approval engine: a pure state machine over a request aggregate. It performs no I/O of its
 * own (member lookups go through the {@link DirectoryPort}); the caller loads the aggregate under a
 * lock, calls one method, persists the returned state and effects, and commits.
 */
export class ApprovalEngine {
  constructor(
    private readonly directory: DirectoryPort,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // -------------------------------------------------------------------------
  // Submission
  // -------------------------------------------------------------------------

  /** Builds the request and activates its first required step (or approves it outright). */
  async start(input: StartInput): Promise<EngineResult> {
    const submitter = await this.directory.getMember(input.submitterId);
    if (!submitter || !submitter.active) {
      throw new EngineError(ENGINE_ERROR.INACTIVE_MEMBER, 'The submitter is not an active member');
    }
    const definition = clone(input.definition);
    const state: RequestState = {
      id: input.id,
      status: 'pending',
      resourceType: input.resourceType,
      resourceRevision: input.resourceRevision,
      submitterId: input.submitterId,
      data: clone(input.data),
      definition,
      currentStepIndex: null,
      steps: definition.steps.map((s, i) => newStep(s, i)),
      finalReason: null,
      closedByMembershipId: null,
      closedAt: null,
    };
    const effects: EngineEffect[] = [];
    await this.advance(state, -1, submitter, effects, null);
    return { state, effects };
  }

  /**
   * Finds the next REQUIRED step after `fromIndex` (recording skipped ones), activates it, or
   * approves the request when nothing is left.
   */
  private async advance(
    state: RequestState,
    fromIndex: number,
    submitter: MemberInfo | null,
    effects: EngineEffect[],
    closer: { actorId: string; reason: string | null } | null,
  ): Promise<void> {
    const now = this.clock();
    for (let i = fromIndex + 1; i < state.steps.length; i++) {
      const stepDef = state.definition.steps[i]!;
      const step = state.steps[i]!;

      if (stepDef.condition) {
        const trace = evaluateCondition(stepDef.condition, state.data);
        if (!isStepRequired(trace)) {
          step.status = 'skipped';
          step.activationResult = { activated: false, reason: 'condition_false', condition: trace };
          step.completedAt = now;
          effects.push({ type: 'step_skipped', stepIndex: i, result: step.activationResult });
          continue;
        }
        step.activationResult = {
          activated: true,
          reason: trace.result === 'unknown' ? 'condition_unknown_required' : 'condition_true',
          condition: trace,
        };
      } else {
        step.activationResult = { activated: true, reason: 'unconditional' };
      }

      const anchor = submitter ?? (await this.directory.getMember(state.submitterId));
      await this.activate(state, step, stepDef, anchor, now, effects);
      state.currentStepIndex = i;
      return;
    }

    state.currentStepIndex = null;
    this.close(state, 'approved', closer?.reason ?? null, closer?.actorId ?? null, now, effects);
  }

  // -------------------------------------------------------------------------
  // Step activation: record eligible approvers, route to the exception owner
  // -------------------------------------------------------------------------

  private async resolveOwner(
    spec: ExceptionOwnerSpec,
    submitter: MemberInfo | null,
    blockSubmitter: boolean,
    data: Record<string, unknown>,
  ): Promise<string[]> {
    if (!submitter) return [];
    const ids = await resolveApproverSpec(
      spec,
      submitter,
      this.directory,
      scopeFromData(data),
      data,
    );
    const excluded = excludedFromData(data);
    return (blockSubmitter ? ids.filter((id) => id !== submitter.id) : ids).filter(
      (id) => !excluded.has(id),
    );
  }

  private async activate(
    state: RequestState,
    step: StepState,
    stepDef: StepDefinition,
    submitter: MemberInfo | null,
    now: Date,
    effects: EngineEffect[],
  ): Promise<void> {
    const sod = state.definition.separationOfDuties;
    const excluded = excludedFromData(state.data);
    const approvers = new Map<string, ApproverState>();
    const add = (id: string, source: ApproverSource): void => {
      if (!approvers.has(id))
        approvers.set(id, { membershipId: id, source, status: 'pending', decision: null });
    };

    const unresolvedSpecs: number[] = [];
    for (const [i, spec] of stepDef.approvers.entries()) {
      const ids = submitter
        ? await resolveApproverSpec(
            spec,
            submitter,
            this.directory,
            scopeFromData(state.data),
            state.data,
          )
        : [];
      const eligible = (sod && submitter ? ids.filter((id) => id !== submitter.id) : ids).filter(
        (id) => !excluded.has(id),
      );
      if (eligible.length === 0) unresolvedSpecs.push(i);
      for (const id of eligible) add(id, 'resolved');
    }

    // Exception routing [p.6]: only as much as is needed to make the rule satisfiable.
    const needed =
      stepDef.rule.mode === 'quorum' ? stepDef.rule.required : stepDef.rule.mode === 'any' ? 1 : 0;
    let exceptionRouted = false;
    let owners: string[] | null = null;
    const loadOwners = async (): Promise<string[]> =>
      (owners ??= await this.resolveOwner(
        state.definition.exceptionOwner,
        submitter,
        sod,
        state.data,
      ));
    let ownersMissing = false;

    if (stepDef.rule.mode === 'all') {
      if (unresolvedSpecs.length > 0) {
        exceptionRouted = true;
        const found = await loadOwners();
        ownersMissing = found.length === 0;
        for (const id of found) add(id, 'exception_owner');
      }
    } else if (approvers.size < needed) {
      exceptionRouted = true;
      for (const id of await loadOwners()) add(id, 'exception_owner');
    }

    step.approvers = [...approvers.values()];
    step.exceptionRouted = exceptionRouted;
    // Never let a step complete with a required approver silently missing: it waits for an
    // escalation approver or an administrator (cancel) instead.
    step.unroutable =
      step.approvers.length === 0 ||
      ownersMissing ||
      (stepDef.rule.mode !== 'all' && step.approvers.length < needed);
    step.status = 'active';
    step.activatedAt = now;
    step.dueAt = stepDef.dueInHours ? addHours(now, stepDef.dueInHours) : null;
    step.reminderAt = stepDef.escalation?.remindAfterHours
      ? addHours(now, stepDef.escalation.remindAfterHours)
      : null;
    step.escalationAt =
      stepDef.escalation?.escalateTo && stepDef.escalation.escalateAfterHours
        ? addHours(now, stepDef.escalation.escalateAfterHours)
        : null;
    step.activationResult = {
      ...step.activationResult,
      exceptionRouted,
      unresolvedSpecs,
      eligible: step.approvers.map((a) => a.membershipId),
    };
    effects.push({
      type: 'step_activated',
      stepIndex: step.index,
      approverIds: step.approvers.map((a) => a.membershipId),
      exceptionRouted,
      unroutable: step.unroutable,
    });
  }

  // -------------------------------------------------------------------------
  // Decisions
  // -------------------------------------------------------------------------

  /** Applies one decision. Throws EngineError for every rule violation; the input state is never mutated. */
  async decide(current: RequestState, input: DecideInput): Promise<EngineResult> {
    const now = this.clock();
    if (current.status !== 'pending' || current.currentStepIndex === null) {
      throw new EngineError(ENGINE_ERROR.REQUEST_NOT_PENDING, `The request is ${current.status}`, {
        status: current.status,
      });
    }
    if (input.resourceRevision !== current.resourceRevision) {
      throw new EngineError(
        ENGINE_ERROR.STALE_REVISION,
        'The decision refers to a superseded revision',
        {
          expected: current.resourceRevision,
          received: input.resourceRevision,
        },
      );
    }
    if (input.stepIndex !== undefined && input.stepIndex !== current.currentStepIndex) {
      throw new EngineError(ENGINE_ERROR.STEP_NOT_ACTIVE, 'That step is not the active step', {
        activeStep: current.currentStepIndex,
        received: input.stepIndex,
      });
    }

    const actor = await this.directory.getMember(input.actorId);
    if (!actor || !actor.active) {
      throw new EngineError(ENGINE_ERROR.INACTIVE_MEMBER, 'The acting member is not active');
    }

    const approverId = input.onBehalfOf ?? input.actorId;
    let delegationId: string | null = null;
    if (approverId !== input.actorId) {
      const delegation = findEffectiveDelegation(input.delegations ?? [], {
        actorId: input.actorId,
        approverId,
        resourceType: current.resourceType,
        now,
      });
      if (!delegation) {
        throw new EngineError(
          ENGINE_ERROR.DELEGATION_INVALID,
          'No effective delegation for this approver',
        );
      }
      const approver = await this.directory.getMember(approverId);
      if (!approver || !approver.active) {
        throw new EngineError(
          ENGINE_ERROR.DELEGATION_INVALID,
          'The delegating approver is not active',
        );
      }
      delegationId = delegation.id;
    }

    // Separation of duties: neither the submitter nor anyone acting for the submitter.
    if (
      current.definition.separationOfDuties &&
      (input.actorId === current.submitterId || approverId === current.submitterId)
    ) {
      throw new EngineError(
        ENGINE_ERROR.SELF_APPROVAL,
        'The submitter cannot decide their own request',
      );
    }
    // Members the resource module excluded (the author of the content) can never decide it either, directly or
    // as the delegate of someone else, whatever the template says.
    const excluded = excludedFromData(current.data);
    if (excluded.has(input.actorId) || excluded.has(approverId)) {
      throw new EngineError(
        ENGINE_ERROR.SELF_APPROVAL,
        'The author of the resource cannot decide its approval',
      );
    }

    const state = clone(current);
    const step = state.steps[state.currentStepIndex!]!;
    const approver = step.approvers.find((a) => a.membershipId === approverId);
    // a withdrawn approver (closed without deciding) is no longer assigned
    if (!approver || (approver.status === 'closed' && approver.decision === null)) {
      throw new EngineError(
        ENGINE_ERROR.NOT_ASSIGNED,
        'The approver is not assigned to the active step',
      );
    }
    // a member withdrawn from this step cannot decide on it in any capacity (also as somebody's delegate)
    if (
      step.approvers.some(
        (a) => a.membershipId === input.actorId && a.status === 'closed' && a.decision === null,
      )
    ) {
      throw new EngineError(
        ENGINE_ERROR.NOT_ASSIGNED,
        'The approver is not assigned to the active step',
      );
    }
    // one effective decision per acting approver AND per assigned approver, per step
    if (
      approver.decision !== null ||
      step.approvers.some((a) => a.decision?.actorId === input.actorId)
    ) {
      throw new EngineError(
        ENGINE_ERROR.ALREADY_DECIDED,
        'A decision was already recorded for this step',
      );
    }

    const reason = input.reason?.trim() ? input.reason.trim() : null;
    if (input.decision !== 'approve' && reason === null) {
      throw new EngineError(
        ENGINE_ERROR.REASON_REQUIRED,
        'A reason is required to reject or request changes',
      );
    }

    approver.decision = {
      kind: input.decision,
      actorId: input.actorId,
      delegationId,
      reason,
      at: now,
    };
    approver.status = 'decided';

    const effects: EngineEffect[] = [];
    const evaluation = evaluateGroup(step.rule, step.approvers);
    const escalated = approver.source === 'escalation';

    // An escalation approver is the authority above the group: their decision settles the step.
    let outcome: 'approved' | 'rejected' | 'changes_requested' | 'pending';
    let ruleResult: Record<string, unknown>;
    if (input.decision === 'request_changes') {
      outcome = 'changes_requested';
      ruleResult = { ...evaluation, outcome, decidedBy: escalated ? 'escalation' : 'group' };
    } else if (escalated) {
      outcome = input.decision === 'approve' ? 'approved' : 'rejected';
      ruleResult = { ...evaluation, outcome, decidedBy: 'escalation' };
    } else {
      outcome = evaluation.outcome;
      if (outcome === 'approved' && step.unroutable) outcome = 'pending';
      ruleResult = { ...evaluation, outcome, decidedBy: 'group' };
    }

    effects.push({
      type: 'decision_recorded',
      stepIndex: step.index,
      approverId,
      actorId: input.actorId,
      delegationId,
      decision: input.decision,
      reason,
      ruleResult,
    });
    if (outcome === 'pending') return { state, effects };

    step.status = outcome;
    step.ruleResult = ruleResult;
    step.completedAt = now;
    for (const a of step.approvers) if (a.decision === null) a.status = 'closed';
    effects.push({ type: 'step_completed', stepIndex: step.index, outcome, ruleResult });

    if (outcome === 'approved') {
      const submitter = await this.directory.getMember(state.submitterId);
      await this.advance(state, step.index, submitter, effects, { actorId: input.actorId, reason });
    } else {
      // Final rejection / change request closes everything still pending.
      this.close(state, outcome, reason, input.actorId, now, effects);
    }
    return { state, effects };
  }

  // -------------------------------------------------------------------------
  // Withdrawing an approver from the open step (access to the resource was taken away)
  // -------------------------------------------------------------------------

  /**
   * Takes a still-undecided approver out of the ACTIVE step. Withdrawal behaves like activation and never decides
   * on its own against anybody:
   * - the requirement comes from the step's ORIGINAL rule (quorum N, any 1, all remaining members), never from
   *   how many approvers are left;
   * - if the remaining open approvers can still satisfy it, the step stays pending, or completes when the
   *   decisions already recorded satisfy it (never while the step is `unroutable`);
   * - if they cannot, the step is routed to the template's exception owner exactly as at activation (fresh due
   *   date and timers, activation record updated, one `step_activated` event), or marked `unroutable` when there
   *   is none. The request is never rejected because of a withdrawal.
   * Only `resolved` / `exception_owner` approvers can be withdrawn; escalation approvers (the authority above the
   * group, added by a timer) are left alone. No effects when the member is not an undecided approver of the
   * active step.
   */
  async withdrawApprover(
    current: RequestState,
    input: { membershipId: string; actorId: string; reason?: string | null },
  ): Promise<EngineResult> {
    const now = this.clock();
    const state = clone(current);
    const effects: EngineEffect[] = [];
    if (state.status !== 'pending' || state.currentStepIndex === null) return { state, effects };
    const step = state.steps[state.currentStepIndex]!;
    const stepDef = state.definition.steps[step.index]!;
    const approver = step.approvers.find(
      (a) =>
        a.membershipId === input.membershipId &&
        a.decision === null &&
        a.status === 'pending' &&
        a.source !== 'escalation',
    );
    if (!approver) return { state, effects };
    approver.status = 'closed';
    const reason = input.reason?.trim() || null;
    effects.push({
      type: 'approver_withdrawn',
      stepIndex: step.index,
      approverId: input.membershipId,
      reason,
    });

    const members = groupMembers(step.approvers);
    const approvals = members.filter((a) => a.decision?.kind === 'approve').length;
    const open = members.filter((a) => a.decision === null).length;
    const needed =
      stepDef.rule.mode === 'quorum'
        ? stepDef.rule.required
        : stepDef.rule.mode === 'any'
          ? 1
          : members.length; // all: every remaining member
    const satisfied = members.length > 0 && approvals >= needed;
    const satisfiable = members.length > 0 && approvals + open >= needed;

    if (satisfied) {
      if (step.unroutable) return { state, effects };
      const ruleResult = { ...evaluateGroup(stepDef.rule, step.approvers), withdrawn: true };
      step.status = 'approved';
      step.ruleResult = ruleResult;
      step.completedAt = now;
      for (const a of step.approvers) if (a.decision === null) a.status = 'closed';
      effects.push({
        type: 'step_completed',
        stepIndex: step.index,
        outcome: 'approved',
        ruleResult,
      });
      const submitter = await this.directory.getMember(state.submitterId);
      await this.advance(state, step.index, submitter, effects, {
        actorId: input.actorId,
        reason,
      });
      return { state, effects };
    }
    if (satisfiable) return { state, effects };

    // not satisfiable any more: route to the exception owner as at activation (only as many as needed)
    const submitter = await this.directory.getMember(state.submitterId);
    const owners = (
      await this.resolveOwner(
        state.definition.exceptionOwner,
        submitter,
        state.definition.separationOfDuties,
        state.data,
      )
    ).filter((id) => !step.approvers.some((a) => a.membershipId === id));
    for (const id of owners)
      step.approvers.push({
        membershipId: id,
        source: 'exception_owner',
        status: 'pending',
        decision: null,
      });
    const after = groupMembers(step.approvers);
    const stillOpen = after.filter((a) => a.decision === null).length;
    const stillApproved = after.filter((a) => a.decision?.kind === 'approve').length;
    const neededNow =
      stepDef.rule.mode === 'quorum'
        ? stepDef.rule.required
        : stepDef.rule.mode === 'any'
          ? 1
          : after.length;
    step.exceptionRouted = true;
    step.unroutable = after.length === 0 || stillApproved + stillOpen < neededNow;
    step.dueAt = stepDef.dueInHours ? addHours(now, stepDef.dueInHours) : null;
    step.reminderAt = stepDef.escalation?.remindAfterHours
      ? addHours(now, stepDef.escalation.remindAfterHours)
      : null;
    step.escalationAt =
      stepDef.escalation?.escalateTo && stepDef.escalation.escalateAfterHours
        ? addHours(now, stepDef.escalation.escalateAfterHours)
        : null;
    step.remindedAt = null;
    step.escalatedAt = null;
    step.activationResult = {
      ...step.activationResult,
      exceptionRouted: true,
      withdrawn: [
        ...((step.activationResult as { withdrawn?: string[] } | null)?.withdrawn ?? []),
        input.membershipId,
      ],
      eligible: step.approvers.filter((a) => a.status !== 'closed').map((a) => a.membershipId),
    };
    effects.push({
      type: 'step_activated',
      stepIndex: step.index,
      approverIds: owners,
      exceptionRouted: true,
      unroutable: step.unroutable,
    });
    return { state, effects };
  }

  // -------------------------------------------------------------------------
  // Cancel / supersede / close
  // -------------------------------------------------------------------------

  /** Withdraws a pending request. Authorization (submitter or manager) is the caller's concern. */
  cancel(current: RequestState, input: { actorId: string; reason?: string | null }): EngineResult {
    return this.terminate(current, 'cancelled', input.actorId, input.reason ?? null);
  }

  /** Marks a pending request as replaced by a newer revision. */
  supersede(
    current: RequestState,
    input: { actorId: string; reason?: string | null },
  ): EngineResult {
    return this.terminate(current, 'superseded', input.actorId, input.reason ?? null);
  }

  private terminate(
    current: RequestState,
    status: 'cancelled' | 'superseded',
    actorId: string,
    reason: string | null,
  ): EngineResult {
    if (current.status !== 'pending') {
      throw new EngineError(ENGINE_ERROR.REQUEST_NOT_PENDING, `The request is ${current.status}`, {
        status: current.status,
      });
    }
    const state = clone(current);
    const effects: EngineEffect[] = [];
    this.close(state, status, reason?.trim() || null, actorId, this.clock(), effects);
    return { state, effects };
  }

  /** Terminal transition: closes the active step's pending approvers and every step not yet run. */
  private close(
    state: RequestState,
    status: TerminalStatus,
    reason: string | null,
    actorId: string | null,
    now: Date,
    effects: EngineEffect[],
  ): void {
    for (const step of state.steps) {
      if (step.status === 'active') {
        for (const a of step.approvers) if (a.decision === null) a.status = 'closed';
        if (status === 'cancelled' || status === 'superseded') {
          step.status = 'closed';
          step.completedAt = now;
        }
      } else if (step.status === 'waiting') {
        step.status = 'closed';
        step.completedAt = now;
      }
    }
    state.status = status;
    state.currentStepIndex = null;
    state.finalReason = reason;
    state.closedByMembershipId = actorId;
    state.closedAt = now;
    effects.push({ type: 'request_closed', status });
  }

  // -------------------------------------------------------------------------
  // Timers: reminders and escalation. A pending decision stays pending.
  // -------------------------------------------------------------------------

  /** Fires due reminders / escalations of the active step (each at most once). */
  async processTimers(current: RequestState): Promise<EngineResult> {
    const now = this.clock();
    const state = clone(current);
    const effects: EngineEffect[] = [];
    if (state.status !== 'pending' || state.currentStepIndex === null) return { state, effects };

    const step = state.steps[state.currentStepIndex]!;
    const stepDef = state.definition.steps[step.index]!;
    const due = (at: Date | null): boolean => at !== null && at.getTime() <= now.getTime();

    if (due(step.reminderAt) && step.remindedAt === null) {
      step.remindedAt = now;
      effects.push({
        type: 'reminder_due',
        stepIndex: step.index,
        approverIds: step.approvers.filter((a) => a.decision === null).map((a) => a.membershipId),
      });
    }

    if (due(step.escalationAt) && step.escalatedAt === null && stepDef.escalation?.escalateTo) {
      step.escalatedAt = now;
      const submitter = await this.directory.getMember(state.submitterId);
      const ids = await this.resolveOwner(
        stepDef.escalation.escalateTo,
        submitter,
        state.definition.separationOfDuties,
        state.data,
      );
      const added: string[] = [];
      for (const id of ids) {
        if (step.approvers.some((a) => a.membershipId === id)) continue;
        step.approvers.push({
          membershipId: id,
          source: 'escalation',
          status: 'pending',
          decision: null,
        });
        added.push(id);
      }
      effects.push({
        type: 'escalated',
        stepIndex: step.index,
        approverIds: added,
        unresolved: ids.length === 0,
      });
    }
    return { state, effects };
  }
}

export { groupMembers };
