import type { EngineEffect, RequestState } from '../index.js';
import { describe, expect, it } from 'vitest';
import { APPROVAL_EVENT, eventsFromEffects, type RequestEventContext } from './events.js';

const ctx: RequestEventContext = {
  requestId: 'req-1',
  version: 4,
  resourceType: 'doc',
  resourceId: 'res-1',
  resourceRevision: 3,
  templateKey: 'tpl',
  templateVersion: 2,
  submitterMembershipId: 'sub',
  actorMembershipId: 'act',
};

const due = new Date('2026-12-12T10:00:00.000Z');
const closedAt = new Date('2026-12-13T10:00:00.000Z');
const state = {
  steps: [
    { key: 'review', dueAt: due },
    { key: 'final', dueAt: null },
  ],
  finalReason: 'done',
  closedByMembershipId: 'ceo',
  closedAt,
  data: { amount: '10' },
} as unknown as RequestState;

describe('eventsFromEffects', () => {
  it('returns nothing for no effects', () => {
    expect(eventsFromEffects([], ctx, state)).toEqual([]);
  });

  it('maps every effect type to its stable event type, in order', () => {
    const effects: EngineEffect[] = [
      { type: 'step_skipped', stepIndex: 0, result: { r: 1 } },
      {
        type: 'step_activated',
        stepIndex: 0,
        approverIds: ['a'],
        exceptionRouted: false,
        unroutable: false,
      },
      {
        type: 'decision_recorded',
        stepIndex: 0,
        approverId: 'a',
        actorId: 'b',
        delegationId: 'd',
        decision: 'reject',
        reason: 'no',
        ruleResult: {},
      },
      { type: 'step_completed', stepIndex: 0, outcome: 'rejected', ruleResult: {} },
      { type: 'request_closed', status: 'rejected' },
      { type: 'reminder_due', stepIndex: 1, approverIds: ['a'] },
      { type: 'escalated', stepIndex: 1, approverIds: ['boss'], unresolved: false },
    ];
    const out = eventsFromEffects(effects, ctx, state);
    expect(out.map((e) => e.eventType)).toEqual([
      APPROVAL_EVENT.STEP_SKIPPED,
      APPROVAL_EVENT.STEP_ACTIVATED,
      APPROVAL_EVENT.DECISION_RECORDED,
      APPROVAL_EVENT.STEP_COMPLETED,
      APPROVAL_EVENT.REQUEST_CLOSED,
      APPROVAL_EVENT.REMINDER_DUE,
      APPROVAL_EVENT.ESCALATED,
    ]);
  });

  it('gives each event a unique, deterministic idempotency key', () => {
    const effects: EngineEffect[] = [
      { type: 'request_closed', status: 'approved' },
      { type: 'request_closed', status: 'approved' },
    ];
    const a = eventsFromEffects(effects, ctx, state);
    const b = eventsFromEffects(effects, ctx, state);
    expect(a.map((e) => e.payload.eventKey)).toEqual(['req-1:4:0', 'req-1:4:1']);
    expect(b).toEqual(a);
  });

  it('carries the request identity on every payload', () => {
    const [e] = eventsFromEffects([{ type: 'step_skipped', stepIndex: 0, result: {} }], ctx, state);
    expect(e!.payload).toMatchObject({
      requestId: 'req-1',
      resourceType: 'doc',
      resourceId: 'res-1',
      resourceRevision: 3,
      templateKey: 'tpl',
      templateVersion: 2,
      submitterMembershipId: 'sub',
      requestVersion: 4,
    });
  });

  it('step activation includes the step key and due date', () => {
    const [e] = eventsFromEffects(
      [
        {
          type: 'step_activated',
          stepIndex: 0,
          approverIds: ['a', 'b'],
          exceptionRouted: true,
          unroutable: false,
        },
      ],
      ctx,
      state,
    );
    expect(e!.payload).toMatchObject({
      stepKey: 'review',
      approverMembershipIds: ['a', 'b'],
      exceptionRouted: true,
      dueAt: due.toISOString(),
    });
    const [n] = eventsFromEffects(
      [
        {
          type: 'step_activated',
          stepIndex: 1,
          approverIds: [],
          exceptionRouted: false,
          unroutable: true,
        },
      ],
      ctx,
      state,
    );
    expect(n!.payload).toMatchObject({ stepKey: 'final', dueAt: null, unroutable: true });
  });

  it('closing includes the outcome, reason, closer, time and data', () => {
    const [e] = eventsFromEffects([{ type: 'request_closed', status: 'approved' }], ctx, state);
    expect(e!.payload).toMatchObject({
      status: 'approved',
      reason: 'done',
      closedByMembershipId: 'ceo',
      closedAt: closedAt.toISOString(),
      data: { amount: '10' },
    });
  });

  it('a decision carries who decided, on whose behalf and why', () => {
    const [e] = eventsFromEffects(
      [
        {
          type: 'decision_recorded',
          stepIndex: 0,
          approverId: 'a',
          actorId: 'b',
          delegationId: 'd',
          decision: 'request_changes',
          reason: 'fix',
          ruleResult: { x: 1 },
        },
      ],
      ctx,
      state,
    );
    expect(e!.payload).toMatchObject({
      approverMembershipId: 'a',
      actorMembershipId: 'b',
      delegationId: 'd',
      decision: 'request_changes',
      reason: 'fix',
      ruleResult: { x: 1 },
    });
  });
});
