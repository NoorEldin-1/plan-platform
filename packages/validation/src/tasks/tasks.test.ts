import { describe, expect, it } from 'vitest';
import {
  checkCustomFieldValue,
  createCustomField,
  createTask,
  normalizeTags,
  progressRatio,
  resolveCustomFields,
  taskListQuery,
  updateTask,
  type CustomFieldDef,
} from './index.js';

const sel: CustomFieldDef = {
  key: 'tier',
  type: 'select',
  required: false,
  options: [{ value: 'gold', label: 'Gold' }],
};

describe('normalizeTags', () => {
  it('trims, drops blanks and de-duplicates case-insensitively keeping the first spelling', () => {
    expect(normalizeTags([' Web ', 'web', '', 'API', 'api ', 'Mobile'])).toEqual([
      'Web',
      'API',
      'Mobile',
    ]);
  });
});

describe('createTask', () => {
  it('applies defaults', () => {
    const t = createTask.parse({ title: '  Build  ' });
    expect(t).toMatchObject({ title: 'Build', status: 'backlog', priority: 'normal' });
  });
  it.each(['in_progress', 'completed', 'cancelled', 'blocked'])(
    'refuses %s as an initial status',
    (status) => {
      expect(createTask.safeParse({ title: 'x', status }).success).toBe(false);
    },
  );
  it('accepts the two planning states', () => {
    expect(createTask.safeParse({ title: 'x', status: 'todo' }).success).toBe(true);
  });
  it('rejects a due date before the start date, unknown keys and blank titles', () => {
    expect(
      createTask.safeParse({ title: 'x', startDate: '2026-12-10', dueDate: '2026-12-09' }).success,
    ).toBe(false);
    expect(createTask.safeParse({ title: 'x', extra: 1 }).success).toBe(false);
    expect(createTask.safeParse({ title: '   ' }).success).toBe(false);
    expect(createTask.safeParse({ title: 'x'.repeat(301) }).success).toBe(false);
  });
  it('limits tags, criteria and assignees', () => {
    expect(
      createTask.safeParse({ title: 'x', tags: Array.from({ length: 21 }, (_, i) => `t${i}`) })
        .success,
    ).toBe(false);
    expect(createTask.safeParse({ title: 'x', tags: ['a'.repeat(41)] }).success).toBe(false);
    expect(
      createTask.safeParse({
        title: 'x',
        acceptanceCriteria: Array.from({ length: 31 }, () => ({ text: 'c' })),
      }).success,
    ).toBe(false);
  });
  it('normalizes tags', () => {
    expect(createTask.parse({ title: 'x', tags: ['A', 'a', 'b'] }).tags).toEqual(['A', 'b']);
  });
});

describe('updateTask', () => {
  it('needs expectedVersion and at least one change; status is not editable', () => {
    expect(updateTask.safeParse({ title: 'x' }).success).toBe(false);
    expect(updateTask.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(updateTask.safeParse({ expectedVersion: 1, status: 'completed' }).success).toBe(false);
    expect(updateTask.safeParse({ expectedVersion: 0, title: 'x' }).success).toBe(false);
    expect(updateTask.safeParse({ expectedVersion: 1, title: 'x' }).success).toBe(true);
  });
  it('allows clearing nullable fields', () => {
    expect(
      updateTask.safeParse({ expectedVersion: 2, parentId: null, dueDate: null, description: null })
        .success,
    ).toBe(true);
  });
});

describe('taskListQuery', () => {
  it('allows a page of up to 500 tasks for whole-project views, and no more', () => {
    expect(taskListQuery.parse({ limit: '500' }).limit).toBe(500);
    expect(taskListQuery.safeParse({ limit: '501' }).success).toBe(false);
    expect(taskListQuery.safeParse({ limit: '0' }).success).toBe(false);
    expect(taskListQuery.parse({}).limit).toBe(25);
  });

  it('accepts the word none for parentId and coerces limit', () => {
    expect(taskListQuery.parse({ parentId: 'none', limit: '5' })).toMatchObject({
      parentId: 'none',
      limit: 5,
    });
    expect(taskListQuery.safeParse({ parentId: 'nope' }).success).toBe(false);
  });
});

describe('custom field values', () => {
  const t = (type: CustomFieldDef['type']): CustomFieldDef => ({
    key: 'f',
    type,
    required: false,
    options: [],
  });
  it('text', () => {
    expect(checkCustomFieldValue(t('text'), ' hi ')).toEqual({ ok: true, value: 'hi' });
    expect(checkCustomFieldValue(t('text'), '  ').ok).toBe(false);
    expect(checkCustomFieldValue(t('text'), 5).ok).toBe(false);
    expect(checkCustomFieldValue(t('text'), 'x'.repeat(2001)).ok).toBe(false);
  });
  it('number', () => {
    expect(checkCustomFieldValue(t('number'), 12.5)).toEqual({ ok: true, value: 12.5 });
    expect(checkCustomFieldValue(t('number'), '12').ok).toBe(false);
    expect(checkCustomFieldValue(t('number'), Number.NaN).ok).toBe(false);
    expect(checkCustomFieldValue(t('number'), Infinity).ok).toBe(false);
  });
  it('boolean', () => {
    expect(checkCustomFieldValue(t('boolean'), false)).toEqual({ ok: true, value: false });
    expect(checkCustomFieldValue(t('boolean'), 'true').ok).toBe(false);
  });
  it('date', () => {
    expect(checkCustomFieldValue(t('date'), '2026-12-12').ok).toBe(true);
    expect(checkCustomFieldValue(t('date'), '2026-13-12').ok).toBe(false);
    expect(checkCustomFieldValue(t('date'), '12/12/2026').ok).toBe(false);
  });
  it('select', () => {
    expect(checkCustomFieldValue(sel, 'gold').ok).toBe(true);
    expect(checkCustomFieldValue(sel, 'silver').ok).toBe(false);
  });
});

describe('resolveCustomFields', () => {
  const defs: CustomFieldDef[] = [
    { key: 'budget', type: 'number', required: true, options: [] },
    sel,
  ];
  it('merges, removes on null and keeps unrelated stored values', () => {
    const r = resolveCustomFields(defs, { budget: 1, legacy: 'old' }, { tier: 'gold', budget: 2 });
    expect(r.errors).toEqual({});
    expect(r.values).toEqual({ budget: 2, legacy: 'old', tier: 'gold' });
    expect(resolveCustomFields([defs[1]!], { tier: 'gold' }, { tier: null }).values).toEqual({});
  });
  it('reports unknown keys, wrong types and missing required fields per key', () => {
    const r = resolveCustomFields(defs, {}, { nope: 1, tier: 'bronze' });
    expect(r.errors).toEqual({
      nope: ['unknown custom field'],
      tier: ['is not one of the options'],
      budget: ['required'],
    });
  });
  it('a required field cannot be cleared', () => {
    expect(resolveCustomFields(defs, { budget: 1 }, { budget: null }).errors).toEqual({
      budget: ['required'],
    });
  });
});

describe('createCustomField', () => {
  it('requires options for select only and unique values', () => {
    expect(createCustomField.safeParse({ key: 'a', label: 'A', type: 'select' }).success).toBe(
      false,
    );
    expect(
      createCustomField.safeParse({
        key: 'a',
        label: 'A',
        type: 'text',
        options: [{ value: 'x', label: 'X' }],
      }).success,
    ).toBe(false);
    expect(
      createCustomField.safeParse({
        key: 'a',
        label: 'A',
        type: 'select',
        options: [
          { value: 'x', label: 'X' },
          { value: 'x', label: 'Y' },
        ],
      }).success,
    ).toBe(false);
    expect(createCustomField.safeParse({ key: 'A-1', label: 'A', type: 'text' }).success).toBe(
      false,
    );
    expect(createCustomField.safeParse({ key: 'a_1', label: 'A', type: 'text' }).success).toBe(
      true,
    );
  });
});

describe('progressRatio', () => {
  it('is null without eligible tasks and clamped otherwise', () => {
    expect(progressRatio(0, 0)).toBeNull();
    expect(progressRatio(1, 4)).toBe(0.25);
    expect(progressRatio(5, 4)).toBe(1);
  });
});
