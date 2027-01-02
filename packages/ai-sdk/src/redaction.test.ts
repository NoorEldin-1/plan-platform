import { describe, expect, it } from 'vitest';
import {
  compileCustomPattern,
  InvalidRedactionPatternError,
  redact,
  Redactor,
} from './redaction.js';
import type { RedactionRules } from './types.js';

const all: RedactionRules = { emails: true, phones: true, tokens: true, customPatterns: [] };
const none: RedactionRules = { emails: false, phones: false, tokens: false, customPatterns: [] };

describe('redaction', () => {
  it('redacts e-mail addresses', () => {
    const r = redact('Write to sara.ali+ops@example.co.uk or X@Y.IO today', all);
    expect(r.text).toBe('Write to [EMAIL] or [EMAIL] today');
    expect(r.count).toBe(2);
  });

  it.each([
    ['+20 10 1234 5678', 'Call [PHONE] now'],
    ['01012345678', 'Call [PHONE] now'],
    ['(202) 555-0147', 'Call [PHONE] now'],
    ['+1-202-555-0147', 'Call [PHONE] now'],
    ['٠١٠١٢٣٤٥٦٧٨', 'Call [PHONE] now'],
  ])('redacts the phone number %s', (phone, expected) => {
    expect(redact(`Call ${phone} now`, all).text).toBe(expected);
  });

  it.each([
    'Due 2026-12-14 at 10:30',
    'Budget 1500000 EGP',
    'Task PRJ-1234 moved',
    'Order 12345678',
    'id 3f2b8c1e-5a6d-4e7f-9a0b-1c2d3e4f5a6b',
    'taskId 45198512-2879-496c-9e76-c779de000000',
    'id 12345678-1234-4234-8234-123456789012',
  ])('keeps ordinary numbers, dates and ids: %s', (text) => {
    expect(redact(text, all)).toEqual({ text, count: 0 });
  });

  it.each([
    ['Authorization: Bearer abcdefghijklmnop.qrstu', 'Authorization: [SECRET]'],
    ['token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlX2hlcmU', 'token [SECRET]'],
    ['key sk-proj-abcdefghijklmnopqrstuvwx', 'key [SECRET]'],
    ['gh ghp_abcdefghijklmnopqrstuvwxyz0123', 'gh [SECRET]'],
    ['aws AKIAABCDEFGHIJKLMNOP', 'aws [SECRET]'],
    ['password=hunter2hunter2', '[SECRET]'],
    ['api_key: "zzzzzzzzzzzz"', '[SECRET]"'],
    ['hash 0123456789abcdef0123456789abcdef01', 'hash [SECRET]'],
  ])('redacts secrets: %s', (input, expected) => {
    expect(redact(input, all).text).toBe(expected);
  });

  it('redacts JSON-quoted secret/password/token values', () => {
    const value = 'Blue "kite" 7, of \\ May';
    const record = {
      label: 'QA',
      secret: value,
      password: 'abc',
      token: 'x y z',
      newPassword: 'n m',
    };
    const once = redact(JSON.stringify(record), all).text;
    expect(JSON.parse(once)).toEqual({
      label: 'QA',
      secret: '[SECRET]',
      password: '[SECRET]',
      token: '[SECRET]',
      newPassword: '[SECRET]',
    });
    // JSON inside a JSON string, as tool answers travel
    const nested = redact(JSON.stringify({ text: JSON.stringify(record), id: 'kept' }), all).text;
    const outer = JSON.parse(nested) as { text: string; id: string };
    expect(outer.id).toBe('kept');
    expect(JSON.parse(outer.text)).toMatchObject({ label: 'QA', secret: '[SECRET]' });
    expect(nested).not.toContain('kite');
    // cut off in the middle of the value
    expect(redact('{"secret":"half of a val', all).text).toBe('{"secret":"[SECRET]');
    expect(redact('"secret" : "two  words"', all).text).toBe('"secret" : "[SECRET]"');
    // a schema or a flag under such a key is not a value
    const schema = '{"secret":{"type":"string"}}';
    expect(redact(schema, all).text).toBe(schema);
  });

  it('applies only the enabled rule groups', () => {
    const text = 'a@b.com +20 10 1234 5678 sk-live-abcdefghijklmnopqrstu';
    expect(redact(text, none)).toEqual({ text, count: 0 });
    expect(redact(text, { ...none, emails: true }).text).toBe(
      '[EMAIL] +20 10 1234 5678 sk-live-abcdefghijklmnopqrstu',
    );
    expect(redact(text, { ...none, phones: true }).text).toBe(
      'a@b.com [PHONE] sk-live-abcdefghijklmnopqrstu',
    );
    expect(redact(text, { ...none, tokens: true }).text).toBe('a@b.com +20 10 1234 5678 [SECRET]');
  });

  it('applies tenant patterns with a named placeholder', () => {
    const r = new Redactor({
      ...none,
      customPatterns: [
        { name: 'client code', pattern: 'CL-\\d{4}' },
        { name: 'national id', pattern: '\\b[23]\\d{13}\\b' },
      ],
    }).redact('Client CL-0042 id 29801011234567');
    expect(r.text).toBe('Client [CLIENT_CODE] id [NATIONAL_ID]');
    expect(r.count).toBe(2);
  });

  it.each([
    ['', 'must be 1 to'],
    ['x'.repeat(201), 'must be 1 to'],
    ['(a+)+$', 'nested quantifiers'],
    ['(\\w*)*', 'nested quantifiers'],
    ['(a)\\1', 'backreferences'],
    ['[', 'not a valid regular expression'],
    ['a*', 'empty string'],
  ])('rejects the unsafe or invalid pattern %j', (pattern, message) => {
    expect(() => compileCustomPattern({ name: 'p', pattern })).toThrow(
      InvalidRedactionPatternError,
    );
    expect(() => compileCustomPattern({ name: 'p', pattern })).toThrow(message);
  });

  it('caps the number of tenant patterns', () => {
    const customPatterns = Array.from({ length: 21 }, (_, i) => ({
      name: `p${i}`,
      pattern: `X${i}`,
    }));
    expect(() => new Redactor({ ...none, customPatterns })).toThrow('at most 20');
  });

  it('is stable when applied twice (placeholders are not re-redacted)', () => {
    const once = redact('mail a@b.com, call +20 10 1234 5678', all).text;
    expect(redact(once, all)).toEqual({ text: once, count: 0 });
  });
});

describe('redaction performance', () => {
  it.each([
    ['a long run of letters', 'x'.repeat(200_000)],
    ['a long run of digits', '1'.repeat(200_000)],
    ['many at-signs', 'a@'.repeat(100_000)],
    ['a long hex run', 'ab12'.repeat(50_000)],
    ['an open quoted secret', `"secret":"${'a\\\\'.repeat(50_000)}`],
    ['many secret keys', '"secret":'.repeat(20_000)],
    ['an open nested secret', `\\"secret\\":\\"${'\\\\\\\\'.repeat(30_000)}"`],
    ['a key and a long gap', `secret${' '.repeat(100_000)}`],
  ])('stays linear on %s', (_name, text) => {
    const started = performance.now();
    redact(text, all);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
