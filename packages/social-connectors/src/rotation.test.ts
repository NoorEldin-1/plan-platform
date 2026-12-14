import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  blobKeyId,
  openToken,
  parseKeyring,
  redactSecrets,
  resealIfStale,
  sealToken,
  TokenCryptoError,
} from './crypto.js';

// Task 4.8a: the token-encryption key rotation procedure, step by step (dual-key decrypt).
const key = (): string => randomBytes(32).toString('base64');

describe('token encryption key rotation', () => {
  it('add the new key first, re-seal old blobs, then retire the old key', () => {
    const oldKey = key();
    const newKey = key();
    const aad = 'org-1:account-1:access';

    // 0. Before: one key.
    const before = parseKeyring(`2026a:${oldKey}`);
    const blob = sealToken(before, 'provider-access-token', aad);
    expect(blobKeyId(blob)).toBe('2026a');

    // 1. Deploy with the NEW key first: new writes use it, old blobs still open (dual-key decrypt).
    const both = parseKeyring(`2027a:${newKey},2026a:${oldKey}`);
    expect(blobKeyId(sealToken(both, 'x', aad))).toBe('2027a');
    expect(openToken(both, blob, aad)).toBe('provider-access-token');

    // 2. Re-seal every stored blob still on the old key (idempotent: current blobs are left alone).
    const resealed = resealIfStale(both, blob, aad);
    expect(resealed).not.toBeNull();
    expect(blobKeyId(resealed as string)).toBe('2027a');
    expect(resealIfStale(both, resealed as string, aad)).toBeNull();
    // The binding to its owner survives: the re-sealed blob does not open under another row's AAD.
    expect(() => openToken(both, resealed as string, 'org-2:account-1:access')).toThrow(
      TokenCryptoError,
    );

    // 3. Retire the old key: re-sealed blobs open, a blob that was missed fails loudly (never silently).
    const after = parseKeyring(`2027a:${newKey}`);
    expect(openToken(after, resealed as string, aad)).toBe('provider-access-token');
    expect(() => openToken(after, blob, aad)).toThrow(/2026a is not configured/);
  });

  it('errors never reveal key material or plaintext', () => {
    const k = key();
    const ring = parseKeyring(`k1:${k}`);
    const blob = sealToken(ring, 'super-secret-token-value', 'a');
    try {
      openToken(ring, blob, 'b');
    } catch (e) {
      expect(String((e as Error).message)).not.toContain(k);
      expect(String((e as Error).message)).not.toContain('super-secret');
    }
    expect(
      redactSecrets(`failed with super-secret-token-value`, ['super-secret-token-value']),
    ).toBe('failed with [redacted]');
  });
});
