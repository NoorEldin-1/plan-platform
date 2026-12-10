import { describe, expect, it } from 'vitest';
import { createMemoryTransport } from './testing.js';
import { assertSafeMessage, createSmtpTransport } from './transport.js';

const msg = { to: 'a@b.test', subject: 'Hi', html: '<p>x</p>', text: 'x' };

describe('assertSafeMessage', () => {
  it('accepts single-line values', () => {
    expect(() => assertSafeMessage(msg)).not.toThrow();
  });

  it('rejects header injection in to, subject and custom headers', () => {
    expect(() => assertSafeMessage({ ...msg, to: 'a@b.test\r\nBcc: x@y.test' })).toThrow();
    expect(() => assertSafeMessage({ ...msg, subject: 'Hi\nBcc: x@y.test' })).toThrow();
    expect(() => assertSafeMessage({ ...msg, headers: { 'X-A': 'v\r\nBcc: z' } })).toThrow();
  });
});

describe('production rule', () => {
  it('has no mock transport in production', () => {
    expect(() => createMemoryTransport({ NODE_ENV: 'production' })).toThrow(/production/);
    expect(createMemoryTransport({ NODE_ENV: 'test' }).sent).toEqual([]);
  });

  it('the SMTP transport refuses unsafe messages before connecting', async () => {
    const t = createSmtpTransport({ host: '127.0.0.1', port: 1, secure: false, from: 'x@y.test' });
    await expect(t.send({ ...msg, subject: 'a\nb' })).rejects.toThrow(/single-line/);
    await t.close?.();
  });
});
