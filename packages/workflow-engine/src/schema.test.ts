import { describe, expect, it } from 'vitest';
import { ENGINE_ERROR, EngineError } from './errors.js';
import { parseTemplateDefinition } from './schema.js';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';

const valid = () => ({
  exceptionOwner: { type: 'person', membershipId: U1 },
  steps: [
    { key: 'manager', name: 'Manager', approvers: [{ type: 'reporting_line', level: 1 }] },
    {
      key: 'finance',
      name: 'Finance',
      approvers: [{ type: 'role', roleKey: 'finance' }],
      rule: { mode: 'quorum', required: 2 },
      condition: { field: 'budget', op: 'gt', value: 10000 },
      dueInHours: 48,
      escalation: {
        remindAfterHours: 24,
        escalateAfterHours: 48,
        escalateTo: { type: 'person', membershipId: U2 },
      },
    },
  ],
});

function problems(input: unknown): Record<string, unknown> {
  try {
    parseTemplateDefinition(input);
  } catch (e) {
    expect(e).toBeInstanceOf(EngineError);
    expect((e as EngineError).code).toBe(ENGINE_ERROR.INVALID_TEMPLATE);
    return (e as EngineError).details ?? {};
  }
  throw new Error('expected the definition to be rejected');
}

describe('parseTemplateDefinition', () => {
  it('accepts a valid definition and applies defaults', () => {
    const def = parseTemplateDefinition(valid());
    expect(def.separationOfDuties).toBe(true);
    expect(def.steps[0]?.rule).toEqual({ mode: 'all' });
    expect(def.steps[1]?.rule).toEqual({ mode: 'quorum', required: 2 });
  });

  it('honours separationOfDuties: false', () => {
    expect(
      parseTemplateDefinition({ ...valid(), separationOfDuties: false }).separationOfDuties,
    ).toBe(false);
  });

  it.each([
    ['no steps', { ...valid(), steps: [] }],
    [
      'too many steps',
      {
        ...valid(),
        steps: Array.from({ length: 21 }, (_, i) => ({
          key: `s${i}`,
          name: 'x',
          approvers: [{ type: 'department_manager' }],
        })),
      },
    ],
    ['missing exception owner', { steps: valid().steps }],
    [
      'reporting line as exception owner',
      { ...valid(), exceptionOwner: { type: 'reporting_line', level: 1 } },
    ],
    ['unknown top level key', { ...valid(), extra: 1 }],
    ['not an object', 'nope'],
    ['null', null],
  ])('rejects %s', (_n, input) => {
    problems(input);
  });

  it.each([
    ['bad key', { key: 'Bad Key!' }],
    ['empty key', { key: '' }],
    ['blank name', { name: '   ' }],
    ['no approvers', { approvers: [] }],
    ['bad person id', { approvers: [{ type: 'person', membershipId: 'nope' }] }],
    ['unknown approver type', { approvers: [{ type: 'anyone' }] }],
    ['level 0', { approvers: [{ type: 'reporting_line', level: 0 }] }],
    ['level 11', { approvers: [{ type: 'reporting_line', level: 11 }] }],
    ['quorum 0', { rule: { mode: 'quorum', required: 0 } }],
    ['unknown rule', { rule: { mode: 'majority' } }],
    ['negative due', { dueInHours: -1 }],
    ['fractional due', { dueInHours: 1.5 }],
    ['bad op', { condition: { field: 'a', op: 'like', value: 1 } }],
    ['bad field path', { condition: { field: 'a..b', op: 'eq', value: 1 } }],
    ['condition with extra key', { condition: { field: 'a', op: 'eq', value: 1, x: 1 } }],
    ['empty all', { condition: { all: [] } }],
    ['unknown step key', { surprise: true }],
  ])('rejects a step with %s', (_n, patch) => {
    const def = valid();
    Object.assign(def.steps[0]!, patch);
    problems(def);
  });

  it('rejects duplicate step keys', () => {
    const def = valid();
    def.steps[1]!.key = 'manager';
    expect(JSON.stringify(problems(def))).toContain('duplicate step key');
  });

  it('rejects a quorum above the number of named approvers but not for role specs', () => {
    const def = valid();
    def.steps[0] = {
      key: 'q',
      name: 'q',
      approvers: [{ type: 'person', membershipId: U1 }],
      rule: { mode: 'quorum', required: 2 },
    } as never;
    expect(JSON.stringify(problems(def))).toContain('quorum 2 exceeds');
    const roleDef = valid(); // finance step uses a role spec with quorum 2: allowed
    expect(() => parseTemplateDefinition(roleDef)).not.toThrow();
  });

  it('validates escalation consistency', () => {
    const a = valid();
    a.steps[1]!.escalation = { escalateAfterHours: 5 } as never;
    expect(JSON.stringify(problems(a))).toContain('requires escalateTo');
    const b = valid();
    b.steps[1]!.escalation = { escalateTo: { type: 'person', membershipId: U2 } } as never;
    expect(JSON.stringify(problems(b))).toContain('requires escalateAfterHours');
    const c = valid();
    c.steps[1]!.escalation = {} as never;
    expect(JSON.stringify(problems(c))).toContain('needs remindAfterHours');
    const d = valid();
    d.steps[1]!.escalation = {
      remindAfterHours: 50,
      escalateAfterHours: 10,
      escalateTo: { type: 'role', roleKey: 'x' },
    } as never;
    expect(JSON.stringify(problems(d))).toContain('must not come after');
    const e = valid();
    e.steps[1]!.escalation = { remindAfterHours: 3 } as never;
    expect(() => parseTemplateDefinition(e)).not.toThrow();
  });

  it('limits condition nesting depth', () => {
    let cond: unknown = { field: 'a', op: 'eq', value: 1 };
    for (let i = 0; i < 6; i++) cond = { not: cond };
    const def = valid();
    (def.steps[1] as { condition?: unknown }).condition = cond;
    expect(JSON.stringify(problems(def))).toContain('nested deeper');
  });

  it('accepts nested combinators within the depth limit', () => {
    const def = valid();
    (def.steps[1] as { condition?: unknown }).condition = {
      any: [
        {
          all: [
            { field: 'a', op: 'gt', value: 1 },
            { not: { field: 'b', op: 'in', value: ['x', 2] } },
          ],
        },
        { field: 'c', op: 'exists' },
      ],
    };
    expect(() => parseTemplateDefinition(def)).not.toThrow();
  });

  it('reports field paths for structural errors', () => {
    const details = problems({
      ...valid(),
      steps: [{ key: 'A B', name: 'x', approvers: [{ type: 'role', roleKey: 'r' }] }],
    }) as {
      fields: Record<string, string[]>;
    };
    expect(Object.keys(details.fields).join()).toContain('steps.0.key');
  });
});
