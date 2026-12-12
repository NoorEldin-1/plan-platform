import type { Condition, ConditionLeaf, ConditionTrace } from './types.js';

// ---------------------------------------------------------------------------
// Exact decimal comparison (money is never compared as a float)
// ---------------------------------------------------------------------------

interface Decimal {
  int: bigint;
  scale: number;
}

const DECIMAL_RE = /^([+-]?)(\d*)\.?(\d*)(?:[eE]([+-]?\d+))?$/;
const MAX_EXPONENT = 400;

/** Parses a finite number or a decimal string exactly. Anything else is not a decimal. */
export function parseDecimal(value: unknown): Decimal | null {
  let text: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    text = value.toString();
  } else if (typeof value === 'string') {
    text = value.trim();
  } else {
    return null;
  }
  const m = DECIMAL_RE.exec(text);
  if (!m) return null;
  const [, sign = '', intPart = '', fracPart = '', exp = '0'] = m;
  if (intPart === '' && fracPart === '') return null;
  const exponent = Number(exp);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > MAX_EXPONENT) return null;
  let digits = `${intPart}${fracPart}`;
  let scale = fracPart.length - exponent;
  if (scale < 0) {
    digits += '0'.repeat(-scale);
    scale = 0;
  }
  const int = BigInt(digits === '' ? '0' : digits);
  return { int: sign === '-' ? -int : int, scale };
}

/** -1 | 0 | 1, or null when either side is not a decimal. */
export function compareDecimals(a: unknown, b: unknown): -1 | 0 | 1 | null {
  const x = parseDecimal(a);
  const y = parseDecimal(b);
  if (!x || !y) return null;
  const scale = Math.max(x.scale, y.scale);
  const xi = x.int * 10n ** BigInt(scale - x.scale);
  const yi = y.int * 10n ** BigInt(scale - y.scale);
  return xi < yi ? -1 : xi > yi ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Three-valued condition evaluation
// ---------------------------------------------------------------------------

type Tri = boolean | 'unknown';

/** Reads `a.b.c` from recorded request data, own properties only. */
export function readPath(data: unknown, path: string): unknown {
  let current: unknown = data;
  for (const segment of path.split('.')) {
    if (typeof current !== 'object' || current === null || Array.isArray(current)) return undefined;
    if (!Object.hasOwn(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function looseEquals(actual: unknown, expected: unknown): Tri {
  const cmp = compareDecimals(actual, expected);
  if (cmp !== null) return cmp === 0;
  if (typeof actual === 'object') return 'unknown';
  return actual === expected;
}

function evalLeaf(leaf: ConditionLeaf, data: unknown): { result: Tri; actual: unknown } {
  const actual = readPath(data, leaf.field);
  if (leaf.op === 'exists') {
    return { result: actual !== undefined && actual !== null, actual };
  }
  if (actual === undefined || actual === null) return { result: 'unknown', actual };

  switch (leaf.op) {
    case 'eq':
      return { result: looseEquals(actual, leaf.value), actual };
    case 'neq': {
      const eq = looseEquals(actual, leaf.value);
      return { result: eq === 'unknown' ? 'unknown' : !eq, actual };
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const cmp = compareDecimals(actual, leaf.value);
      if (cmp === null) return { result: 'unknown', actual };
      const result =
        leaf.op === 'gt'
          ? cmp > 0
          : leaf.op === 'gte'
            ? cmp >= 0
            : leaf.op === 'lt'
              ? cmp < 0
              : cmp <= 0;
      return { result, actual };
    }
    case 'in':
    case 'nin': {
      if (!Array.isArray(leaf.value)) return { result: 'unknown', actual };
      let unknown = false;
      let found = false;
      for (const candidate of leaf.value) {
        const eq = looseEquals(actual, candidate);
        if (eq === 'unknown') unknown = true;
        else if (eq) found = true;
      }
      if (found) return { result: leaf.op === 'in', actual };
      if (unknown) return { result: 'unknown', actual };
      return { result: leaf.op === 'nin', actual };
    }
  }
}

function evalNode(node: Condition, data: unknown): ConditionTrace {
  if ('field' in node) {
    const { result, actual } = evalLeaf(node, data);
    return {
      result,
      detail: { field: node.field, op: node.op, value: node.value ?? null, actual: actual ?? null },
    };
  }
  if ('all' in node) {
    const children = node.all.map((c) => evalNode(c, data));
    const result: Tri = children.some((c) => c.result === false)
      ? false
      : children.some((c) => c.result === 'unknown')
        ? 'unknown'
        : true;
    return { result, detail: { all: children } };
  }
  if ('any' in node) {
    const children = node.any.map((c) => evalNode(c, data));
    const result: Tri = children.some((c) => c.result === true)
      ? true
      : children.some((c) => c.result === 'unknown')
        ? 'unknown'
        : false;
    return { result, detail: { any: children } };
  }
  const child = evalNode(node.not, data);
  return {
    result: child.result === 'unknown' ? 'unknown' : !child.result,
    detail: { not: child },
  };
}

/** Evaluates a condition against recorded request data (Kleene logic; missing data is 'unknown'). */
export function evaluateCondition(condition: Condition, data: unknown): ConditionTrace {
  return evalNode(condition, data);
}

/**
 * Is a conditional step required? Fail safe: only a DEFINITELY false condition skips the
 * step, so missing or malformed data can never silently drop an approval.
 */
export function isStepRequired(trace: ConditionTrace): boolean {
  return trace.result !== false;
}
