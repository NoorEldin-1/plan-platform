import { describe, expect, it } from 'vitest';
import {
  BUILTIN_FEATURE_FLAG_DEFAULTS,
  FEATURE_FLAG_KEYS,
  enabledFeatureFlags,
  isFeatureFlagKey,
  mergeFeatureFlags,
  parseFeatureFlagDefaults,
} from './feature-flags.js';

describe('feature flags', () => {
  it('keeps the contract keys and defaults', () => {
    expect([...FEATURE_FLAG_KEYS]).toEqual([
      'automation',
      'ai',
      'ai.external_providers',
      'search.meilisearch',
      'studio.inbox',
      'procedures',
      'mcp.server',
      'ai.agent',
      'chat',
    ]);
    expect(BUILTIN_FEATURE_FLAG_DEFAULTS).toMatchObject({
      automation: true,
      ai: true,
      'ai.external_providers': false,
      'search.meilisearch': false,
      procedures: true,
      'mcp.server': false,
      'ai.agent': false,
      chat: false,
    });
  });

  it('parses env defaults over the built-ins', () => {
    expect(parseFeatureFlagDefaults(undefined)).toEqual(BUILTIN_FEATURE_FLAG_DEFAULTS);
    expect(parseFeatureFlagDefaults(' ')).toEqual(BUILTIN_FEATURE_FLAG_DEFAULTS);
    const m = parseFeatureFlagDefaults('ai.external_providers=true, automation=false,');
    expect(m['ai.external_providers']).toBe(true);
    expect(m.automation).toBe(false);
    expect(m.ai).toBe(true);
  });

  it('rejects unknown keys and bad values', () => {
    expect(() => parseFeatureFlagDefaults('nope=true')).toThrow(/unknown feature flag/);
    expect(() => parseFeatureFlagDefaults('ai=yes')).toThrow(/true or false/);
    expect(() => parseFeatureFlagDefaults('ai')).toThrow();
    expect(() => parseFeatureFlagDefaults('ai=true=true')).toThrow(/unknown feature flag/);
  });

  it('merges overrides over defaults and ignores stale keys', () => {
    const m = mergeFeatureFlags(BUILTIN_FEATURE_FLAG_DEFAULTS, [
      { key: 'ai', enabled: false },
      { key: 'search.meilisearch', enabled: true },
      { key: 'removed.flag', enabled: true },
    ]);
    expect(m.ai).toBe(false);
    expect(m['search.meilisearch']).toBe(true);
    expect(m.automation).toBe(true);
    expect(Object.keys(m)).not.toContain('removed.flag');
    expect(enabledFeatureFlags(m)).toEqual(['automation', 'search.meilisearch', 'procedures']);
  });

  it('guards keys', () => {
    expect(isFeatureFlagKey('ai')).toBe(true);
    expect(isFeatureFlagKey('toString')).toBe(false);
    expect(isFeatureFlagKey(3)).toBe(false);
  });
});
