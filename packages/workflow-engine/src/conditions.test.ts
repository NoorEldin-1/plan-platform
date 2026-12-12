import { describe, expect, it } from 'vitest';
import {
  compareDecimals,
  evaluateCondition,
  isStepRequired,
  parseDecimal,
  readPath,
} from './conditions.js';
import type { Condition } from './types.js';

describe('parseDecimal / compareDecimals', () => {
  it.each([
    ['1', '1', 0],
    ['1.0', '1', 0],
    ['0.1', '0.10', 0],
    ['10000.01', '10000', 1],
    ['9999.99', '10000', -1],
    [-5, '-5.0', 0],
    ['-0.5', '0.5', -1],
    ['1e3', '1000', 0],
    ['2.5E-1', '0.25', 0],
    [0.1, '0.1', 0],
    ['.5', '0.5', 0],
    ['5.', '5', 0],
    [' 7 ', 7, 0],
  ] as const)('compares %s with %s exactly', (a, b, expected) => {
    expect(compareDecimals(a, b)).toBe(expected);
  });

  it('does not suffer binary floating point drift', () => {
    expect(0.1 + 0.2 === 0.3).toBe(false);
    expect(compareDecimals('0.30000000000000004', '0.3')).toBe(1);
    expect(compareDecimals('123456789012345678.99', '123456789012345678.98')).toBe(1);
  });

  it.each([
    '',
    '.',
    'abc',
    '1,000',
    '1 000',
    '--1',
    '1e',
    Infinity,
    NaN,
    null,
    undefined,
    {},
    true,
  ])('rejects %s', (v) => {
    expect(parseDecimal(v)).toBeNull();
    expect(compareDecimals(v, 1)).toBeNull();
  });

  it('rejects absurd exponents instead of allocating gigabytes', () => {
    expect(parseDecimal('1e999999999')).toBeNull();
    expect(parseDecimal('1e-999999999')).toBeNull();
  });
});

describe('readPath', () => {
  const data = { budget: { amount: '100' }, list: [1], n: 0 };
  it('reads nested own properties', () => {
    expect(readPath(data, 'budget.amount')).toBe('100');
    expect(readPath(data, 'n')).toBe(0);
  });
  it('returns undefined for missing, arrays and non-objects', () => {
    expect(readPath(data, 'x.y')).toBeUndefined();
    expect(readPath(data, 'list.0')).toBeUndefined();
    expect(readPath(data, 'n.x')).toBeUndefined();
    expect(readPath(null, 'a')).toBeUndefined();
  });
  it('never walks the prototype chain', () => {
    expect(readPath({}, '__proto__')).toBeUndefined();
    expect(readPath({}, 'constructor')).toBeUndefined();
    expect(readPath({}, 'toString')).toBeUndefined();
    expect(readPath({ a: {} }, 'a.__proto__.polluted')).toBeUndefined();
  });
});

const ev = (c: Condition, data: unknown) => evaluateCondition(c, data).result;

describe('leaf operators', () => {
  const data = { amount: '12000.50', dept: 'ops', urgent: true, tags: 'x' };
  it.each([
    [{ field: 'amount', op: 'gt', value: 10000 }, true],
    [{ field: 'amount', op: 'gt', value: '12000.50' }, false],
    [{ field: 'amount', op: 'gte', value: '12000.50' }, true],
    [{ field: 'amount', op: 'lt', value: 12000.51 }, true],
    [{ field: 'amount', op: 'lte', value: 12000.5 }, true],
    [{ field: 'amount', op: 'eq', value: 12000.5 }, true],
    [{ field: 'amount', op: 'neq', value: 12000.5 }, false],
    [{ field: 'dept', op: 'eq', value: 'ops' }, true],
    [{ field: 'dept', op: 'neq', value: 'ops' }, false],
    [{ field: 'urgent', op: 'eq', value: true }, true],
    [{ field: 'dept', op: 'in', value: ['ops', 'fin'] }, true],
    [{ field: 'dept', op: 'in', value: ['hr'] }, false],
    [{ field: 'dept', op: 'nin', value: ['hr'] }, true],
    [{ field: 'dept', op: 'nin', value: ['ops'] }, false],
    [{ field: 'amount', op: 'in', value: [12000.5] }, true],
    [{ field: 'dept', op: 'exists' }, true],
    [{ field: 'nope', op: 'exists' }, false],
  ] as const)('%j -> %s', (leaf, expected) => {
    expect(ev(leaf as Condition, data)).toBe(expected);
  });

  it('is unknown (never false) when data is missing or not comparable', () => {
    expect(ev({ field: 'missing', op: 'gt', value: 1 }, {})).toBe('unknown');
    expect(ev({ field: 'a', op: 'gt', value: 1 }, { a: null })).toBe('unknown');
    expect(ev({ field: 'a', op: 'gt', value: 1 }, { a: 'abc' })).toBe('unknown');
    expect(ev({ field: 'a', op: 'eq', value: 1 }, { a: {} })).toBe('unknown');
    expect(ev({ field: 'a', op: 'neq', value: 1 }, { a: {} })).toBe('unknown');
    expect(ev({ field: 'a', op: 'in', value: 'notalist' }, { a: 1 })).toBe('unknown');
    expect(ev({ field: 'a', op: 'in', value: [1] }, { a: {} })).toBe('unknown');
    expect(ev({ field: 'a', op: 'eq', value: 1 }, {})).toBe('unknown');
  });

  it('exists treats null as absent', () => {
    expect(ev({ field: 'a', op: 'exists' }, { a: null })).toBe(false);
  });
});

describe('combinators (Kleene logic)', () => {
  const t: Condition = { field: 'x', op: 'eq', value: 1 };
  const f: Condition = { field: 'x', op: 'eq', value: 2 };
  const u: Condition = { field: 'missing', op: 'eq', value: 1 };
  const d = { x: 1 };
  it('all', () => {
    expect(ev({ all: [t, t] }, d)).toBe(true);
    expect(ev({ all: [t, f] }, d)).toBe(false);
    expect(ev({ all: [t, u] }, d)).toBe('unknown');
    expect(ev({ all: [f, u] }, d)).toBe(false);
  });
  it('any', () => {
    expect(ev({ any: [f, f] }, d)).toBe(false);
    expect(ev({ any: [f, t] }, d)).toBe(true);
    expect(ev({ any: [f, u] }, d)).toBe('unknown');
    expect(ev({ any: [t, u] }, d)).toBe(true);
  });
  it('not', () => {
    expect(ev({ not: t }, d)).toBe(false);
    expect(ev({ not: f }, d)).toBe(true);
    expect(ev({ not: u }, d)).toBe('unknown');
  });
  it('returns a trace that records the actual value', () => {
    const trace = evaluateCondition({ field: 'x', op: 'gt', value: 0 }, d);
    expect(trace.detail).toMatchObject({ field: 'x', op: 'gt', value: 0, actual: 1 });
  });
});

describe('isStepRequired fails safe', () => {
  it('only a definitely false condition skips the step', () => {
    expect(isStepRequired({ result: true, detail: null })).toBe(true);
    expect(isStepRequired({ result: 'unknown', detail: null })).toBe(true);
    expect(isStepRequired({ result: false, detail: null })).toBe(false);
  });
});
