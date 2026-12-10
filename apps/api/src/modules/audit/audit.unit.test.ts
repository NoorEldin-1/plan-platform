import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from './audit.cursor.js';
import { auditLogQuery, redactSummary, REDACTED } from './audit.schemas.js';

describe('auditLogQuery', () => {
  it('applies defaults', () => {
    expect(auditLogQuery.parse({})).toEqual({ limit: 50 });
  });

  it('coerces and bounds limit to 1..200', () => {
    expect(auditLogQuery.parse({ limit: '200' }).limit).toBe(200);
    expect(auditLogQuery.safeParse({ limit: '201' }).success).toBe(false);
    expect(auditLogQuery.safeParse({ limit: '0' }).success).toBe(false);
    expect(auditLogQuery.safeParse({ limit: 'abc' }).success).toBe(false);
    expect(auditLogQuery.safeParse({ limit: '1.5' }).success).toBe(false);
  });

  it('parses filters and normalizes ids and dates', () => {
    const q = auditLogQuery.parse({
      operation: 'grant.create',
      actorUserId: '3F2504E0-4F89-41D3-9A0C-0305E82C3301',
      resourceType: 'membership',
      resourceId: '3f2504e0-4f89-41d3-9a0c-0305e82c3302',
      from: '2026-01-01T00:00:00Z',
      to: '2026-02-01T00:00:00Z',
    });
    expect(q.actorUserId).toBe('3f2504e0-4f89-41d3-9a0c-0305e82c3301');
    expect(q.from).toBeInstanceOf(Date);
    expect(q.to?.toISOString()).toBe('2026-02-01T00:00:00.000Z');
  });

  it('rejects malformed ids, dates, inverted ranges, unknown and repeated parameters', () => {
    expect(auditLogQuery.safeParse({ actorUserId: 'nope' }).success).toBe(false);
    expect(auditLogQuery.safeParse({ resourceId: '123' }).success).toBe(false);
    expect(auditLogQuery.safeParse({ from: 'yesterday' }).success).toBe(false);
    expect(auditLogQuery.safeParse({ from: '2026-02-01', to: '2026-01-01' }).success).toBe(false);
    expect(
      auditLogQuery.safeParse({ organizationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301' }).success,
    ).toBe(false);
    expect(auditLogQuery.safeParse({ operation: ['a', 'b'] }).success).toBe(false);
    expect(auditLogQuery.safeParse({ operation: '' }).success).toBe(false);
  });
});

describe('cursor', () => {
  const row = {
    createdAt: new Date('2026-03-04T05:06:07.089Z'),
    id: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  };

  it('round-trips with millisecond precision', () => {
    expect(decodeCursor(encodeCursor(row))).toEqual(row);
  });

  it.each([
    '',
    '!!!',
    Buffer.from('{}').toString('base64url'),
    Buffer.from('{"c":"x","i":"y"}').toString('base64url'),
  ])('rejects the malformed cursor %j with 400', (cursor) => {
    expect(() => decodeCursor(cursor)).toThrowError(/Malformed cursor/);
  });
});

describe('redactSummary', () => {
  it('replaces sensitive keys at any depth and keeps the rest', () => {
    const out = redactSummary({
      via: 'invitation',
      membershipId: 'm1',
      token: 'abc',
      nested: { sealedToken: 'x', tokenHash: 'y', list: [{ password: 'p', ok: 1 }] },
      Authorization: 'Bearer z',
      client_secret: 's',
      count: 3,
      flag: null,
    });
    expect(out).toEqual({
      via: 'invitation',
      membershipId: 'm1',
      token: REDACTED,
      nested: { sealedToken: REDACTED, tokenHash: REDACTED, list: [{ password: REDACTED, ok: 1 }] },
      Authorization: REDACTED,
      client_secret: REDACTED,
      count: 3,
      flag: null,
    });
  });

  it('passes scalars through and stops at absurd depth', () => {
    expect(redactSummary('x')).toBe('x');
    expect(redactSummary(null)).toBeNull();
    let deep: unknown = 'leaf';
    for (let i = 0; i < 20; i += 1) deep = { a: deep };
    expect(JSON.stringify(redactSummary(deep))).toContain(REDACTED);
  });
});
