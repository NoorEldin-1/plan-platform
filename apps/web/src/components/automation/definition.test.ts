import { describe, expect, it } from 'vitest';
import { workflowDefinition } from '@plan/validation';
import {
  TRIGGER_ID,
  addAction,
  addCondition,
  canMove,
  emptyTrigger,
  fromDefinition,
  moveStep,
  orderFromPositions,
  removeStep,
  stepOfIssue,
  stepsOf,
  textToScalar,
  toDefinition,
  toGraph,
  updateAction,
  updateCondition,
} from './definition';

const complete = {
  trigger: { type: 'event', event: 'task.created' },
  conditions: [
    { path: 'payload.to', op: 'eq', value: 'submitted' },
    { path: 'payload.priority', op: 'in', value: ['high', 'urgent', 3] },
    { path: 'resourceId', op: 'exists' },
    { path: 'payload.flag', op: 'neq', value: true },
  ],
  actions: [
    {
      key: 'task.create',
      input: { projectId: '{{trigger.payload.projectId}}', title: 'Follow up' },
    },
    { key: 'notification.send', input: { recipientMembershipIds: ['m1'], title: 'Hi' } },
  ],
};

describe('definition <-> builder state', () => {
  it('round-trips a complete definition unchanged (and it stays valid for the API schema)', () => {
    const state = fromDefinition(complete);
    expect(toDefinition(state)).toEqual(complete);
    expect(workflowDefinition.safeParse(toDefinition(state)).success).toBe(true);
  });

  it('opens partial or malformed drafts with empty defaults', () => {
    expect(fromDefinition({})).toEqual({
      trigger: { type: 'event', event: '' },
      conditions: [],
      actions: [],
    });
    expect(fromDefinition(null).actions).toEqual([]);
    const odd = fromDefinition({
      trigger: { type: 'schedule', cron: 5 },
      conditions: [{ op: 'weird' }],
      actions: [{ key: 'x', input: [] }, 'junk'],
    });
    expect(odd.trigger).toEqual({ type: 'schedule', cron: '' });
    expect(odd.conditions[0]).toMatchObject({ path: '', op: 'eq', value: '' });
    expect(odd.actions.map((a) => [a.key, a.input])).toEqual([
      ['x', {}],
      ['', {}],
    ]);
  });

  it('reads each trigger type', () => {
    expect(fromDefinition({ trigger: { type: 'at', at: '2027-01-01T00:00:00Z' } }).trigger).toEqual(
      { type: 'at', at: '2027-01-01T00:00:00Z' },
    );
    expect(fromDefinition({ trigger: { type: 'webhook', hookId: 'h' } }).trigger).toEqual({
      type: 'webhook',
      hookId: 'h',
    });
    expect(emptyTrigger('schedule')).toEqual({ type: 'schedule', cron: '' });
  });

  it('types condition values: numbers and booleans are read as such, lists split on commas', () => {
    expect(textToScalar(' 42 ')).toBe(42);
    expect(textToScalar('false')).toBe(false);
    expect(textToScalar('submitted')).toBe('submitted');
    expect(textToScalar('12345678901234567890')).toBe('12345678901234567890');
    let s = addCondition(fromDefinition({})).state;
    const id = s.conditions[0]!.id;
    s = updateCondition(s, id, { path: ' payload.x ', op: 'in', value: 'a, 2, ,true' });
    expect(toDefinition(s).conditions).toEqual([
      { path: 'payload.x', op: 'in', value: ['a', 2, true] },
    ]);
    s = updateCondition(s, id, { op: 'exists' });
    expect(toDefinition(s).conditions).toEqual([{ path: 'payload.x', op: 'exists' }]);
  });
});

describe('editing steps (the keyboard step list)', () => {
  it('adds, moves within a group and removes steps', () => {
    let s = fromDefinition(complete);
    const added = addAction(s, 'task.transition');
    s = added.state;
    expect(s.actions.map((a) => a.key)).toEqual([
      'task.create',
      'notification.send',
      'task.transition',
    ]);
    expect(canMove(s, added.id, 1)).toBe(false);
    expect(canMove(s, added.id, -1)).toBe(true);
    s = moveStep(s, added.id, -1);
    s = moveStep(s, added.id, -1);
    expect(s.actions.map((a) => a.key)).toEqual([
      'task.transition',
      'task.create',
      'notification.send',
    ]);
    // Out of range moves are ignored.
    expect(moveStep(s, added.id, -1)).toEqual(s);
    // Conditions never mix with actions.
    const firstCondition = s.conditions[0]!.id;
    expect(canMove(s, firstCondition, -1)).toBe(false);
    s = removeStep(s, added.id);
    expect(s.actions).toHaveLength(2);
    s = updateAction(s, s.actions[0]!.id, { input: { title: 'x' } });
    expect(s.actions[0]!.input).toEqual({ title: 'x' });
    expect(canMove(s, TRIGGER_ID, 1)).toBe(false);
  });

  it('lists steps in execution order: trigger, conditions, actions', () => {
    const s = fromDefinition(complete);
    expect(stepsOf(s).map((x) => [x.kind, x.index])).toEqual([
      ['trigger', 0],
      ['condition', 0],
      ['condition', 1],
      ['condition', 2],
      ['condition', 3],
      ['action', 0],
      ['action', 1],
    ]);
  });
});

describe('graph mapping (React Flow canvas)', () => {
  it('lays steps out in one column linked in order', () => {
    const s = fromDefinition({ ...complete, conditions: complete.conditions.slice(0, 1) });
    const { nodes, edges } = toGraph(s);
    expect(nodes.map((n) => n.data.kind)).toEqual(['trigger', 'condition', 'action', 'action']);
    expect(nodes.map((n) => n.position.y)).toEqual([0, 110, 220, 330]);
    expect(edges.map((e) => [e.source, e.target])).toEqual([
      [TRIGGER_ID, s.conditions[0]!.id],
      [s.conditions[0]!.id, s.actions[0]!.id],
      [s.actions[0]!.id, s.actions[1]!.id],
    ]);
  });

  it('reorders a group after a drag from the node positions (only within the group)', () => {
    const s = fromDefinition(complete);
    const [a0, a1] = s.actions;
    const next = orderFromPositions(s, a0!.id, { [a0!.id]: 900, [a1!.id]: 550 });
    expect(next.actions.map((a) => a.key)).toEqual(['notification.send', 'task.create']);
    expect(next.conditions).toEqual(s.conditions);
    expect(orderFromPositions(s, TRIGGER_ID, {})).toBe(s);
  });

  it('points API validation issues at their step', () => {
    const s = fromDefinition(complete);
    expect(stepOfIssue(s, 'trigger.cron')).toBe(TRIGGER_ID);
    expect(stepOfIssue(s, 'actions.1.input.title')).toBe(s.actions[1]!.id);
    expect(stepOfIssue(s, 'conditions.0.value')).toBe(s.conditions[0]!.id);
    expect(stepOfIssue(s, 'actions.9.key')).toBeNull();
    expect(stepOfIssue(s, 'name')).toBeNull();
  });
});
