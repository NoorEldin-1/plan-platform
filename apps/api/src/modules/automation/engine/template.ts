import { PLACEHOLDER, type AutomationCondition } from '@plan/validation';

/** What a run knows about its trigger. Everything under `payload` is untrusted input. */
export interface TriggerSnapshot {
  eventId?: string | null;
  eventType?: string | null;
  resourceId?: string | null;
  occurredAt?: string | null;
  payload?: unknown;
}

/** Reads a dotted path with OWN-property lookups only (no prototype walking: `__proto__` is just a missing key). */
export function readPath(root: unknown, path: string): unknown {
  let cur: unknown = root;
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    if (!Object.hasOwn(cur, part)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export function conditionsHold(
  conditions: readonly AutomationCondition[],
  snapshot: TriggerSnapshot,
): boolean {
  return conditions.every((c) => {
    const v = readPath(snapshot, c.path);
    switch (c.op) {
      case 'exists':
        return v !== undefined && v !== null;
      case 'eq':
        return v === c.value;
      case 'neq':
        return v !== c.value;
      case 'in':
        return Array.isArray(c.value) && c.value.some((x) => x === v);
    }
    return false;
  });
}

export interface TemplateScope {
  trigger: TriggerSnapshot;
  run: { id: string };
}

const WHOLE = /^\{\{\s*([A-Za-z0-9_.]+)\s*\}\}$/;

function lookup(scope: TemplateScope, path: string): unknown {
  return readPath(scope, path);
}

/**
 * Resolves `{{...}}` references in an action input. A string that is exactly one reference takes the referenced
 * value as is (so a number stays a number); references inside a longer string are interpolated (scalars only).
 * The result is then validated by the action's own schema, so a hostile payload cannot smuggle a wrong type through.
 */
export function resolveTemplate(value: unknown, scope: TemplateScope): unknown {
  if (typeof value === 'string') {
    const whole = WHOLE.exec(value);
    if (whole) return lookup(scope, whole[1]!);
    return value.replace(PLACEHOLDER, (_m, path: string) => {
      const v = lookup(scope, path);
      return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
        ? String(v)
        : '';
    });
  }
  if (Array.isArray(value)) return value.map((v) => resolveTemplate(v, scope));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const r = resolveTemplate(v, scope);
      if (r !== undefined) out[k] = r;
    }
    return out;
  }
  return value;
}
