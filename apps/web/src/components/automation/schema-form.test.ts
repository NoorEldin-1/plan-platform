import { describe, expect, it } from 'vitest';
import { fieldsOf, fromFieldText, missingRequired, setInput, toFieldText } from './schema-form';

// The shape `z.toJSONSchema(..., { io: 'input' })` produces for the task.create action.
const taskCreate = {
  type: 'object',
  properties: {
    projectId: { type: 'string', format: 'uuid' },
    title: { type: 'string', minLength: 1, maxLength: 300 },
    description: { type: 'string', maxLength: 20000 },
    priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] },
    assigneeMembershipIds: { type: 'array', items: { type: 'string', format: 'uuid' } },
    dueDate: { type: 'string', format: 'date' },
    resourceRevision: { type: 'integer', minimum: 1 },
    data: { type: 'object', additionalProperties: {} },
    flag: { type: 'boolean' },
    anything: {},
  },
  required: ['title', 'projectId'],
  additionalProperties: false,
};

describe('fieldsOf', () => {
  it('generates one field per property, required first, with a kind for each schema type', () => {
    const fields = fieldsOf(taskCreate);
    expect(fields.map((f) => [f.name, f.kind, f.required])).toEqual([
      ['projectId', 'text', true],
      ['title', 'text', true],
      ['description', 'textarea', false],
      ['priority', 'enum', false],
      ['assigneeMembershipIds', 'list', false],
      ['dueDate', 'text', false],
      ['resourceRevision', 'number', false],
      ['data', 'json', false],
      ['flag', 'boolean', false],
      ['anything', 'json', false],
    ]);
    expect(fields.find((f) => f.name === 'priority')!.options).toEqual([
      'low',
      'medium',
      'high',
      'urgent',
    ]);
    expect(fields.find((f) => f.name === 'assigneeMembershipIds')!.format).toBe('uuid');
    expect(fields.find((f) => f.name === 'dueDate')!.format).toBe('date');
  });

  it('has no fields for a missing or non-object schema', () => {
    expect(fieldsOf(undefined)).toEqual([]);
    expect(fieldsOf({ type: 'string' })).toEqual([]);
  });
});

describe('field text <-> stored value', () => {
  const f = (name: string) => fieldsOf(taskCreate).find((x) => x.name === name)!;

  it('parses each kind and accepts placeholders anywhere', () => {
    expect(fromFieldText(f('title'), '  Follow up ')).toEqual({ value: 'Follow up' });
    expect(fromFieldText(f('resourceRevision'), '3')).toEqual({ value: 3 });
    expect(fromFieldText(f('resourceRevision'), '{{trigger.payload.revision}}')).toEqual({
      value: '{{trigger.payload.revision}}',
    });
    expect(fromFieldText(f('resourceRevision'), 'three')).toEqual({ error: 'number' });
    expect(fromFieldText(f('assigneeMembershipIds'), 'a, b\nc,,')).toEqual({
      value: ['a', 'b', 'c'],
    });
    expect(fromFieldText(f('data'), '{"a":1}')).toEqual({ value: { a: 1 } });
    expect(fromFieldText(f('data'), '[1]')).toEqual({ error: 'json' });
    expect(fromFieldText(f('data'), '{nope')).toEqual({ error: 'json' });
    expect(fromFieldText(f('flag'), 'true')).toEqual({ value: true });
    expect(fromFieldText(f('description'), ' keeps spaces ')).toEqual({
      value: ' keeps spaces ',
    });
  });

  it('empty optional fields are left out; empty required fields are an error', () => {
    expect(fromFieldText(f('priority'), '')).toEqual({});
    expect(fromFieldText(f('title'), '   ')).toEqual({ error: 'required' });
    expect(fromFieldText(f('assigneeMembershipIds'), ' , ')).toEqual({});
  });

  it('shows stored values as text', () => {
    expect(toFieldText(f('assigneeMembershipIds'), ['a', 'b'])).toBe('a, b');
    expect(toFieldText(f('data'), { a: 1 })).toBe('{\n  "a": 1\n}');
    expect(toFieldText(f('resourceRevision'), 2)).toBe('2');
    expect(toFieldText(f('title'), undefined)).toBe('');
  });

  it('sets and clears keys and reports missing required fields', () => {
    let input = setInput({}, 'title', 'x');
    expect(missingRequired(taskCreate, input)).toEqual(['projectId']);
    input = setInput(input, 'projectId', '{{trigger.payload.projectId}}');
    expect(missingRequired(taskCreate, input)).toEqual([]);
    expect(setInput(input, 'title', undefined)).not.toHaveProperty('title');
  });
});
