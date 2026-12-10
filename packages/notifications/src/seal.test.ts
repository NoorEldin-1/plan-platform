import { describe, expect, it } from 'vitest';
import { deriveSealKey, open, seal, SealError } from './seal.js';

const key = deriveSealKey('a-test-secret-with-enough-length', 'test');

describe('seal / open', () => {
  it('round-trips a value', () => {
    const sealed = seal(key, 'tok_123', 'inv-1');
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(sealed).not.toContain('tok_123');
    expect(open(key, sealed, 'inv-1')).toBe('tok_123');
  });

  it('uses a fresh IV every time', () => {
    expect(seal(key, 'x', 'a')).not.toBe(seal(key, 'x', 'a'));
  });

  it('refuses a different owner (aad), key or tampered ciphertext', () => {
    const sealed = seal(key, 'secret', 'inv-1');
    expect(() => open(key, sealed, 'inv-2')).toThrow(SealError);
    expect(() =>
      open(deriveSealKey('another-secret-with-enough-length', 'test'), sealed, 'inv-1'),
    ).toThrow(SealError);
    const parts = sealed.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => open(key, parts.join('.'), 'inv-1')).toThrow(SealError);
  });

  it('rejects malformed input without leaking the reason', () => {
    for (const bad of ['', 'v1', 'v2.a.b.c', 'v1.a.b', 'v1.AAAA.AAAA.AAAA']) {
      expect(() => open(key, bad, 'x')).toThrow(SealError);
    }
  });

  it('derives different keys per purpose and rejects weak secrets', () => {
    expect(
      deriveSealKey('a-test-secret-with-enough-length', 'p1').equals(
        deriveSealKey('a-test-secret-with-enough-length', 'p2'),
      ),
    ).toBe(false);
    expect(() => deriveSealKey('short', 'p')).toThrow(SealError);
  });
});
