import { describe, expect, it } from 'vitest';
import { evaluateGroup, groupMembers, requiredApprovals } from './group.js';
import type { ApproverState, DecisionKind, GroupRule } from './types.js';

const ap = (
  id: string,
  kind: DecisionKind | null,
  source: ApproverState['source'] = 'resolved',
): ApproverState => ({
  membershipId: id,
  source,
  status: kind ? 'decided' : 'pending',
  decision: kind
    ? {
        kind,
        actorId: id,
        delegationId: null,
        reason: kind === 'approve' ? null : 'r',
        at: new Date(0),
      }
    : null,
});

const all: GroupRule = { mode: 'all' };
const any: GroupRule = { mode: 'any' };
const q = (required: number): GroupRule => ({ mode: 'quorum', required });

describe('requiredApprovals', () => {
  it.each([
    [all, 3, 3],
    [any, 3, 1],
    [any, 0, 0],
    [q(2), 3, 2],
    [q(5), 3, 3],
  ] as const)('%j over %i members needs %i', (rule, total, expected) => {
    expect(requiredApprovals(rule, total)).toBe(expected);
  });
});

describe('evaluateGroup', () => {
  it('all: pending until everyone approved', () => {
    expect(evaluateGroup(all, [ap('a', 'approve'), ap('b', null)]).outcome).toBe('pending');
    expect(evaluateGroup(all, [ap('a', 'approve'), ap('b', 'approve')]).outcome).toBe('approved');
  });
  it('all: a single rejection is final even with others pending', () => {
    expect(evaluateGroup(all, [ap('a', 'reject'), ap('b', null)]).outcome).toBe('rejected');
  });
  it('any: one approval wins, rejections alone are not final while someone can still approve', () => {
    expect(evaluateGroup(any, [ap('a', 'reject'), ap('b', null)]).outcome).toBe('pending');
    expect(evaluateGroup(any, [ap('a', 'reject'), ap('b', 'approve')]).outcome).toBe('approved');
    expect(evaluateGroup(any, [ap('a', 'reject'), ap('b', 'reject')]).outcome).toBe('rejected');
  });
  it('quorum: approved at N, rejected only when N is unreachable', () => {
    const three = [ap('a', null), ap('b', null), ap('c', null)];
    expect(evaluateGroup(q(2), three).outcome).toBe('pending');
    expect(
      evaluateGroup(q(2), [ap('a', 'approve'), ap('b', 'approve'), ap('c', null)]).outcome,
    ).toBe('approved');
    expect(evaluateGroup(q(2), [ap('a', 'reject'), ap('b', null), ap('c', null)]).outcome).toBe(
      'pending',
    );
    expect(evaluateGroup(q(2), [ap('a', 'reject'), ap('b', 'reject'), ap('c', null)]).outcome).toBe(
      'rejected',
    );
    expect(
      evaluateGroup(q(2), [ap('a', 'approve'), ap('b', 'reject'), ap('c', 'reject')]).outcome,
    ).toBe('rejected');
  });
  it('counts a change request as a non-approval', () => {
    const e = evaluateGroup(q(2), [ap('a', 'request_changes'), ap('b', 'approve'), ap('c', null)]);
    expect(e).toMatchObject({ approvals: 1, changeRequests: 1, pending: 1, outcome: 'pending' });
  });
  it('an empty group never completes by itself', () => {
    for (const rule of [all, any, q(1)]) expect(evaluateGroup(rule, []).outcome).toBe('pending');
  });
  it('ignores escalation approvers in the group maths', () => {
    const members = [ap('a', 'approve'), ap('b', null), ap('esc', 'approve', 'escalation')];
    expect(groupMembers(members)).toHaveLength(2);
    expect(evaluateGroup(all, members)).toMatchObject({
      approvals: 1,
      total: 2,
      outcome: 'pending',
    });
  });
  it('reports the stored rule data', () => {
    expect(evaluateGroup(q(2), [ap('a', 'approve'), ap('b', null), ap('c', null)])).toEqual({
      rule: 'quorum',
      required: 2,
      approvals: 1,
      rejections: 0,
      changeRequests: 0,
      pending: 2,
      total: 3,
      outcome: 'pending',
    });
  });
});
