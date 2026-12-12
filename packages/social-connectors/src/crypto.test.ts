import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { blobKeyId, openToken, parseKeyring, redactSecrets, sealToken } from './crypto.js';

const key = (): string => randomBytes(32).toString('base64');

describe('token crypto', () => {
  const ring = parseKeyring(`k1:${key()}`);

  it('round-trips and never stores plaintext', () => {
    const blob = sealToken(ring, 'secret-access-token', 'org:acct:access');
    expect(blob).not.toContain('secret-access-token');
    expect(openToken(ring, blob, 'org:acct:access')).toBe('secret-access-token');
  });

  it('uses a fresh IV per seal', () => {
    expect(sealToken(ring, 'x', 'a')).not.toBe(sealToken(ring, 'x', 'a'));
  });

  it('refuses a blob moved to another owner (AAD) and tampered blobs', () => {
    const blob = sealToken(ring, 'tok', 'org1:acct1:access');
    expect(() => openToken(ring, blob, 'org2:acct1:access')).toThrow(/could not be decrypted/);
    const parts = blob.split('.');
    parts[4] = Buffer.from('tampered').toString('base64url');
    expect(() => openToken(ring, parts.join('.'), 'org1:acct1:access')).toThrow();
    expect(() => openToken(ring, 'garbage', 'a')).toThrow(/Malformed/);
  });

  it('rotates: old blobs open while their key is listed; new writes use the first key', () => {
    const k1 = key();
    const k2 = key();
    const old = sealToken(parseKeyring(`k1:${k1}`), 'tok', 'a');
    const rotated = parseKeyring(`k2:${k2},k1:${k1}`);
    expect(openToken(rotated, old, 'a')).toBe('tok');
    expect(blobKeyId(sealToken(rotated, 'tok', 'a'))).toBe('k2');
    expect(() => openToken(parseKeyring(`k2:${k2}`), old, 'a')).toThrow(/not configured/);
  });

  it('validates the key spec', () => {
    expect(() => parseKeyring('')).toThrow();
    expect(() => parseKeyring('k1:AAAA')).toThrow(/32 bytes/);
    expect(() => parseKeyring(`bad id:${key()}`)).toThrow(/malformed/);
    expect(() => parseKeyring(`k1:${key()},k1:${key()}`)).toThrow(/twice/);
  });

  it('redacts secrets', () => {
    expect(redactSecrets('token abc123456 failed', ['abc123456'])).toBe('token [redacted] failed');
  });
});
