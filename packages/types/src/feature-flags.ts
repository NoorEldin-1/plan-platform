/**
 * Tenant feature flags (task 4.6a). The key union is append-only: other tasks gate their routes on these keys.
 * Platform defaults come from the environment; a per-organization row overrides the default.
 */
export const FEATURE_FLAG_KEYS = [
  'automation',
  'ai',
  'ai.external_providers',
  'search.meilisearch',
  'studio.inbox',
  'procedures',
  'mcp.server',
  'ai.agent',
  'chat',
] as const;

export type FeatureFlagKey = (typeof FEATURE_FLAG_KEYS)[number];

export type FeatureFlagMap = Record<FeatureFlagKey, boolean>;

/** Built-in platform defaults (used when the environment says nothing). */
export const BUILTIN_FEATURE_FLAG_DEFAULTS: Readonly<FeatureFlagMap> = Object.freeze({
  automation: true,
  ai: true,
  'ai.external_providers': false,
  'search.meilisearch': false,
  'studio.inbox': false,
  procedures: true,
  'mcp.server': false,
  'ai.agent': false,
  chat: false,
});

export function isFeatureFlagKey(value: unknown): value is FeatureFlagKey {
  return typeof value === 'string' && (FEATURE_FLAG_KEYS as readonly string[]).includes(value);
}

/**
 * Parses `FEATURE_FLAG_DEFAULTS`: comma separated `key=true|false` pairs overriding the built-in defaults
 * (for example `ai.external_providers=true,studio.inbox=true`). Unknown keys or values throw, so a typo fails at
 * startup instead of silently leaving a feature off.
 */
export function parseFeatureFlagDefaults(raw: string | undefined): FeatureFlagMap {
  const out: FeatureFlagMap = { ...BUILTIN_FEATURE_FLAG_DEFAULTS };
  if (raw === undefined || raw.trim() === '') return out;
  for (const part of raw.split(',')) {
    const item = part.trim();
    if (item === '') continue;
    const [key, value, ...extra] = item.split('=').map((s) => s.trim());
    if (extra.length > 0 || !isFeatureFlagKey(key)) {
      throw new Error(`FEATURE_FLAG_DEFAULTS: unknown feature flag in "${item}"`);
    }
    if (value !== 'true' && value !== 'false') {
      throw new Error(`FEATURE_FLAG_DEFAULTS: "${key}" must be true or false`);
    }
    out[key] = value === 'true';
  }
  return out;
}

/** Defaults merged with the organization's override rows (unknown stored keys are ignored). */
export function mergeFeatureFlags(
  defaults: Readonly<FeatureFlagMap>,
  overrides: readonly { key: string; enabled: boolean }[],
): FeatureFlagMap {
  const out: FeatureFlagMap = { ...defaults };
  for (const o of overrides) if (isFeatureFlagKey(o.key)) out[o.key] = o.enabled;
  return out;
}

export function enabledFeatureFlags(flags: Readonly<FeatureFlagMap>): FeatureFlagKey[] {
  return FEATURE_FLAG_KEYS.filter((k) => flags[k]);
}

/** Error code of a route whose feature is switched off for the tenant (HTTP 404). */
export const FEATURE_DISABLED_CODE = 'FEATURE_DISABLED';
