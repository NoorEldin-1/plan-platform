import { describe, expect, it } from 'vitest';
import {
  computeExpiry,
  DEFAULT_TTL_DAYS,
  generateInviteToken,
  hashInviteToken,
  invitationStatus,
  isExpired,
  isPlausibleToken,
  maskEmail,
  normalizeEmail,
  TOKEN_BYTES,
} from './invitation-token.js';

describe('generateInviteToken', () => {
  it('is 32 random bytes, URL-safe, with a matching sha-256 hash', () => {
    const { token, tokenHash } = generateInviteToken();
    expect(Buffer.from(token, 'base64url')).toHaveLength(TOKEN_BYTES);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).toBe(hashInviteToken(token));
    expect(tokenHash).not.toContain(token);
  });

  it('never repeats', () => {
    const seen = new Set(Array.from({ length: 2000 }, () => generateInviteToken().token));
    expect(seen.size).toBe(2000);
  });

  it('hashes deterministically (known vector)', () => {
    expect(hashInviteToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('isPlausibleToken', () => {
  it('accepts generated tokens and rejects junk without any lookup', () => {
    expect(isPlausibleToken(generateInviteToken().token)).toBe(true);
    for (const bad of [
      '',
      'short',
      'a'.repeat(257),
      'has space ' + 'a'.repeat(20),
      '../'.repeat(10),
      'a'.repeat(20) + '%00',
      123,
      null,
      undefined,
    ]) {
      expect(isPlausibleToken(bad)).toBe(false);
    }
  });
});

describe('expiry', () => {
  const now = new Date('2026-12-10T12:00:00.000Z');

  it('defaults to seven days', () => {
    expect(DEFAULT_TTL_DAYS).toBe(7);
    expect(computeExpiry(now, DEFAULT_TTL_DAYS).toISOString()).toBe('2026-12-17T12:00:00.000Z');
  });

  it('accepts 1 to 30 days and rejects the rest', () => {
    expect(computeExpiry(now, 1).toISOString()).toBe('2026-12-11T12:00:00.000Z');
    expect(computeExpiry(now, 30).toISOString()).toBe('2027-01-09T12:00:00.000Z');
    for (const bad of [0, -1, 31, Number.NaN, Infinity])
      expect(() => computeExpiry(now, bad)).toThrow(RangeError);
  });

  it('is expired from the expiry instant onward', () => {
    const exp = new Date('2026-12-17T12:00:00.000Z');
    expect(isExpired(exp, new Date(exp.getTime() - 1))).toBe(false);
    expect(isExpired(exp, exp)).toBe(true);
    expect(isExpired(exp, new Date(exp.getTime() + 1))).toBe(true);
  });
});

describe('invitationStatus', () => {
  const now = new Date('2026-12-10T00:00:00Z');
  const future = new Date('2026-12-12T00:00:00Z');
  const past = new Date('2026-12-08T00:00:00Z');
  it('derives the status, accepted and revoked winning over expiry', () => {
    expect(invitationStatus({ acceptedAt: null, revokedAt: null, expiresAt: future }, now)).toBe(
      'pending',
    );
    expect(invitationStatus({ acceptedAt: null, revokedAt: null, expiresAt: past }, now)).toBe(
      'expired',
    );
    expect(invitationStatus({ acceptedAt: past, revokedAt: null, expiresAt: past }, now)).toBe(
      'accepted',
    );
    expect(invitationStatus({ acceptedAt: null, revokedAt: past, expiresAt: past }, now)).toBe(
      'revoked',
    );
  });
});

describe('email helpers', () => {
  it('normalizes', () => {
    expect(normalizeEmail('  Jane.Doe@Example.COM ')).toBe('jane.doe@example.com');
  });
  it('masks all but the first character of the local part', () => {
    expect(maskEmail('jane.doe@example.com')).toBe('j•••@example.com');
    expect(maskEmail('نور@example.com')).toBe('ن•••@example.com');
    expect(maskEmail('nonsense')).toBe('•••');
  });
});
