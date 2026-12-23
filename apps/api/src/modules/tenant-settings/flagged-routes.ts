import type { FeatureFlagKey } from '@plan/types';

/**
 * Route prefixes (after the global `/api/v1`, no leading slash) that belong to a feature flag. The coverage test
 * (`feature-coverage.unit.test.ts`) fails when a controller route under one of these prefixes lacks
 * `@RequireFeature(feature)`. Tasks that add a flagged module append here; `allow` lists prefixes that stay reachable
 * on purpose (for example an admin must still read the AI policy and usage while AI is off).
 */
export interface FlaggedPrefix {
  prefix: string;
  feature: FeatureFlagKey;
  allow?: readonly string[];
}

/**
 * IMPORTANT for later tasks (4.1, 4.3, 4.4, 4.5, ...): REGISTER your route prefixes here. The coverage test only checks
 * prefixes listed below (first element of array paths); a flagged route mounted elsewhere is not detected.
 */
export const FLAGGED_ROUTE_PREFIXES: readonly FlaggedPrefix[] = [
  { prefix: 'automation', feature: 'automation' },
  { prefix: 'webhooks/automation', feature: 'automation' },
  { prefix: 'ai/agent', feature: 'ai.agent' },
  { prefix: 'ai', feature: 'ai', allow: ['ai/policy', 'ai/usage'] },
  { prefix: 'studio/inbox', feature: 'studio.inbox' },
  { prefix: 'procedure-templates', feature: 'procedures' },
  { prefix: 'organization/procedure-roles', feature: 'procedures' },
  { prefix: 'projects/:id/procedure', feature: 'procedures' },
  { prefix: 'projects/:id/profile', feature: 'procedures' },
  { prefix: 'projects/:id/environments', feature: 'procedures' },
  { prefix: 'chat', feature: 'chat' },
  { prefix: 'mcp', feature: 'mcp.server' },
  { prefix: 'mcp-tokens', feature: 'mcp.server' },
];

const segs = (p: string): string[] => p.split('/').filter(Boolean);
const startsWith = (path: string, prefix: string): boolean => {
  const a = segs(path);
  const b = segs(prefix);
  return b.every((s, i) => a[i] === s);
};

/** The flagged rule a route path falls under, unless it is on the rule's allowlist. */
export function flaggedRuleFor(
  path: string,
  rules: readonly FlaggedPrefix[] = FLAGGED_ROUTE_PREFIXES,
): FlaggedPrefix | undefined {
  return rules.find(
    (r) => startsWith(path, r.prefix) && !(r.allow ?? []).some((a) => startsWith(path, a)),
  );
}
