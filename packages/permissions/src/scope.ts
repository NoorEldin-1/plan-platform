/**
 * Scope model. Broadest to narrowest:
 * org > workspace > department > project > resource.
 */
export const SCOPE_TYPES = ['org', 'workspace', 'department', 'project', 'resource'] as const;

export type ScopeType = (typeof SCOPE_TYPES)[number];

/** A concrete node in the scope hierarchy (for example `{ type: 'project', id: '...' }`). */
export interface ScopeRef {
  readonly type: ScopeType;
  readonly id: string;
}

/** 0 = broadest (org), 4 = narrowest (resource). Returns -1 for unknown values. */
export function scopeRank(type: unknown): number {
  return typeof type === 'string' ? (SCOPE_TYPES as readonly string[]).indexOf(type) : -1;
}

export function isScopeType(value: unknown): value is ScopeType {
  return scopeRank(value) >= 0;
}

/** True when `a` is the same as, or broader than, `b`. */
export function isSameOrBroader(a: ScopeType, b: ScopeType): boolean {
  return scopeRank(a) <= scopeRank(b);
}

/** Scope types at which client / guest grants can ever take effect. */
export const CLIENT_SCOPE_TYPES: readonly ScopeType[] = ['project', 'resource'];

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}
