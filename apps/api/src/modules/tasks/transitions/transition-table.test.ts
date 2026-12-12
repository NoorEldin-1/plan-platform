import {
  can,
  DEFAULT_ROLES,
  DEFAULT_ROLE_KEYS,
  type DefaultRoleKey,
  type Principal,
} from '@plan/permissions';
import { TASK_STATUSES, type TaskStatus } from '@plan/validation';
import { describe, expect, it } from 'vitest';
import {
  BLOCKABLE,
  CANCELLABLE,
  TRANSITION_ACTIONS,
  TRANSITION_DENIAL,
  TRANSITION_RULES,
  evaluateTransition,
  requiredPermissions,
  rulesBetween,
  targetsFrom,
  type TransitionChannel,
} from './transition-table.js';

/**
 * The state machine as an independent ORACLE: the legal moves are written out by hand from spec p.5 and compared
 * with the table the service runs on. Then every pair of the 10 states is evaluated through every channel, and
 * every legal move is evaluated for every default role (with and without being a participant of the task).
 */

type Pair = `${TaskStatus}>${TaskStatus}`;
const pair = (from: TaskStatus, to: TaskStatus): Pair => `${from}>${to}`;

/** Moves a person makes through `POST /tasks/:id/transitions`. */
const USER_MOVES: readonly Pair[] = [
  'backlog>todo',
  'todo>backlog',
  'backlog>in_progress',
  'todo>in_progress',
  'changes_requested>in_progress',
  'submitted>in_review',
  'in_review>changes_requested',
  'in_review>pending_approval',
  'in_review>completed',
  'completed>in_progress',
  'todo>blocked',
  'in_progress>blocked',
  'changes_requested>blocked',
  'blocked>todo',
  'blocked>in_progress',
  'blocked>changes_requested',
  'backlog>cancelled',
  'todo>cancelled',
  'in_progress>cancelled',
  'submitted>cancelled',
  'in_review>cancelled',
  'pending_approval>cancelled',
  'changes_requested>cancelled',
  'blocked>cancelled',
  'cancelled>backlog',
];
/** Moves only `POST /tasks/:id/submit` makes. */
const SUBMIT_MOVES: readonly Pair[] = ['in_progress>submitted', 'changes_requested>submitted'];
/** Moves only the approval engine's outcome makes. */
const ENGINE_MOVES: readonly Pair[] = [
  'pending_approval>completed',
  'pending_approval>changes_requested',
  'pending_approval>in_review',
];

const movesOf = (channel: TransitionChannel): Pair[] =>
  TRANSITION_RULES.filter((r) => r.channel === channel).map((r) => pair(r.from, r.to));
const unique = <T>(xs: readonly T[]): T[] => [...new Set(xs)];

const ALL_PAIRS = TASK_STATUSES.flatMap((from) => TASK_STATUSES.map((to) => [from, to] as const));

describe('transition table', () => {
  it('lists exactly the moves of spec p.5 per channel', () => {
    expect(unique(movesOf('user')).sort()).toEqual([...USER_MOVES].sort());
    expect(unique(movesOf('submit')).sort()).toEqual([...SUBMIT_MOVES].sort());
    expect(unique(movesOf('engine')).sort()).toEqual([...ENGINE_MOVES].sort());
  });

  it('has no duplicate (from, to, channel, action) rule and only known actions', () => {
    const keys = TRANSITION_RULES.map((r) => `${r.from}>${r.to}:${r.channel}:${r.action}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const r of TRANSITION_RULES) expect(TRANSITION_ACTIONS).toContain(r.action);
    // `revise` is applied by a material edit (task-revision.hook), not by the table
    for (const a of TRANSITION_ACTIONS.filter((x) => x !== 'revise'))
      expect(TRANSITION_RULES.some((r) => r.action === a)).toBe(true);
  });

  it('never moves a task to the state it is in, and never into backlog/todo from review states', () => {
    expect(TRANSITION_RULES.filter((r) => r.from === r.to)).toEqual([]);
    for (const from of ['submitted', 'in_review', 'pending_approval', 'completed'] as const) {
      expect(targetsFrom(from, 'user')).not.toContain('todo');
      expect(targetsFrom(from, 'user')).not.toContain('backlog');
    }
  });

  it('can only be cancelled from open states, and blocked only from active work', () => {
    expect([...CANCELLABLE].sort()).toEqual(
      TASK_STATUSES.filter((s) => s !== 'completed' && s !== 'cancelled').sort(),
    );
    expect([...BLOCKABLE].sort()).toEqual(['changes_requested', 'in_progress', 'todo']);
    expect(rulesBetween('completed', 'cancelled')).toEqual([]);
    expect(rulesBetween('cancelled', 'cancelled')).toEqual([]);
  });

  it('requires a reason exactly where spec p.5 asks for one', () => {
    const needsReason = unique(
      TRANSITION_RULES.filter((r) => r.reasonRequired).map((r) => r.action),
    ).sort();
    expect(needsReason).toEqual(
      [
        'approval_changes',
        'block',
        'cancel',
        'reject',
        'reopen',
        'request_changes',
        'restore',
      ].sort(),
    );
  });
});

describe('evaluateTransition: every pair of states x channel x approval policy', () => {
  const channels: TransitionChannel[] = ['user', 'submit', 'engine'];
  const cases = ALL_PAIRS.flatMap(([from, to]) =>
    channels.flatMap((channel) =>
      [false, true].map((approvalRequired) => ({ from, to, channel, approvalRequired })),
    ),
  );

  it.each(cases)(
    '$from -> $to via $channel (approvalRequired=$approvalRequired)',
    ({ from, to, channel, approvalRequired }) => {
      const verdict = evaluateTransition({
        from,
        to,
        channel,
        reason: 'because',
        approvalRequired,
        previousStatus: from === 'blocked' ? to : null,
      });
      const p = pair(from, to);
      const own: readonly Pair[] =
        channel === 'user' ? USER_MOVES : channel === 'submit' ? SUBMIT_MOVES : ENGINE_MOVES;
      if (from === to) {
        expect(verdict).toMatchObject({ ok: false, code: TRANSITION_DENIAL.SAME_STATE });
        return;
      }
      if (own.includes(p)) {
        // The only refusals of a legal pair are the policy ones (complete <-> pass review).
        if (p === 'in_review>completed' && approvalRequired)
          expect(verdict).toMatchObject({ ok: false, code: TRANSITION_DENIAL.APPROVAL_REQUIRED });
        else if (p === 'in_review>pending_approval' && !approvalRequired)
          expect(verdict).toMatchObject({
            ok: false,
            code: TRANSITION_DENIAL.APPROVAL_NOT_REQUIRED,
          });
        else {
          expect(verdict.ok).toBe(true);
          if (verdict.ok) expect(verdict.rule.channel).toBe(channel);
        }
        return;
      }
      expect(verdict.ok).toBe(false);
      if (verdict.ok) return;
      // A move that exists on ANOTHER channel gets a precise code; anything else is simply illegal.
      if (USER_MOVES.includes(p) || SUBMIT_MOVES.includes(p) || ENGINE_MOVES.includes(p)) {
        if (ENGINE_MOVES.includes(p) && channel !== 'engine')
          expect(verdict.code).toBe(TRANSITION_DENIAL.ENGINE_ONLY);
        else if (SUBMIT_MOVES.includes(p) && channel !== 'submit')
          expect(verdict.code).toBe(TRANSITION_DENIAL.USE_SUBMIT);
        else expect(verdict.code).toBe(TRANSITION_DENIAL.NOT_ALLOWED);
      } else {
        expect(verdict.code).toBe(TRANSITION_DENIAL.NOT_ALLOWED);
      }
    },
  );

  it('prefers the user rule over the engine rule when a pair exists on both channels', () => {
    // pending_approval -> in_review is engine-only; a person is told so.
    expect(
      evaluateTransition({
        from: 'pending_approval',
        to: 'in_review',
        channel: 'user',
        approvalRequired: true,
      }),
    ).toMatchObject({ ok: false, code: TRANSITION_DENIAL.ENGINE_ONLY });
    // pending_approval -> completed too: approval gates completion, nobody completes it by hand.
    expect(
      evaluateTransition({
        from: 'pending_approval',
        to: 'completed',
        channel: 'user',
        approvalRequired: true,
      }),
    ).toMatchObject({ ok: false, code: TRANSITION_DENIAL.ENGINE_ONLY });
  });
});

describe('evaluateTransition: reasons and unblock targets', () => {
  const base = { channel: 'user' as const, approvalRequired: false };

  it.each([
    ['todo', 'blocked'],
    ['in_progress', 'blocked'],
    ['changes_requested', 'blocked'],
    ['in_review', 'changes_requested'],
    ['completed', 'in_progress'],
    ['backlog', 'cancelled'],
    ['pending_approval', 'cancelled'],
    ['cancelled', 'backlog'],
  ] as const)('%s -> %s needs a reason (blank does not count)', (from, to) => {
    for (const reason of [undefined, null, '', '   ', '\n\t'])
      expect(evaluateTransition({ ...base, from, to, reason })).toMatchObject({
        ok: false,
        code: TRANSITION_DENIAL.REASON_REQUIRED,
      });
    expect(evaluateTransition({ ...base, from, to, reason: 'why' }).ok).toBe(true);
  });

  it.each([
    ['backlog', 'todo'],
    ['todo', 'in_progress'],
    ['submitted', 'in_review'],
    ['in_review', 'completed'],
    ['blocked', 'todo'],
  ] as const)('%s -> %s needs no reason', (from, to) => {
    expect(evaluateTransition({ ...base, from, to, previousStatus: 'todo' }).ok).toBe(true);
  });

  it('unblocks to the interrupted state or restarts the work, never anywhere else', () => {
    const ok = (previousStatus: TaskStatus | null, to: TaskStatus) =>
      evaluateTransition({ ...base, from: 'blocked', to, previousStatus }).ok;
    expect(ok('todo', 'todo')).toBe(true);
    expect(ok('todo', 'in_progress')).toBe(true);
    expect(ok('todo', 'changes_requested')).toBe(false);
    expect(ok('in_progress', 'in_progress')).toBe(true);
    expect(ok('in_progress', 'todo')).toBe(true);
    expect(ok('in_progress', 'changes_requested')).toBe(false);
    expect(ok('changes_requested', 'changes_requested')).toBe(true);
    expect(ok('changes_requested', 'in_progress')).toBe(true);
    expect(ok('changes_requested', 'todo')).toBe(true);
    // Unknown history: a plain restart is fine, claiming a review-driven state is not.
    expect(ok(null, 'todo')).toBe(true);
    expect(ok(null, 'in_progress')).toBe(true);
    expect(ok(null, 'changes_requested')).toBe(false);
    for (const to of [
      'backlog',
      'submitted',
      'in_review',
      'pending_approval',
      'completed',
    ] as const)
      expect(ok('todo', to)).toBe(false);
    expect(
      evaluateTransition({
        ...base,
        from: 'blocked',
        to: 'changes_requested',
        previousStatus: 'in_progress',
      }),
    ).toMatchObject({ ok: false, code: TRANSITION_DENIAL.UNBLOCK_TARGET });
  });

  it('completing is the no-policy path; passing the review is the policy path', () => {
    const complete = { from: 'in_review', to: 'completed', channel: 'user' } as const;
    const pass = { from: 'in_review', to: 'pending_approval', channel: 'user' } as const;
    expect(evaluateTransition({ ...complete, approvalRequired: false }).ok).toBe(true);
    expect(evaluateTransition({ ...complete, approvalRequired: true })).toMatchObject({
      ok: false,
      code: TRANSITION_DENIAL.APPROVAL_REQUIRED,
    });
    expect(evaluateTransition({ ...pass, approvalRequired: true }).ok).toBe(true);
    expect(evaluateTransition({ ...pass, approvalRequired: false })).toMatchObject({
      ok: false,
      code: TRANSITION_DENIAL.APPROVAL_NOT_REQUIRED,
    });
  });
});

// ---- roles ------------------------------------------------------------------------------------------------------

const ORG = 'org-1';
const USER = 'user-1';
const principalOf = (role: DefaultRoleKey): Principal => ({
  userId: USER,
  organizationId: ORG,
  status: 'active',
  membershipType: DEFAULT_ROLES[role].isClientRole ? 'client' : 'internal',
  grants: [{ role: DEFAULT_ROLES[role], scopeType: 'org', scopeId: ORG }],
});
const resource = (participant: boolean) => ({
  organizationId: ORG,
  scopes: [{ type: 'project' as const, id: 'project-1' }],
  participantIds: participant ? [USER] : [],
});

/** Hand-written authority per default role (spec p.3 + packages/permissions roles), independent of the table. */
const MANAGERS: readonly DefaultRoleKey[] = [
  'owner',
  'department_manager',
  'project_manager',
  'team_lead',
];
const REVIEWERS: readonly DefaultRoleKey[] = ['owner', 'department_manager', 'team_lead'];
const PARTICIPANT_ONLY: readonly DefaultRoleKey[] = ['employee', 'creator_designer'];

type Authority = 'move' | 'review' | 'submit' | 'manage';
const AUTHORITY: Record<string, Authority> = {
  plan: 'move',
  unplan: 'move',
  start: 'move',
  resume: 'move',
  submit: 'submit',
  claim_review: 'review',
  request_changes: 'review',
  pass_review: 'review',
  complete: 'review',
  reopen: 'review',
  block: 'move',
  unblock: 'move',
  cancel: 'manage',
  restore: 'manage',
};

function roleMayDo(role: DefaultRoleKey, authority: Authority, participant: boolean): boolean {
  switch (authority) {
    case 'move':
    case 'submit':
      return MANAGERS.includes(role) || (PARTICIPANT_ONLY.includes(role) && participant);
    case 'review':
      return REVIEWERS.includes(role);
    case 'manage':
      return MANAGERS.includes(role);
  }
}

describe('who may make each move (every legal move x every default role x participant or not)', () => {
  const personRules = TRANSITION_RULES.filter((r) => r.channel !== 'engine');
  const cases = personRules.flatMap((rule) =>
    DEFAULT_ROLE_KEYS.flatMap((role) =>
      [false, true].map((participant) => ({
        label: `${rule.from}>${rule.to} (${rule.action})`,
        rule,
        role,
        participant,
      })),
    ),
  );

  it.each(cases)('$label as $role (participant=$participant)', ({ rule, role, participant }) => {
    const principal = principalOf(role);
    const allowed = requiredPermissions(rule.from, rule.to, rule.channel).every((p) =>
      can(principal, p, resource(participant)),
    );
    const expected = roleMayDo(role, AUTHORITY[rule.action]!, participant);
    expect(allowed, `${role} ${rule.action} participant=${participant}`).toBe(expected);
  });

  it('only owners, department managers, project managers and team leads can cancel; no one else even as a participant', () => {
    for (const role of DEFAULT_ROLE_KEYS) {
      const allowed = requiredPermissions('todo', 'cancelled', 'user').every((p) =>
        can(principalOf(role), p, resource(true)),
      );
      expect(allowed).toBe(MANAGERS.includes(role));
    }
  });

  it('engine moves require no permission (the approval engine authorizes its own decisions)', () => {
    for (const r of TRANSITION_RULES.filter((x) => x.channel === 'engine'))
      expect(r.permissions).toEqual([]);
  });

  it('a client / guest holds none of the task state permissions', () => {
    const p = principalOf('client');
    for (const rule of personRules)
      expect(rule.permissions.every((perm) => can(p, perm, resource(true)))).toBe(false);
  });

  it('a suspended member holds none either', () => {
    const p: Principal = { ...principalOf('owner'), status: 'suspended' };
    for (const rule of personRules)
      expect(rule.permissions.some((perm) => can(p, perm, resource(true)))).toBe(false);
  });
});
