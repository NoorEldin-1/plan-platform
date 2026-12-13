import { describe, expect, it } from 'vitest';
import { REDACTED, redactText, redactValue } from './redact.js';

describe('redactValue', () => {
  it('replaces sensitive keys at any depth and keeps the rest', () => {
    const input = {
      userId: 'u1',
      headers: { authorization: 'Bearer abc', cookie: 'sid=1', 'x-request-id': 'r1' },
      nested: [{ accessToken: 'a', refresh_token: 'b', clientSecret: 'c', ok: 1 }],
      password: 'p',
      apiKey: 'k',
    };
    const out = redactValue(input) as {
      userId: string;
      password: string;
      apiKey: string;
      headers: Record<string, string>;
      nested: unknown[];
    };
    expect(out.userId).toBe('u1');
    expect(out.headers.authorization).toBe(REDACTED);
    expect(out.headers.cookie).toBe(REDACTED);
    expect(out.headers['x-request-id']).toBe('r1');
    expect(out.nested[0]).toEqual({
      accessToken: REDACTED,
      refresh_token: REDACTED,
      clientSecret: REDACTED,
      ok: 1,
    });
    expect(out.password).toBe(REDACTED);
    expect(out.apiKey).toBe(REDACTED);
    expect(input.password).toBe('p');
  });

  it('keeps usage counters that merely mention tokens', () => {
    expect(redactValue({ inputTokens: 5, tokens: 7 })).toEqual({ inputTokens: 5, tokens: 7 });
  });

  it('survives cycles and deep nesting, and flattens errors', () => {
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(redactValue(a)).toEqual({ self: '[Circular]' });
    let deep: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 20; i++) deep = { d: deep };
    expect(JSON.stringify(redactValue(deep))).toContain('[Truncated]');
    expect(redactValue({ e: new Error('boom') })).toEqual({
      e: { name: 'Error', message: 'boom' },
    });
    expect(redactValue(null)).toBeNull();
    const when = new Date();
    expect(redactValue(when)).toBe(when);
  });
});

describe('redactText', () => {
  it('masks bearer credentials, jwts and token query params', () => {
    const text = redactText(
      'call failed Bearer abc.def-123 url=https://x/y?access_token=SECRET&a=1 jwt eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.sig',
    );
    expect(text).not.toContain('abc.def-123');
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('eyJhbGciOiJIUzI1');
    expect(text).toContain('a=1');
  });
});

describe('free text and personal data', () => {
  it('redacts credentials and e-mail addresses inside string values and messages', () => {
    const out = redactValue({
      error: 'Request failed: Bearer abc.def https://x/cb?access_token=SECRET by jane@example.com',
      email: 'jane@example.com',
      nested: { recipient: 'a@b.co', note: 'ok' },
    }) as { error: string; email: string; nested: { recipient: string; note: string } };
    expect(out.error).not.toMatch(/abc\.def|SECRET|jane@/);
    expect(out.email).toBe(REDACTED);
    expect(out.nested).toEqual({ recipient: REDACTED, note: 'ok' });
  });
});

describe('cost and errors', () => {
  it('scans a 1 MB string without an @ in linear time', () => {
    const blob = 'a'.repeat(1_000_000);
    const start = Date.now();
    expect(redactText(blob)).toBe(blob);
    expect(redactText(`${blob}@`).length).toBeGreaterThan(0);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it('redacts credentials and addresses inside an Error message', () => {
    const out = redactValue({ err: new Error('failed Bearer tok.en for bob@example.org') }) as {
      err: { message: string };
    };
    expect(out.err.message).not.toMatch(/tok\.en|bob@/);
  });

  it('keeps a transition key named "to" that is not an address', () => {
    expect(redactValue({ from: 'draft', to: 'approved' })).toEqual({
      from: 'draft',
      to: 'approved',
    });
    expect(redactValue({ to: 'x@y.io' })).toEqual({ to: REDACTED });
  });
});
