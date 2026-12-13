import { describe, expect, it } from 'vitest';
import { ENGINE_ERROR, EngineError, type EngineErrorCode } from './errors.js';
import {
  delegation,
  makeDirectory,
  makeHarness,
  person,
  role,
  rule,
  step,
  T0,
  template,
} from './fixtures.js';
import type { EngineEffect, RequestState } from './types.js';

async function expectEngineError(
  p: Promise<unknown> | (() => unknown),
  code: EngineErrorCode,
): Promise<EngineError> {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    expect(e).toBeInstanceOf(EngineError);
    expect((e as EngineError).code).toBe(code);
    return e as EngineError;
  }
  throw new Error(`expected ${code}`);
}

const active = (s: RequestState) => s.steps[s.currentStepIndex!]!;
const effectTypes = (effects: EngineEffect[]) => effects.map((e) => e.type);
const HOURS = 3_600_000;

describe('start', () => {
  it('activates the first step and records eligible approvers at activation', async () => {
    const h = makeHarness();
    const { state, effects } = await h.engine.start({
      id: 'r',
      resourceType: 'purchase',
      resourceRevision: 3,
      submitterId: 'sub',
      data: { budget: 5 },
      definition: template([step('s1', [person('a'), person('b')])]),
    });
    expect(state.status).toBe('pending');
    expect(state.resourceRevision).toBe(3);
    expect(state.currentStepIndex).toBe(0);
    expect(active(state).status).toBe('active');
    expect(active(state).approvers.map((a) => [a.membershipId, a.source, a.status])).toEqual([
      ['a', 'resolved', 'pending'],
      ['b', 'resolved', 'pending'],
    ]);
    expect(effectTypes(effects)).toEqual(['step_activated']);
    expect(active(state).activationResult).toMatchObject({
      activated: true,
      reason: 'unconditional',
      eligible: ['a', 'b'],
    });
  });

  it('refuses an inactive or unknown submitter', async () => {
    const h = makeHarness(makeDirectory().setActive('sub', false));
    await expectEngineError(
      h.start(template([step('s', [person('a')])])),
      ENGINE_ERROR.INACTIVE_MEMBER,
    );
    const h2 = makeHarness();
    await expectEngineError(
      h2.start(template([step('s', [person('a')])]), { submitterId: 'ghost' }),
      ENGINE_ERROR.INACTIVE_MEMBER,
    );
  });

  it('freezes the definition and data against later mutation of the inputs', async () => {
    const h = makeHarness();
    const def = template([step('s', [person('a')])]);
    const data = { budget: 1 };
    const state = await h.start(def, { data });
    def.steps[0]!.approvers = [person('b')];
    data.budget = 999;
    expect(state.definition.steps[0]?.approvers).toEqual([person('a')]);
    expect(state.data).toEqual({ budget: 1 });
  });

  it('sets due, reminder and escalation times from activation', async () => {
    const h = makeHarness();
    const state = await h.start(
      template([
        step('s', [person('a')], {
          dueInHours: 48,
          escalation: { remindAfterHours: 24, escalateAfterHours: 36, escalateTo: person('boss') },
        }),
      ]),
    );
    const s = active(state);
    expect(s.activatedAt).toEqual(T0);
    expect(s.dueAt).toEqual(new Date(T0.getTime() + 48 * HOURS));
    expect(s.reminderAt).toEqual(new Date(T0.getTime() + 24 * HOURS));
    expect(s.escalationAt).toEqual(new Date(T0.getTime() + 36 * HOURS));
  });

  it('leaves timers null when the step defines none', async () => {
    const state = await makeHarness().start(template([step('s', [person('a')])]));
    expect(active(state)).toMatchObject({ dueAt: null, reminderAt: null, escalationAt: null });
  });

  it('approves immediately when every step is conditional and skipped', async () => {
    const h = makeHarness();
    const { state, effects } = await h.engine.start({
      id: 'r',
      resourceType: 'purchase',
      resourceRevision: 1,
      submitterId: 'sub',
      data: { budget: 10 },
      definition: template([
        step('big', [person('a')], { condition: { field: 'budget', op: 'gt', value: 100 } }),
      ]),
    });
    expect(state.status).toBe('approved');
    expect(state.currentStepIndex).toBeNull();
    expect(state.steps[0]?.status).toBe('skipped');
    expect(effectTypes(effects)).toEqual(['step_skipped', 'request_closed']);
    expect(state.closedByMembershipId).toBeNull();
  });
});

describe('sequential steps', () => {
  const def = template([
    step('manager', [{ type: 'reporting_line', level: 1 }]),
    step('finance', [role('finance')], { rule: rule.any }),
    step('ceo', [person('ceo')]),
  ]);

  it('activates steps strictly in order and approves after the last', async () => {
    const h = makeHarness();
    let s = await h.start(def);
    expect(active(s).key).toBe('manager');
    expect(s.steps[1]?.status).toBe('waiting');
    expect(s.steps[2]?.status).toBe('waiting');

    s = await h.decide(s, { actorId: 'mgr' });
    expect(s.steps[0]?.status).toBe('approved');
    expect(active(s).key).toBe('finance');
    expect(active(s).approvers.map((a) => a.membershipId)).toEqual(['fin1', 'fin2']);

    s = await h.decide(s, { actorId: 'fin2' });
    expect(active(s).key).toBe('ceo');
    s = await h.decide(s, { actorId: 'ceo' });
    expect(s.status).toBe('approved');
    expect(s.currentStepIndex).toBeNull();
    expect(s.steps.map((x) => x.status)).toEqual(['approved', 'approved', 'approved']);
    expect(s.closedAt).toEqual(T0);
    expect(s.closedByMembershipId).toBe('ceo');
  });

  it('a later step approver cannot decide before their step is active', async () => {
    const h = makeHarness();
    const s = await h.start(def);
    await expectEngineError(h.decide(s, { actorId: 'ceo' }), ENGINE_ERROR.NOT_ASSIGNED);
    await expectEngineError(h.decide(s, { actorId: 'fin1' }), ENGINE_ERROR.NOT_ASSIGNED);
  });

  it('rejection in the middle closes the remaining steps and never activates them', async () => {
    const h = makeHarness();
    let s = await h.start(def);
    s = await h.decide(s, { actorId: 'mgr' });
    const { state, effects } = await h.engine.decide(s, {
      actorId: 'fin1',
      resourceRevision: 1,
      decision: 'reject',
      reason: 'over budget',
    });
    // 'any' rule: one rejection is not final while fin2 can still approve
    expect(state.status).toBe('pending');
    expect(effects.map((e) => e.type)).toEqual(['decision_recorded']);
    const next = await h.decide(state, { actorId: 'fin2', decision: 'reject', reason: 'agree' });
    expect(next.status).toBe('rejected');
    expect(next.steps[1]?.status).toBe('rejected');
    expect(next.steps[2]?.status).toBe('closed');
    expect(next.finalReason).toBe('agree');
    expect(next.closedByMembershipId).toBe('fin2');
  });

  it('records the decision, actor, reason and rule result in effects', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('a')])]));
    const { effects } = await h.engine.decide(s, {
      actorId: 'a',
      resourceRevision: 1,
      decision: 'approve',
    });
    expect(effects[0]).toMatchObject({
      type: 'decision_recorded',
      stepIndex: 0,
      approverId: 'a',
      actorId: 'a',
      delegationId: null,
      decision: 'approve',
      reason: null,
      ruleResult: {
        rule: 'all',
        required: 1,
        approvals: 1,
        outcome: 'approved',
        decidedBy: 'group',
      },
    });
    expect(effectTypes(effects)).toEqual(['decision_recorded', 'step_completed', 'request_closed']);
  });
});

describe('parallel groups', () => {
  it('all: needs every approver; order does not matter', async () => {
    const h = makeHarness();
    let s = await h.start(template([step('p', [person('a'), person('b'), person('c')])]));
    s = await h.decide(s, { actorId: 'c' });
    s = await h.decide(s, { actorId: 'a' });
    expect(s.status).toBe('pending');
    expect(active(s).ruleResult).toBeNull();
    s = await h.decide(s, { actorId: 'b' });
    expect(s.status).toBe('approved');
    expect(s.steps[0]?.ruleResult).toMatchObject({
      rule: 'all',
      approvals: 3,
      required: 3,
      outcome: 'approved',
    });
  });

  it('all: one rejection is final and closes the other pending approvers', async () => {
    const h = makeHarness();
    let s = await h.start(template([step('p', [person('a'), person('b'), person('c')])]));
    s = await h.decide(s, { actorId: 'a' });
    s = await h.decide(s, { actorId: 'b', decision: 'reject', reason: 'no' });
    expect(s.status).toBe('rejected');
    expect(s.steps[0]?.approvers.map((x) => x.status)).toEqual(['decided', 'decided', 'closed']);
    expect(s.steps[0]?.ruleResult).toMatchObject({
      outcome: 'rejected',
      approvals: 1,
      rejections: 1,
    });
    await expectEngineError(h.decide(s, { actorId: 'c' }), ENGINE_ERROR.REQUEST_NOT_PENDING);
  });

  it('any: the first approval completes the step and closes the rest', async () => {
    const h = makeHarness();
    let s = await h.start(
      template([
        step('p', [person('a'), person('b'), person('c')], { rule: rule.any }),
        step('next', [person('d')]),
      ]),
    );
    s = await h.decide(s, { actorId: 'b' });
    expect(s.steps[0]?.status).toBe('approved');
    expect(s.steps[0]?.approvers.map((x) => x.status)).toEqual(['closed', 'decided', 'closed']);
    expect(active(s).key).toBe('next');
    await expectEngineError(h.decide(s, { actorId: 'a' }), ENGINE_ERROR.NOT_ASSIGNED);
  });

  it('any: a late approver of a completed step is told the step is not active', async () => {
    const h = makeHarness();
    let s = await h.start(
      template([
        step('p', [person('a'), person('b')], { rule: rule.any }),
        step('next', [person('d')]),
      ]),
    );
    s = await h.decide(s, { actorId: 'a' });
    await expectEngineError(
      h.decide(s, { actorId: 'b', stepIndex: 0 }),
      ENGINE_ERROR.STEP_NOT_ACTIVE,
    );
  });

  it('any: rejections only end the step when nobody is left who can approve', async () => {
    const h = makeHarness();
    let s = await h.start(template([step('p', [person('a'), person('b')], { rule: rule.any })]));
    s = await h.decide(s, { actorId: 'a', decision: 'reject', reason: 'no' });
    expect(s.status).toBe('pending');
    s = await h.decide(s, { actorId: 'b', decision: 'reject', reason: 'no' });
    expect(s.status).toBe('rejected');
    expect(s.steps[0]?.ruleResult).toMatchObject({
      rule: 'any',
      approvals: 0,
      rejections: 2,
      outcome: 'rejected',
    });
  });

  it('quorum 2 of 3: approves at two, survives one rejection, fails when unreachable', async () => {
    const mk = async () => {
      const h = makeHarness();
      const s = await h.start(
        template([step('p', [person('a'), person('b'), person('c')], { rule: rule.quorum(2) })]),
      );
      return { h, s };
    };
    {
      const { h, s } = await mk();
      const s2 = await h.decide(await h.decide(s, { actorId: 'a' }), { actorId: 'c' });
      expect(s2.status).toBe('approved');
      expect(s2.steps[0]?.ruleResult).toMatchObject({
        rule: 'quorum',
        required: 2,
        approvals: 2,
        pending: 1,
      });
      expect(s2.steps[0]?.approvers[1]?.status).toBe('closed');
    }
    {
      const { h, s } = await mk();
      let t = await h.decide(s, { actorId: 'a', decision: 'reject', reason: 'x' });
      expect(t.status).toBe('pending');
      t = await h.decide(t, { actorId: 'b' });
      t = await h.decide(t, { actorId: 'c' });
      expect(t.status).toBe('approved');
    }
    {
      const { h, s } = await mk();
      let t = await h.decide(s, { actorId: 'a', decision: 'reject', reason: 'x' });
      t = await h.decide(t, { actorId: 'b', decision: 'reject', reason: 'y' });
      expect(t.status).toBe('rejected');
      expect(t.steps[0]?.ruleResult).toMatchObject({
        rule: 'quorum',
        required: 2,
        approvals: 0,
        rejections: 2,
        outcome: 'rejected',
      });
    }
  });

  it('a role resolves to many people and the rule applies to them', async () => {
    const h = makeHarness();
    let s = await h.start(template([step('p', [role('finance')], { rule: rule.all })]));
    s = await h.decide(s, { actorId: 'fin1' });
    expect(s.status).toBe('pending');
    s = await h.decide(s, { actorId: 'fin2' });
    expect(s.status).toBe('approved');
  });

  it('a person reachable through two specs is one approver', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('p', [person('fin1'), role('finance')])]));
    expect(active(s).approvers.map((a) => a.membershipId)).toEqual(['fin1', 'fin2']);
  });
});

describe('conditional steps', () => {
  const def = template([
    step('manager', [person('mgr')]),
    step('finance', [role('finance')], {
      rule: rule.any,
      condition: { field: 'budget', op: 'gt', value: '10000' },
    }),
    step('exec', [person('ceo')], {
      condition: {
        any: [
          { field: 'budget', op: 'gte', value: 50000 },
          { field: 'category', op: 'in', value: ['capex'] },
        ],
      },
    }),
  ]);

  it('skips steps whose condition is definitely false and records why', async () => {
    const h = makeHarness();
    let s = await h.start(def, { data: { budget: 9999.99, category: 'opex' } });
    s = await h.decide(s, { actorId: 'mgr' });
    expect(s.status).toBe('approved');
    expect(s.steps[1]).toMatchObject({
      status: 'skipped',
      activationResult: { activated: false, reason: 'condition_false' },
    });
    expect(s.steps[2]?.status).toBe('skipped');
  });

  it('the threshold boundary is exclusive for gt and exact for decimals', async () => {
    const h = makeHarness();
    let s = await h.start(def, { data: { budget: '10000.00', category: 'opex' } });
    s = await h.decide(s, { actorId: 'mgr' });
    expect(s.status).toBe('approved');
    let t = await h.start(def, { data: { budget: '10000.01', category: 'opex' } });
    t = await h.decide(t, { actorId: 'mgr' });
    expect(active(t).key).toBe('finance');
    expect(active(t).activationResult).toMatchObject({ activated: true, reason: 'condition_true' });
  });

  it('activates the executive step on a high budget or a capex category', async () => {
    const h = makeHarness();
    let s = await h.start(def, { data: { budget: 60000, category: 'opex' } });
    s = await h.decide(s, { actorId: 'mgr' });
    s = await h.decide(s, { actorId: 'fin1' });
    expect(active(s).key).toBe('exec');
    let t = await h.start(def, { data: { budget: 20000, category: 'capex' } });
    t = await h.decide(t, { actorId: 'mgr' });
    t = await h.decide(t, { actorId: 'fin2' });
    expect(active(t).key).toBe('exec');
    t = await h.decide(t, { actorId: 'ceo' });
    expect(t.status).toBe('approved');
  });

  it('missing or malformed data makes the step REQUIRED (fail safe)', async () => {
    const h = makeHarness();
    for (const data of [{}, { budget: null }, { budget: 'lots' }, { budget: {} }]) {
      let s = await h.start(def, { data });
      s = await h.decide(s, { actorId: 'mgr' });
      expect(active(s).key).toBe('finance');
      expect(active(s).activationResult).toMatchObject({ reason: 'condition_unknown_required' });
    }
  });

  it('a skipped first step still activates the next required one', async () => {
    const h = makeHarness();
    const d = template([
      step('first', [person('a')], { condition: { field: 'x', op: 'eq', value: 1 } }),
      step('second', [person('b')]),
    ]);
    const { state, effects } = await h.engine.start({
      id: 'r',
      resourceType: 'p',
      resourceRevision: 1,
      submitterId: 'sub',
      data: { x: 2 },
      definition: d,
    });
    expect(active(state).key).toBe('second');
    expect(effectTypes(effects)).toEqual(['step_skipped', 'step_activated']);
  });
});

describe('assignee resolution and exception owner', () => {
  it('routes an unresolvable person to the exception owner and stays pending', async () => {
    const h = makeHarness(makeDirectory().setActive('a', false));
    const s = await h.start(template([step('s', [person('a')])]));
    expect(active(s).exceptionRouted).toBe(true);
    expect(active(s).approvers).toEqual([
      { membershipId: 'boss', source: 'exception_owner', status: 'pending', decision: null },
    ]);
    expect(s.status).toBe('pending');
    const done = await h.decide(s, { actorId: 'boss' });
    expect(done.status).toBe('approved');
  });

  it('routes an empty reporting line, empty role and missing department manager', async () => {
    const dir = makeDirectory();
    dir.managers.clear();
    const h = makeHarness(dir);
    const s = await h.start(
      template([
        step('line', [{ type: 'reporting_line', level: 9 }]),
        step('role', [role('nobody')]),
        step('manager', [{ type: 'department_manager' }]),
      ]),
    );
    expect(active(s).approvers.map((a) => a.membershipId)).toEqual(['boss']);
    let t = await h.decide(s, { actorId: 'boss' });
    expect(active(t).key).toBe('role');
    expect(active(t).exceptionRouted).toBe(true);
    t = await h.decide(t, { actorId: 'boss' });
    t = await h.decide(t, { actorId: 'boss' });
    expect(t.status).toBe('approved');
  });

  it('all: substitutes the exception owner for ONLY the unresolved spec, others still required', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('a'), role('nobody')])]));
    expect(active(s).approvers.map((a) => [a.membershipId, a.source])).toEqual([
      ['a', 'resolved'],
      ['boss', 'exception_owner'],
    ]);
    const t = await h.decide(s, { actorId: 'boss' });
    expect(t.status).toBe('pending');
    expect((await h.decide(t, { actorId: 'a' })).status).toBe('approved');
  });

  it('any: does NOT widen the approver set when another approver resolved', async () => {
    const h = makeHarness(makeDirectory().setActive('a', false));
    const s = await h.start(template([step('s', [person('a'), person('b')], { rule: rule.any })]));
    expect(active(s).approvers.map((x) => x.membershipId)).toEqual(['b']);
    expect(active(s).exceptionRouted).toBe(false);
  });

  it('quorum: adds the exception owner only when the quorum cannot be reached', async () => {
    const h = makeHarness(makeDirectory().setActive('b', false).setActive('c', false));
    const s = await h.start(
      template([step('s', [person('a'), person('b'), person('c')], { rule: rule.quorum(2) })]),
    );
    expect(active(s).exceptionRouted).toBe(true);
    expect(active(s).approvers.map((x) => x.membershipId)).toEqual(['a', 'boss']);
    expect(active(s).unroutable).toBe(false);
    const done = await h.decide(await h.decide(s, { actorId: 'a' }), { actorId: 'boss' });
    expect(done.status).toBe('approved');
  });

  it('an exception owner role works too', async () => {
    const h = makeHarness(makeDirectory().setActive('a', false));
    const s = await h.start(
      template([step('s', [person('a')])], { exceptionOwner: role('finance') }),
    );
    expect(active(s).approvers.map((x) => x.membershipId)).toEqual(['fin1', 'fin2']);
  });

  it('with no exception owner available the step is unroutable and can NEVER complete by itself', async () => {
    const dir = makeDirectory().setActive('a', false).setActive('boss', false);
    const h = makeHarness(dir);
    const s = await h.start(template([step('s', [person('a')])]));
    expect(active(s)).toMatchObject({ unroutable: true, status: 'active' });
    expect(active(s).approvers).toEqual([]);
    expect(s.status).toBe('pending');
    await expectEngineError(h.decide(s, { actorId: 'b' }), ENGINE_ERROR.NOT_ASSIGNED);
  });

  it('all: an unresolved spec with a missing exception owner blocks approval by the remaining approvers', async () => {
    const dir = makeDirectory().setActive('boss', false);
    const h = makeHarness(dir);
    const s = await h.start(template([step('s', [person('b'), role('nobody')])]));
    expect(active(s).unroutable).toBe(true);
    const t = await h.decide(s, { actorId: 'b' });
    expect(t.status).toBe('pending');
    expect(active(t).ruleResult).toBeNull();
    expect(active(t).approvers[0]?.decision?.kind).toBe('approve');
  });

  it('an unroutable quorum step below its quorum cannot approve', async () => {
    const dir = makeDirectory()
      .setActive('boss', false)
      .setActive('b', false)
      .setActive('c', false);
    const h = makeHarness(dir);
    const s = await h.start(
      template([step('s', [person('a'), person('b'), person('c')], { rule: rule.quorum(2) })]),
    );
    expect(active(s).unroutable).toBe(true);
    const t = await h.decide(s, { actorId: 'a' });
    expect(t.status).toBe('pending');
  });

  it('exception owner activation emits step_activated with the routing flags', async () => {
    const h = makeHarness(makeDirectory().setActive('a', false));
    const { effects } = await h.engine.start({
      id: 'r',
      resourceType: 'p',
      resourceRevision: 1,
      submitterId: 'sub',
      data: {},
      definition: template([step('s', [person('a')])]),
    });
    expect(effects[0]).toEqual({
      type: 'step_activated',
      stepIndex: 0,
      approverIds: ['boss'],
      exceptionRouted: true,
      unroutable: false,
    });
  });
});

describe('request changes and rejection reasons', () => {
  it.each(['reject', 'request_changes'] as const)('%s needs a reason', async (decision) => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('a')])]));
    for (const reason of [undefined, null, '', '   ']) {
      await expectEngineError(
        h.decide(s, { actorId: 'a', decision, reason }),
        ENGINE_ERROR.REASON_REQUIRED,
      );
    }
    const ok = await h.decide(s, { actorId: 'a', decision, reason: '  needs work  ' });
    expect(ok.finalReason).toBe('needs work');
  });

  it('approve does not need a reason and stores a trimmed one when given', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('a')])]));
    const ok = await h.decide(s, { actorId: 'a', reason: '  fine ' });
    expect(ok.steps[0]?.approvers[0]?.decision?.reason).toBe('fine');
  });

  it('a change request is final immediately, even for any/quorum groups', async () => {
    const h = makeHarness();
    const s = await h.start(
      template([
        step('s', [person('a'), person('b'), person('c')], { rule: rule.any }),
        step('n', [person('d')]),
      ]),
    );
    const t = await h.decide(s, {
      actorId: 'a',
      decision: 'request_changes',
      reason: 'fix the numbers',
    });
    expect(t.status).toBe('changes_requested');
    expect(t.steps[0]?.status).toBe('changes_requested');
    expect(t.steps[1]?.status).toBe('closed');
    expect(t.steps[0]?.approvers.map((x) => x.status)).toEqual(['decided', 'closed', 'closed']);
    expect(t.closedByMembershipId).toBe('a');
    expect(t.finalReason).toBe('fix the numbers');
    await expectEngineError(h.decide(t, { actorId: 'b' }), ENGINE_ERROR.REQUEST_NOT_PENDING);
  });

  it('a closed request accepts no more decisions in any terminal state', async () => {
    const h = makeHarness();
    const base = await h.start(template([step('s', [person('a')])]));
    const approved = await h.decide(base, { actorId: 'a' });
    const rejected = await h.decide(base, { actorId: 'a', decision: 'reject', reason: 'x' });
    const cancelled = h.engine.cancel(base, { actorId: 'sub' }).state;
    const superseded = h.engine.supersede(base, { actorId: 'sub' }).state;
    for (const s of [approved, rejected, cancelled, superseded]) {
      await expectEngineError(h.decide(s, { actorId: 'a' }), ENGINE_ERROR.REQUEST_NOT_PENDING);
    }
  });
});

describe('stale revisions', () => {
  it('rejects a decision for another revision (older or newer) and changes nothing', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('a')])]), { resourceRevision: 4 });
    for (const rev of [1, 3, 5]) {
      const e = await expectEngineError(
        h.engine.decide(s, { actorId: 'a', resourceRevision: rev, decision: 'approve' }),
        ENGINE_ERROR.STALE_REVISION,
      );
      expect(e.details).toEqual({ expected: 4, received: rev });
    }
    expect(s.status).toBe('pending');
    expect(active(s).approvers[0]?.decision).toBeNull();
  });

  it('a superseded request can never release work', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('a')])]));
    const { state, effects } = h.engine.supersede(s, {
      actorId: 'sub',
      reason: 'revision 2 submitted',
    });
    expect(state.status).toBe('superseded');
    expect(effectTypes(effects)).toEqual(['request_closed']);
    expect(state.steps[0]?.status).toBe('closed');
    expect(state.steps[0]?.approvers[0]?.status).toBe('closed');
    await expectEngineError(h.decide(state, { actorId: 'a' }), ENGINE_ERROR.REQUEST_NOT_PENDING);
  });
});

describe('who may decide', () => {
  it('refuses a stranger (not assigned) and inactive actors', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('a')])]));
    await expectEngineError(h.decide(s, { actorId: 'b' }), ENGINE_ERROR.NOT_ASSIGNED);
    await expectEngineError(h.decide(s, { actorId: 'ghost' }), ENGINE_ERROR.INACTIVE_MEMBER);
    h.dir.setActive('a', false);
    await expectEngineError(h.decide(s, { actorId: 'a' }), ENGINE_ERROR.INACTIVE_MEMBER);
  });

  it('one effective decision per approver and step', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('a'), person('b')])]));
    const t = await h.decide(s, { actorId: 'a' });
    await expectEngineError(h.decide(t, { actorId: 'a' }), ENGINE_ERROR.ALREADY_DECIDED);
    await expectEngineError(
      h.decide(t, { actorId: 'a', decision: 'reject', reason: 'changed my mind' }),
      ENGINE_ERROR.ALREADY_DECIDED,
    );
  });

  it('a step index from a different step is refused', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('a')]), step('t', [person('b')])]));
    await expectEngineError(
      h.decide(s, { actorId: 'a', stepIndex: 1 }),
      ENGINE_ERROR.STEP_NOT_ACTIVE,
    );
    expect((await h.decide(s, { actorId: 'a', stepIndex: 0 })).currentStepIndex).toBe(1);
  });

  it('does not mutate the input state, and a failed decision leaves nothing behind', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('a')])]));
    const snapshot = structuredClone(s);
    await h.decide(s, { actorId: 'a' });
    expect(s).toEqual(snapshot);
    await expectEngineError(
      h.decide(s, { actorId: 'a', decision: 'reject' }),
      ENGINE_ERROR.REASON_REQUIRED,
    );
    expect(s).toEqual(snapshot);
  });
});

describe('separation of duties', () => {
  it('blocks the submitter from deciding their own request, for every decision kind', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('sub'), person('a')])]));
    // the submitter is never an eligible approver; the exception owner substitutes for them
    expect(active(s).approvers.map((x) => x.membershipId)).toEqual(['a', 'boss']);
    for (const decision of ['approve', 'reject', 'request_changes'] as const) {
      await expectEngineError(
        h.decide(s, { actorId: 'sub', decision, reason: 'x' }),
        ENGINE_ERROR.SELF_APPROVAL,
      );
    }
  });

  it('excludes the submitter from role resolution', async () => {
    const dir = makeDirectory().grantOrgRole('finance', 'sub');
    const h = makeHarness(dir);
    const s = await h.start(template([step('s', [role('finance')], { rule: rule.any })]));
    expect(active(s).approvers.map((x) => x.membershipId)).toEqual(['fin1', 'fin2']);
  });

  it('a step whose only approver is the submitter falls to the exception owner', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('sub')])]));
    expect(active(s).approvers.map((x) => [x.membershipId, x.source])).toEqual([
      ['boss', 'exception_owner'],
    ]);
  });

  it('the exception owner is also blocked when they are the submitter', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('boss')])]), { submitterId: 'boss' });
    expect(active(s).unroutable).toBe(true);
  });

  it('a delegate acting for the submitter is blocked, as is the submitter acting as delegate', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('a'), person('b')])]));
    const del = delegation({ delegatorId: 'sub', delegateId: 'a' });
    await expectEngineError(
      h.decide(s, { actorId: 'a', onBehalfOf: 'sub', delegations: [del] }),
      ENGINE_ERROR.SELF_APPROVAL,
    );
    const del2 = delegation({ id: 'd2', delegatorId: 'a', delegateId: 'sub' });
    await expectEngineError(
      h.decide(s, { actorId: 'sub', onBehalfOf: 'a', delegations: [del2] }),
      ENGINE_ERROR.SELF_APPROVAL,
    );
  });

  it('a submitter holding a delegation from an assigned approver cannot use it, for any decision kind', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('a'), person('b')])]));
    const del = delegation({ delegatorId: 'a', delegateId: 'sub' });
    for (const decision of ['approve', 'reject', 'request_changes'] as const) {
      await expectEngineError(
        h.decide(s, { actorId: 'sub', onBehalfOf: 'a', delegations: [del], decision, reason: 'x' }),
        ENGINE_ERROR.SELF_APPROVAL,
      );
    }
  });

  it('delegation chains do not reach the submitter: a -> b -> submitter grants nothing', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('a')])]));
    // the submitter only holds b's delegation; b is not assigned and the engine never chains delegations
    const chain = [
      delegation({ id: 'd1', delegatorId: 'a', delegateId: 'b' }),
      delegation({ id: 'd2', delegatorId: 'b', delegateId: 'sub' }),
    ];
    await expectEngineError(
      h.decide(s, { actorId: 'sub', onBehalfOf: 'a', delegations: chain }),
      ENGINE_ERROR.DELEGATION_INVALID,
    );
    await expectEngineError(
      h.decide(s, { actorId: 'sub', onBehalfOf: 'b', delegations: chain }),
      ENGINE_ERROR.SELF_APPROVAL,
    );
    // the intermediate delegate b may act for a, but b cannot hand that authority on to the submitter
    expect((await h.decide(s, { actorId: 'b', onBehalfOf: 'a', delegations: chain })).status).toBe(
      'approved',
    );
  });

  it("a delegation granted BY the submitter gives its delegate no authority over the submitter's request", async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('a')])]));
    const del = delegation({ delegatorId: 'sub', delegateId: 'd' });
    await expectEngineError(
      h.decide(s, { actorId: 'd', onBehalfOf: 'sub', delegations: [del] }),
      ENGINE_ERROR.SELF_APPROVAL,
    );
    await expectEngineError(
      h.decide(s, { actorId: 'd', delegations: [del] }),
      ENGINE_ERROR.NOT_ASSIGNED,
    );
  });

  it('can be switched off by the template: the submitter may then approve', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('sub')])], { separationOfDuties: false }));
    expect(active(s).approvers.map((x) => x.membershipId)).toEqual(['sub']);
    expect((await h.decide(s, { actorId: 'sub' })).status).toBe('approved');
  });
});

describe('delegation', () => {
  const setup = async () => {
    const h = makeHarness();
    const s = await h.start(template([step('s', [person('a'), person('b')])]));
    return { h, s };
  };

  it('lets a delegate decide for the approver; the decision records both', async () => {
    const { h, s } = await setup();
    const { state, effects } = await h.engine.decide(s, {
      actorId: 'd',
      onBehalfOf: 'a',
      delegations: [delegation()],
      resourceRevision: 1,
      decision: 'approve',
    });
    const approver = state.steps[0]!.approvers.find((x) => x.membershipId === 'a')!;
    expect(approver.decision).toMatchObject({
      actorId: 'd',
      delegationId: 'del-1',
      kind: 'approve',
    });
    expect(effects[0]).toMatchObject({
      type: 'decision_recorded',
      approverId: 'a',
      actorId: 'd',
      delegationId: 'del-1',
    });
  });

  it('the delegator can no longer decide the same step afterwards', async () => {
    const { h, s } = await setup();
    const t = await h.decide(s, { actorId: 'd', onBehalfOf: 'a', delegations: [delegation()] });
    await expectEngineError(h.decide(t, { actorId: 'a' }), ENGINE_ERROR.ALREADY_DECIDED);
  });

  it('one person cannot decide twice in a step by also acting as a delegate', async () => {
    const { h, s } = await setup();
    const own = await h.decide(s, { actorId: 'b' });
    const del = delegation({ delegatorId: 'a', delegateId: 'b' });
    await expectEngineError(
      h.decide(own, { actorId: 'b', onBehalfOf: 'a', delegations: [del] }),
      ENGINE_ERROR.ALREADY_DECIDED,
    );
    const viaDelegate = await h.decide(s, { actorId: 'b', onBehalfOf: 'a', delegations: [del] });
    await expectEngineError(h.decide(viaDelegate, { actorId: 'b' }), ENGINE_ERROR.ALREADY_DECIDED);
  });

  it.each([
    ['no delegation at all', []],
    ['not started yet', [delegation({ startsAt: new Date('2026-12-13T00:00:00Z') })]],
    ['already ended', [delegation({ endsAt: new Date('2026-12-12T09:00:00Z') })]],
    ['revoked', [delegation({ revokedAt: new Date('2026-12-12T08:00:00Z') })]],
    ['for another delegate', [delegation({ delegateId: 'c' })]],
    ['from another delegator', [delegation({ delegatorId: 'b' })]],
    ['for another resource type', [delegation({ resourceTypes: ['timesheet'] })]],
  ])('refuses %s', async (_name, delegations) => {
    const { h, s } = await setup();
    await expectEngineError(
      h.decide(s, { actorId: 'd', onBehalfOf: 'a', delegations }),
      ENGINE_ERROR.DELEGATION_INVALID,
    );
  });

  it('refuses a delegate who is not active, or a delegator who left', async () => {
    const { h, s } = await setup();
    h.dir.setActive('d', false);
    await expectEngineError(
      h.decide(s, { actorId: 'd', onBehalfOf: 'a', delegations: [delegation()] }),
      ENGINE_ERROR.INACTIVE_MEMBER,
    );
    h.dir.setActive('d', true).setActive('a', false);
    await expectEngineError(
      h.decide(s, { actorId: 'd', onBehalfOf: 'a', delegations: [delegation()] }),
      ENGINE_ERROR.DELEGATION_INVALID,
    );
  });

  it('a delegation does not make the delegate act for someone who is not assigned', async () => {
    const { h, s } = await setup();
    const del = delegation({ delegatorId: 'c' });
    await expectEngineError(
      h.decide(s, { actorId: 'd', onBehalfOf: 'c', delegations: [del] }),
      ENGINE_ERROR.NOT_ASSIGNED,
    );
  });

  it('is evaluated at decision time (clock driven, end exclusive)', async () => {
    const { h, s } = await setup();
    const del = delegation({ endsAt: new Date('2026-12-12T10:00:00Z') });
    h.clock.now = new Date('2026-12-12T09:59:59.999Z');
    expect(
      (await h.decide(s, { actorId: 'd', onBehalfOf: 'a', delegations: [del] })).steps[0]
        ?.approvers[0]?.status,
    ).toBe('decided');
    h.clock.now = new Date('2026-12-12T10:00:00.000Z');
    await expectEngineError(
      h.decide(s, { actorId: 'd', onBehalfOf: 'a', delegations: [del] }),
      ENGINE_ERROR.DELEGATION_INVALID,
    );
  });
});

describe('escalation and reminders', () => {
  const escDef = () =>
    template([
      step('s', [person('a'), person('b')], {
        rule: rule.all,
        dueInHours: 48,
        escalation: { remindAfterHours: 24, escalateAfterHours: 48, escalateTo: person('ceo') },
      }),
    ]);

  it('does nothing before the timers are due', async () => {
    const h = makeHarness();
    const s = await h.start(escDef());
    h.clock.now = new Date(T0.getTime() + 23 * HOURS);
    const { state, effects } = await h.engine.processTimers(s);
    expect(effects).toEqual([]);
    expect(state).toEqual(s);
  });

  it('sends a reminder to the still-pending approvers once', async () => {
    const h = makeHarness();
    let s = await h.start(escDef());
    s = await h.decide(s, { actorId: 'a' });
    h.clock.now = new Date(T0.getTime() + 24 * HOURS);
    const r = await h.engine.processTimers(s);
    expect(r.effects).toEqual([{ type: 'reminder_due', stepIndex: 0, approverIds: ['b'] }]);
    expect(r.state.steps[0]?.remindedAt).toEqual(h.clock.now);
    expect(r.state.status).toBe('pending');
    expect((await h.engine.processTimers(r.state)).effects).toEqual([]);
  });

  it('escalates: adds the escalation approver, keeps the step pending, fires once', async () => {
    const h = makeHarness();
    const s = await h.start(escDef());
    h.clock.now = new Date(T0.getTime() + 49 * HOURS);
    const r = await h.engine.processTimers(s);
    expect(effectTypes(r.effects)).toEqual(['reminder_due', 'escalated']);
    expect(r.effects[1]).toEqual({
      type: 'escalated',
      stepIndex: 0,
      approverIds: ['ceo'],
      unresolved: false,
    });
    const stepState = r.state.steps[0]!;
    expect(stepState.status).toBe('active');
    expect(r.state.status).toBe('pending');
    expect(stepState.approvers.at(-1)).toMatchObject({
      membershipId: 'ceo',
      source: 'escalation',
      status: 'pending',
    });
    expect(stepState.escalatedAt).toEqual(h.clock.now);
    expect((await h.engine.processTimers(r.state)).effects).toEqual([]);
  });

  it('an escalation approve settles the step; an escalation reject is final', async () => {
    const h = makeHarness();
    const s = await h.start(escDef());
    h.clock.now = new Date(T0.getTime() + 49 * HOURS);
    const esc = (await h.engine.processTimers(s)).state;
    const approved = await h.decide(esc, { actorId: 'ceo' });
    expect(approved.status).toBe('approved');
    expect(approved.steps[0]?.ruleResult).toMatchObject({
      decidedBy: 'escalation',
      outcome: 'approved',
    });
    expect(approved.steps[0]?.approvers.map((x) => x.status)).toEqual([
      'closed',
      'closed',
      'decided',
    ]);
    const rejected = await h.decide(esc, {
      actorId: 'ceo',
      decision: 'reject',
      reason: 'stalled and wrong',
    });
    expect(rejected.status).toBe('rejected');
    expect(rejected.steps[0]?.ruleResult).toMatchObject({
      decidedBy: 'escalation',
      outcome: 'rejected',
    });
  });

  it('the group can still complete normally after an escalation', async () => {
    const h = makeHarness();
    const s = await h.start(escDef());
    h.clock.now = new Date(T0.getTime() + 49 * HOURS);
    let esc = (await h.engine.processTimers(s)).state;
    esc = await h.decide(esc, { actorId: 'a' });
    expect(esc.status).toBe('pending');
    esc = await h.decide(esc, { actorId: 'b' });
    expect(esc.status).toBe('approved');
    expect(esc.steps[0]?.approvers.find((x) => x.membershipId === 'ceo')?.status).toBe('closed');
  });

  it('does not add someone already on the step, and never the submitter', async () => {
    const h = makeHarness();
    const d = template([
      step('s', [person('a'), person('ceo')], {
        escalation: { escalateAfterHours: 1, escalateTo: person('ceo') },
      }),
    ]);
    const s = await h.start(d);
    h.clock.now = new Date(T0.getTime() + HOURS);
    const r = await h.engine.processTimers(s);
    expect(r.effects).toEqual([
      { type: 'escalated', stepIndex: 0, approverIds: [], unresolved: false },
    ]);
    h.clock.now = new Date(T0);
    const d2 = template([
      step('s', [person('a')], {
        escalation: { escalateAfterHours: 1, escalateTo: person('sub') },
      }),
    ]);
    const s2 = await h.start(d2);
    expect((await h.engine.processTimers(s2)).effects).toEqual([]);
    h.clock.now = new Date(T0.getTime() + 2 * HOURS);
    expect((await h.engine.processTimers(s2)).effects).toEqual([
      { type: 'escalated', stepIndex: 0, approverIds: [], unresolved: true },
    ]);
  });

  it('flags an escalation target that cannot be resolved and still keeps the request pending', async () => {
    const h = makeHarness(makeDirectory().setActive('ceo', false));
    const s = await h.start(escDef());
    h.clock.now = new Date(T0.getTime() + 49 * HOURS);
    const r = await h.engine.processTimers(s);
    expect(r.effects.at(-1)).toEqual({
      type: 'escalated',
      stepIndex: 0,
      approverIds: [],
      unresolved: true,
    });
    expect(r.state.status).toBe('pending');
    expect(r.state.steps[0]?.escalatedAt).not.toBeNull();
  });

  it('escalating to a role adds every member', async () => {
    const h = makeHarness();
    const d = template([
      step('s', [person('a')], {
        escalation: { escalateAfterHours: 1, escalateTo: role('finance') },
      }),
    ]);
    const s = await h.start(d);
    h.clock.now = new Date(T0.getTime() + HOURS);
    const r = await h.engine.processTimers(s);
    expect(r.effects[0]).toEqual({
      type: 'escalated',
      stepIndex: 0,
      approverIds: ['fin1', 'fin2'],
      unresolved: false,
    });
  });

  it('ignores closed requests', async () => {
    const h = makeHarness();
    const s = await h.start(escDef());
    const closed = h.engine.cancel(s, { actorId: 'sub' }).state;
    h.clock.now = new Date(T0.getTime() + 100 * HOURS);
    expect((await h.engine.processTimers(closed)).effects).toEqual([]);
  });

  it('a reminder-only policy never escalates', async () => {
    const h = makeHarness();
    const s = await h.start(
      template([step('s', [person('a')], { escalation: { remindAfterHours: 2 } })]),
    );
    expect(active(s).escalationAt).toBeNull();
    h.clock.now = new Date(T0.getTime() + 100 * HOURS);
    expect(effectTypes((await h.engine.processTimers(s)).effects)).toEqual(['reminder_due']);
  });
});

describe('cancel', () => {
  it('closes the active step and waiting steps', async () => {
    const h = makeHarness();
    const s = await h.start(
      template([step('a1', [person('a'), person('b')]), step('a2', [person('c')])]),
    );
    const { state, effects } = h.engine.cancel(s, { actorId: 'sub', reason: '  not needed ' });
    expect(state.status).toBe('cancelled');
    expect(state.finalReason).toBe('not needed');
    expect(state.closedByMembershipId).toBe('sub');
    expect(state.steps.map((x) => x.status)).toEqual(['closed', 'closed']);
    expect(state.steps[0]?.approvers.every((x) => x.status === 'closed')).toBe(true);
    expect(effects).toEqual([{ type: 'request_closed', status: 'cancelled' }]);
  });

  it('cannot cancel or supersede a closed request', async () => {
    const h = makeHarness();
    const s = await h.start(template([step('a1', [person('a')])]));
    const done = await h.decide(s, { actorId: 'a' });
    expect(() => h.engine.cancel(done, { actorId: 'sub' })).toThrowError(EngineError);
    expect(() => h.engine.supersede(done, { actorId: 'sub' })).toThrowError(EngineError);
  });
});

describe('p.17 scenario: purchase routes manager -> finance -> CEO only above the threshold', () => {
  const purchase = template([
    step('manager', [{ type: 'department_manager' }]),
    step('finance', [role('finance')], { rule: rule.any }),
    step('ceo', [person('ceo')], { condition: { field: 'amount', op: 'gt', value: 25000 } }),
  ]);

  it('small purchase: manager then finance, CEO skipped with a recorded reason', async () => {
    const h = makeHarness();
    let s = await h.start(purchase, { data: { amount: '24999.99' } });
    s = await h.decide(await h.decide(s, { actorId: 'mgr' }), { actorId: 'fin1' });
    expect(s.status).toBe('approved');
    expect(s.steps[2]).toMatchObject({ status: 'skipped', activationResult: { activated: false } });
  });

  it('large purchase: all three approve in order', async () => {
    const h = makeHarness();
    let s = await h.start(purchase, { data: { amount: '25000.01' } });
    s = await h.decide(s, { actorId: 'mgr' });
    s = await h.decide(s, { actorId: 'fin1' });
    expect(s.status).toBe('pending');
    expect(active(s).key).toBe('ceo');
    s = await h.decide(s, { actorId: 'ceo' });
    expect(s.status).toBe('approved');
  });

  it('a policy change after submission does not affect the running request (frozen definition)', async () => {
    const h = makeHarness();
    const s = await h.start(purchase, { data: { amount: 30000 } });
    expect(s.definition).toEqual(purchase);
    let t = await h.decide(s, { actorId: 'mgr' });
    t = await h.decide(t, { actorId: 'fin2' });
    expect(active(t).key).toBe('ceo');
  });
});

describe('role approvers at workspace and project scope', () => {
  const WS = '11111111-1111-4111-8111-111111111111';
  const PR = '33333333-3333-4333-8333-333333333333';
  const PR2 = '44444444-4444-4444-8444-444444444444';
  const dirWithScopes = () =>
    makeDirectory()
      .grantProjectRole('pm', PR, 'a')
      .grantProjectRole('pm', PR2, 'b')
      .grantWorkspaceRole('pm', WS, 'c');

  it('resolves the role from the project of the request data', async () => {
    const h = makeHarness(dirWithScopes());
    const s = await h.start(template([step('s', [role('pm')], { rule: rule.any })]), {
      data: { projectId: PR },
    });
    expect(active(s).approvers.map((x) => [x.membershipId, x.source])).toEqual([['a', 'resolved']]);
  });

  it('resolves the role from the workspace of the request data, and from both together', async () => {
    const h = makeHarness(dirWithScopes());
    const s = await h.start(template([step('s', [role('pm')], { rule: rule.any })]), {
      data: { projectId: PR, workspaceId: WS },
    });
    expect(active(s).approvers.map((x) => x.membershipId)).toEqual(['a', 'c']);
  });

  it('does not use grants of another project: the step falls to the exception owner', async () => {
    const h = makeHarness(dirWithScopes());
    const s = await h.start(template([step('s', [role('pm')])]), {
      data: { projectId: '55555555-5555-4555-8555-555555555555' },
    });
    expect(active(s).approvers.map((x) => [x.membershipId, x.source])).toEqual([
      ['boss', 'exception_owner'],
    ]);
  });

  it('keeps using the data scope for steps activated later', async () => {
    const h = makeHarness(dirWithScopes());
    let s = await h.start(
      template([step('first', [person('d')]), step('second', [role('pm')], { rule: rule.any })]),
      { data: { projectId: PR2 } },
    );
    s = await h.decide(s, { actorId: 'd' });
    expect(active(s).key).toBe('second');
    expect(active(s).approvers.map((x) => x.membershipId)).toEqual(['b']);
  });

  it('applies to the exception owner and to escalation targets too', async () => {
    const h = makeHarness(dirWithScopes());
    const def = template(
      [
        step('s', [role('ghost-role')], {
          rule: rule.all,
          escalation: { escalateAfterHours: 1, escalateTo: role('pm') },
        }),
      ],
      { exceptionOwner: role('pm') },
    );
    const s = await h.start(def, { data: { projectId: PR } });
    expect(active(s).approvers.map((x) => [x.membershipId, x.source])).toEqual([
      ['a', 'exception_owner'],
    ]);
    h.clock.now = new Date(T0.getTime() + 2 * HOURS);
    const r = await h.engine.processTimers(s);
    expect(r.effects.at(-1)).toMatchObject({ type: 'escalated', approverIds: [] });
  });

  it('the submitter is still excluded when they hold the scoped role', async () => {
    const dir = dirWithScopes().grantProjectRole('pm', PR, 'sub');
    const h = makeHarness(dir);
    const s = await h.start(template([step('s', [role('pm')], { rule: rule.any })]), {
      data: { projectId: PR },
    });
    expect(active(s).approvers.map((x) => x.membershipId)).toEqual(['a']);
  });
});

describe('withdrawApprover', () => {
  const two = (h: ReturnType<typeof makeHarness>, rl = rule.all) =>
    h.start(
      template([step('s1', [person('a'), person('b')], { rule: rl }), step('s2', [person('c')])]),
    );
  const w = (h: ReturnType<typeof makeHarness>, s: RequestState, id: string) =>
    h.engine.withdrawApprover(s, { membershipId: id, actorId: 'sub' });

  it('an "all" step completes without the withdrawn approver and advances', async () => {
    const h = makeHarness();
    let s = await two(h);
    s = await h.decide(s, { actorId: 'a' });
    const r = await w(h, s, 'b');
    expect(r.state.steps[0]!.status).toBe('approved');
    expect(r.state.currentStepIndex).toBe(1);
    expect(effectTypes(r.effects)).toEqual([
      'approver_withdrawn',
      'step_completed',
      'step_activated',
    ]);
  });

  it('an "all" step keeps waiting for the others, and the withdrawn approver cannot decide', async () => {
    const h = makeHarness();
    const r = await w(h, await two(h), 'b');
    expect(r.state.status).toBe('pending');
    expect(effectTypes(r.effects)).toEqual(['approver_withdrawn']);
    expect(active(r.state).approvers.map((a) => [a.membershipId, a.status])).toEqual([
      ['a', 'pending'],
      ['b', 'closed'],
    ]);
    await expectEngineError(h.decide(r.state, { actorId: 'b' }), ENGINE_ERROR.NOT_ASSIGNED);
  });

  it('the last approver withdrawn routes the step to the exception owner with fresh timers', async () => {
    const h = makeHarness();
    const s0 = await h.start(
      template([step('s1', [person('a')], { rule: rule.any, dueInHours: 24 })]),
    );
    const r = await w(h, s0, 'a');
    expect(r.state.status).toBe('pending');
    expect(active(r.state).exceptionRouted).toBe(true);
    expect(active(r.state).unroutable).toBe(false);
    expect(active(r.state).approvers.map((a) => [a.membershipId, a.source, a.status])).toEqual([
      ['a', 'resolved', 'closed'],
      ['boss', 'exception_owner', 'pending'],
    ]);
    expect(active(r.state).dueAt).toEqual(new Date(T0.getTime() + 24 * HOURS));
    expect(effectTypes(r.effects)).toEqual(['approver_withdrawn', 'step_activated']);
    expect((await h.decide(r.state, { actorId: 'boss' })).status).toBe('approved');
  });

  it('quorum is never lowered: 2 of {a,b,c} with b and c withdrawn needs the exception owner too', async () => {
    const h = makeHarness();
    const s0 = await h.start(
      template([step('s1', [person('a'), person('b'), person('c')], { rule: rule.quorum(2) })]),
    );
    let r = await w(h, s0, 'b');
    expect(active(r.state).unroutable).toBe(false);
    r = await w(h, r.state, 'c');
    // a alone cannot satisfy quorum 2: the exception owner is added instead of approving with one
    expect(active(r.state).approvers.map((a) => [a.membershipId, a.status])).toEqual([
      ['a', 'pending'],
      ['b', 'closed'],
      ['c', 'closed'],
      ['boss', 'pending'],
    ]);
    let s = await h.decide(r.state, { actorId: 'a' });
    expect(s.status).toBe('pending');
    s = await h.decide(s, { actorId: 'boss' });
    expect(s.status).toBe('approved');
  });

  it('a withdrawal never rejects the request, even after a rejection was recorded', async () => {
    const h = makeHarness();
    const s0 = await h.start(
      template([step('s1', [person('a'), person('b'), person('c')], { rule: rule.quorum(2) })]),
    );
    let s = await h.decide(s0, { actorId: 'a' });
    s = await h.decide(s, { actorId: 'b', decision: 'reject', reason: 'no' });
    const r = await w(h, s, 'c');
    expect(r.state.status).toBe('pending');
    expect(effectTypes(r.effects)).not.toContain('request_closed');
  });

  it('with no exception owner the step becomes unroutable and does not auto-approve', async () => {
    const dir = makeDirectory();
    const h = makeHarness(dir);
    const s0 = await h.start(
      template([step('s1', [person('a')], { rule: rule.any })], { exceptionOwner: role('nobody') }),
    );
    const r = await w(h, s0, 'a');
    expect(active(r.state).unroutable).toBe(true);
    expect(r.state.status).toBe('pending');
  });

  it('an unroutable step is not completed by a withdrawal that satisfies the rule', async () => {
    const dir = makeDirectory();
    const h = makeHarness(dir);
    const s0 = await h.start(
      template([step('s1', [person('a'), person('b')], { rule: rule.all })]),
    );
    const s1 = structuredClone(s0);
    s1.steps[0]!.unroutable = true;
    const s2 = await h.decide(s1, { actorId: 'a' });
    const r = await w(h, s2, 'b');
    expect(r.state.steps[0]!.status).toBe('active');
    expect(r.state.status).toBe('pending');
  });

  it('a withdrawn member cannot decide as somebody else delegate either', async () => {
    const h = makeHarness();
    const s0 = await two(h);
    const r = await w(h, s0, 'b');
    await expectEngineError(
      h.engine.decide(r.state, {
        actorId: 'b',
        onBehalfOf: 'a',
        resourceRevision: 1,
        decision: 'approve',
        delegations: [delegation({ delegatorId: 'a', delegateId: 'b' })],
      }),
      ENGINE_ERROR.NOT_ASSIGNED,
    );
  });

  it('is a no-op for decided or unknown members and a repeated withdrawal', async () => {
    const h = makeHarness();
    let s = await two(h);
    s = await h.decide(s, { actorId: 'a' });
    expect((await w(h, s, 'a')).effects).toEqual([]);
    expect((await w(h, s, 'zzz')).effects).toEqual([]);
    const once = await w(h, s, 'b');
    expect((await w(h, once.state, 'b')).effects).toEqual([]);
  });

  it('a withdrawn exception owner is not re-added', async () => {
    const h = makeHarness();
    const s0 = await h.start(template([step('s1', [person('a')], { rule: rule.any })]));
    const routed = await w(h, s0, 'a');
    const again = await w(h, routed.state, 'boss');
    expect(active(again.state).approvers.filter((a) => a.membershipId === 'boss')).toHaveLength(1);
    expect(active(again.state).unroutable).toBe(true);
  });
});
