import { describe, expect, it } from 'vitest';
import {
  codeChallengeS256,
  createCodeVerifier,
  createState,
  hashState,
  safeEqual,
} from './pkce.js';

describe('pkce and state', () => {
  it('matches the RFC 7636 S256 example', () => {
    expect(codeChallengeS256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });
  it('verifiers are 43+ url-safe chars and unique', () => {
    const a = createCodeVerifier();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(createCodeVerifier()).not.toBe(a);
  });
  it('state is unguessable, hashed deterministically, compared in constant time', () => {
    const s = createState();
    expect(s.length).toBeGreaterThanOrEqual(43);
    expect(hashState(s)).toBe(hashState(s));
    expect(hashState(s)).not.toContain(s);
    expect(safeEqual('a', 'a')).toBe(true);
    expect(safeEqual('a', 'ab')).toBe(false);
  });
});
