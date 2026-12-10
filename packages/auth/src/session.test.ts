import { describe, expect, it } from 'vitest';
import { createCsrfToken, createSessionCodec, verifyCsrfToken } from './session.js';

const SECRET = 'unit-test-secret-unit-test-secret-0123456789';

describe('createSessionCodec', () => {
  it('round-trips a payload', async () => {
    const codec = createSessionCodec({ secret: SECRET, purpose: 'session' });
    const sealed = await codec.seal(
      { sid: 'abc', n: 1, nested: { a: [1, 2] } },
      { maxAgeSeconds: 60 },
    );
    expect(await codec.unseal(sealed)).toEqual({ sid: 'abc', n: 1, nested: { a: [1, 2] } });
  });

  it('produces opaque ciphertext that does not contain the payload', async () => {
    const codec = createSessionCodec({ secret: SECRET, purpose: 'session' });
    const sealed = await codec.seal(
      { refreshToken: 'super-secret-refresh-token' },
      { maxAgeSeconds: 60 },
    );
    expect(sealed).not.toContain('super-secret');
    expect(Buffer.from(sealed.split('.')[3] ?? '', 'base64url').toString('utf8')).not.toContain(
      'super-secret',
    );
  });

  it('produces a different ciphertext every time (random IV)', async () => {
    const codec = createSessionCodec({ secret: SECRET, purpose: 'session' });
    const a = await codec.seal({ x: 1 }, { maxAgeSeconds: 60 });
    const b = await codec.seal({ x: 1 }, { maxAgeSeconds: 60 });
    expect(a).not.toBe(b);
  });

  it('rejects an expired payload', async () => {
    const codec = createSessionCodec({ secret: SECRET, purpose: 'session' });
    const sealed = await codec.seal({ x: 1 }, { maxAgeSeconds: -10 });
    expect(await codec.unseal(sealed)).toBeNull();
  });

  it('rejects a payload sealed with another secret', async () => {
    const a = createSessionCodec({ secret: SECRET, purpose: 'session' });
    const b = createSessionCodec({ secret: `${SECRET}-different`, purpose: 'session' });
    expect(await b.unseal(await a.seal({ x: 1 }, { maxAgeSeconds: 60 }))).toBeNull();
  });

  it('rejects a payload sealed for another purpose (cookie confusion)', async () => {
    const session = createSessionCodec({ secret: SECRET, purpose: 'session' });
    const flow = createSessionCodec({ secret: SECRET, purpose: 'oidc-flow' });
    expect(await session.unseal(await flow.seal({ x: 1 }, { maxAgeSeconds: 60 }))).toBeNull();
  });

  it('rejects tampered ciphertext', async () => {
    const codec = createSessionCodec({ secret: SECRET, purpose: 'session' });
    const sealed = await codec.seal({ x: 1 }, { maxAgeSeconds: 60 });
    const at = sealed.length - 12; // well inside the tag; the final base64url char can carry unused bits
    const flipped = `${sealed.slice(0, at)}${sealed[at] === 'A' ? 'B' : 'A'}${sealed.slice(at + 1)}`;
    expect(await codec.unseal(flipped)).toBeNull();
  });

  it.each(['', 'garbage', 'a.b.c.d.e', undefined, null, 42])(
    'returns null for junk input %j',
    async (junk) => {
      const codec = createSessionCodec({ secret: SECRET, purpose: 'session' });
      expect(await codec.unseal(junk as never)).toBeNull();
    },
  );

  it('refuses weak secrets', () => {
    expect(() => createSessionCodec({ secret: 'short', purpose: 'session' })).toThrow(
      /at least 32/,
    );
    expect(() => createSessionCodec({ secret: '', purpose: 'session' })).toThrow();
  });
});

describe('csrf tokens', () => {
  it('verifies a token for the same session', () => {
    const t = createCsrfToken(SECRET, 'sid-1');
    expect(verifyCsrfToken(SECRET, 'sid-1', t)).toBe(true);
  });

  it('is bound to the session id', () => {
    const t = createCsrfToken(SECRET, 'sid-1');
    expect(verifyCsrfToken(SECRET, 'sid-2', t)).toBe(false);
  });

  it('is bound to the secret', () => {
    const t = createCsrfToken(SECRET, 'sid-1');
    expect(verifyCsrfToken(`${SECRET}x`, 'sid-1', t)).toBe(false);
  });

  it.each([undefined, null, '', 'x', 'a'.repeat(200), 42])('rejects junk token %j', (junk) => {
    expect(verifyCsrfToken(SECRET, 'sid-1', junk as never)).toBe(false);
  });

  it('rejects an empty session id', () => {
    expect(() => createCsrfToken(SECRET, '')).toThrow();
    expect(verifyCsrfToken(SECRET, '', createCsrfToken(SECRET, 'x'))).toBe(false);
  });
});
