import { describe, expect, it } from 'vitest';
import type { TemplateDefinition } from '../api/approvals';
import {
  emptyEditorState,
  fromDefinition,
  isParallel,
  newStep,
  sameDefinition,
  toDefinition,
  validateEditor,
} from './definition';

const M1 = '11111111-1111-4111-8111-111111111111';
const M2 = '22222222-2222-4222-8222-222222222222';

const definition: TemplateDefinition = {
  steps: [
    {
      key: 'qa',
      name: 'QA review',
      approvers: [{ type: 'person', membershipId: M1 }],
      rule: { mode: 'all' },
    },
    {
      key: 'budget',
      name: 'Budget',
      approvers: [
        { type: 'person', membershipId: M1 },
        { type: 'person', membershipId: M2 },
        { type: 'role', roleKey: 'executive' },
      ],
      rule: { mode: 'quorum', required: 2 },
      condition: { field: 'amount', op: 'gte', value: 10000 },
      dueInHours: 48,
      escalation: {
        remindAfterHours: 24,
        escalateAfterHours: 72,
        escalateTo: { type: 'role', roleKey: 'owner' },
      },
    },
  ],
  exceptionOwner: { type: 'person', membershipId: M1 },
  separationOfDuties: true,
};

describe('template editor model', () => {
  it('round-trips a definition (sequential + parallel quorum + conditional + escalation)', () => {
    const state = fromDefinition(definition);
    expect(validateEditor(state)).toEqual([]);
    expect(toDefinition(state)).toEqual(definition);
  });

  it('keeps a composite condition untouched', () => {
    const composite = {
      all: [
        { field: 'amount', op: 'gt' as const, value: 5 },
        { not: { field: 'region', op: 'eq' as const, value: 'eg' } },
      ],
    };
    const def: TemplateDefinition = {
      ...definition,
      steps: [{ ...definition.steps[0]!, condition: composite }],
    };
    const state = fromDefinition(def);
    expect(state.steps[0]!.condition.kind).toBe('composite');
    expect(toDefinition(state).steps[0]!.condition).toEqual(composite);
  });

  it('parses condition values by operator', () => {
    const state = fromDefinition(definition);
    const step = state.steps[1]!;
    step.condition = { kind: 'leaf', field: 'region', op: 'in', value: 'eg, 12, sa' };
    expect(toDefinition(state).steps[1]!.condition).toEqual({
      field: 'region',
      op: 'in',
      value: ['eg', 12, 'sa'],
    });
    step.condition = { kind: 'leaf', field: 'vip', op: 'exists', value: '' };
    expect(toDefinition(state).steps[1]!.condition).toEqual({ field: 'vip', op: 'exists' });
    step.condition = { kind: 'leaf', field: 'vip', op: 'eq', value: 'true' };
    expect(toDefinition(state).steps[1]!.condition).toEqual({
      field: 'vip',
      op: 'eq',
      value: true,
    });
  });

  it('reports every problem with a step and a field', () => {
    const state = emptyEditorState();
    const step = state.steps[0]!;
    step.mode = 'quorum';
    step.required = '5';
    step.approvers = [
      { ...step.approvers[0]!, type: 'person', membershipId: M1 },
      { ...step.approvers[0]!, uid: 'x', type: 'person', membershipId: M2 },
    ];
    step.condition = { kind: 'leaf', field: '1bad', op: 'gt', value: '' };
    step.escalateAfterHours = '10';
    step.remindAfterHours = '20';
    step.dueInHours = '0';
    const codes = validateEditor(state).map((p) => `${p.step}:${p.field}:${p.code}`);
    expect(codes).toEqual(
      expect.arrayContaining([
        '0:name:stepName',
        '0:required:quorumExceeds',
        '0:dueInHours:hours',
        '0:conditionField:conditionField',
        '0:conditionValue:conditionValue',
        '0:escalateTo:escalationNeedsTarget',
        '0:remindAfterHours:remindAfterEscalate',
        '-1:exceptionOwner:exceptionOwner',
      ]),
    );
  });

  it('flags missing approvers and an out-of-range quorum', () => {
    const state = emptyEditorState();
    state.exceptionOwner = { type: 'role', membershipId: '', roleKey: 'owner' };
    const step = state.steps[0]!;
    step.name = 'Only step';
    step.mode = 'quorum';
    step.required = '0';
    const codes = validateEditor(state).map((p) => p.code);
    expect(codes).toContain('approverMissing');
    expect(codes).toContain('quorumRange');
  });

  it('gives new steps unique keys', () => {
    const a = newStep([]);
    const b = newStep([a.key]);
    expect(b.key).not.toBe(a.key);
    expect(newStep(['step-2']).key).toBe('step-3');
  });

  it('compares definitions regardless of key order', () => {
    const copy = JSON.parse(JSON.stringify(definition)) as TemplateDefinition;
    expect(sameDefinition(definition, copy)).toBe(true);
    copy.steps[0]!.name = 'Changed';
    expect(sameDefinition(definition, copy)).toBe(false);
  });

  it('treats a step with several approvers as parallel', () => {
    expect(isParallel({ approvers: [1] })).toBe(false);
    expect(isParallel({ approvers: [1, 2] })).toBe(true);
  });
});
