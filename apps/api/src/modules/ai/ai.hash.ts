import { createHash } from 'node:crypto';

/** JSON with object keys sorted at every level, so equal values always serialize (and hash) identically. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export interface ResourceVersion {
  type: 'project' | 'task' | 'brand';
  id: string;
  version: number;
}

export interface BoundAction {
  action: string;
  targetType: string;
  targetId: string;
  payload: unknown;
  resourceVersions: readonly ResourceVersion[];
}

/**
 * The hash that binds a human approval to the exact proposed action: the action, its target, the full payload and
 * the versions of the resources it was built from. Any change to any of them gives a different hash.
 */
export function proposalHash(a: BoundAction): string {
  return createHash('sha256')
    .update(
      canonicalJson({
        action: a.action,
        targetType: a.targetType,
        targetId: a.targetId,
        payload: a.payload,
        resourceVersions: a.resourceVersions,
      }),
    )
    .digest('hex');
}
