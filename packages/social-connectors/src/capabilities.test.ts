import { describe, expect, it } from 'vitest';
import { CAPABILITY_MATRIX, capabilitiesFor, isCapabilityAvailable } from './capabilities.js';
import { PROVIDER_IDS } from './types.js';

describe('capability matrix', () => {
  it('covers every provider', () => {
    expect(CAPABILITY_MATRIX.map((p) => p.provider).sort()).toEqual([...PROVIDER_IDS].sort());
  });
  it('no real provider capability is ever verified (readiness: live check required)', () => {
    for (const p of CAPABILITY_MATRIX.filter((x) => x.provider !== 'mock')) {
      expect(p.testMode).toBe(false);
      for (const a of p.accountTypes) {
        for (const v of Object.values(a.capabilities)) expect(v).not.toBe('verified');
      }
    }
  });
  it('the mock provider is verified and clearly test mode', () => {
    expect(CAPABILITY_MATRIX.find((p) => p.provider === 'mock')?.testMode).toBe(true);
    expect(isCapabilityAvailable('mock', 'test', 'publish')).toBe(true);
    expect(isCapabilityAvailable('mock', 'other', 'publish')).toBe(false);
    expect(isCapabilityAvailable('facebook', 'page', 'publish')).toBe(false);
  });
  it('is per account type', () => {
    expect(capabilitiesFor('facebook', 'profile')?.capabilities.publish).toBe('unsupported');
    expect(capabilitiesFor('facebook', 'page')?.capabilities.publish).toBe('not_verified');
    expect(capabilitiesFor('facebook', 'nope')).toBeUndefined();
  });
  it('every account type documents its limits; only the test double has verified ones', () => {
    for (const p of CAPABILITY_MATRIX) {
      for (const a of p.accountTypes) {
        expect(a.limits.maxMedia, `${p.provider}/${a.accountType}`).toBeGreaterThanOrEqual(1);
        expect(a.limits.verified).toBe(p.testMode);
      }
    }
    expect(capabilitiesFor('x', 'profile')?.limits.maxTextLength).toBe(280);
    expect(capabilitiesFor('mock', 'test')?.limits.maxTextLength).toBe(5000);
  });
});
