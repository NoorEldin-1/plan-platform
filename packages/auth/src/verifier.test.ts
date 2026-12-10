import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createJwtVerifier, TokenVerificationError, type JwtVerifier } from './index.js';
import {
  createMiniIssuer,
  hmacToken,
  unsignedToken,
  type MiniIssuer,
} from './testing/mini-issuer.js';

let idp: MiniIssuer;
let verifier: JwtVerifier;

beforeAll(async () => {
  idp = await createMiniIssuer();
  verifier = createJwtVerifier({ issuer: idp.issuer, audience: 'plan-api' });
});
afterAll(async () => {
  await idp.close();
});

async function codeOf(token: string, v: JwtVerifier = verifier): Promise<string> {
  try {
    await v.verify(token);
  } catch (e) {
    expect(e).toBeInstanceOf(TokenVerificationError);
    return (e as TokenVerificationError).code;
  }
  throw new Error('expected verification to fail');
}

describe('createJwtVerifier: accepted tokens', () => {
  it('returns the typed identity for a valid RS256 token', async () => {
    const token = await idp.mint(
      { email: 'Ana@Example.test', email_verified: true, name: 'Ana Ali' },
      { sub: 'abc' },
    );
    const id = await verifier.verify(token);
    expect(id).toMatchObject({
      issuer: idp.issuer,
      subject: 'abc',
      email: 'Ana@Example.test',
      emailVerified: true,
      name: 'Ana Ali',
    });
  });

  it('accepts ES256', async () => {
    const id = await verifier.verify(await idp.mint({}, { alg: 'ES256', sub: 'es-user' }));
    expect(id.subject).toBe('es-user');
  });

  it('accepts an audience array that contains the expected audience', async () => {
    const id = await verifier.verify(await idp.mint({}, { aud: ['account', 'plan-api'] }));
    expect(id.subject).toBe('subject-1');
  });

  it('treats email_verified as false unless it is exactly true', async () => {
    for (const value of ['true', 1, undefined, null]) {
      const id = await verifier.verify(await idp.mint({ email_verified: value as never }));
      expect(id.emailVerified).toBe(false);
    }
  });

  it('derives a display name from given/family name or preferred_username', async () => {
    const a = await verifier.verify(await idp.mint({ given_name: 'Ana', family_name: 'Ali' }));
    expect(a.name).toBe('Ana Ali');
    const b = await verifier.verify(await idp.mint({ preferred_username: 'ana' }));
    expect(b.name).toBe('ana');
  });

  it('ignores non-string email/name claims', async () => {
    const id = await verifier.verify(
      await idp.mint({ email: 42 as never, name: { x: 1 } as never }),
    );
    expect(id.email).toBeUndefined();
    expect(id.name).toBeUndefined();
  });

  it('tolerates a few seconds of clock skew on exp and nbf', async () => {
    await expect(verifier.verify(await idp.mint({}, { exp: -2 }))).resolves.toBeDefined();
    await expect(verifier.verify(await idp.mint({}, { nbf: 2 }))).resolves.toBeDefined();
  });
});

describe('createJwtVerifier: rejected tokens', () => {
  it('rejects an expired token', async () => {
    expect(await codeOf(await idp.mint({}, { exp: -120 }))).toBe('expired');
  });

  it('rejects a token that is not valid yet (nbf in the future)', async () => {
    expect(await codeOf(await idp.mint({}, { nbf: 120 }))).toBe('not_yet_valid');
  });

  it('rejects a wrong issuer', async () => {
    expect(await codeOf(await idp.mint({}, { iss: 'http://evil.example/realms/plan' }))).toBe(
      'invalid_issuer',
    );
  });

  it('rejects a wrong audience', async () => {
    expect(await codeOf(await idp.mint({}, { aud: 'plan-web' }))).toBe('invalid_audience');
  });

  it('rejects a token without audience', async () => {
    expect(await codeOf(await idp.mint({}, { aud: [] }))).toBe('invalid_audience');
  });

  it('rejects a bad signature (key not in the JWKS)', async () => {
    expect(await codeOf(await idp.mint({}, { unpublishedKey: true, kid: idp.kid }))).toBe(
      'invalid_signature',
    );
  });

  it('rejects a tampered payload', async () => {
    const token = await idp.mint({}, { sub: 'victim' });
    const [h, , s] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify({
        sub: 'admin',
        iss: idp.issuer,
        aud: 'plan-api',
        exp: Math.floor(Date.now() / 1000) + 300,
      }),
    ).toString('base64url');
    expect(await codeOf(`${h}.${forged}.${s}`)).toBe('invalid_signature');
  });

  it('rejects alg none', async () => {
    const token = unsignedToken({
      sub: 'x',
      iss: idp.issuer,
      aud: 'plan-api',
      exp: Math.floor(Date.now() / 1000) + 300,
    });
    expect(await codeOf(token)).toBe('invalid_algorithm');
  });

  it('rejects HS256 even when signed with a secret an attacker could know', async () => {
    const token = await hmacToken(
      { sub: 'x', iss: idp.issuer, aud: 'plan-api', exp: Math.floor(Date.now() / 1000) + 300 },
      'public-knowledge',
      idp.kid,
    );
    expect(await codeOf(token)).toBe('invalid_algorithm');
  });

  it('rejects an unknown kid', async () => {
    expect(await codeOf(await idp.mint({}, { kid: 'no-such-key' }))).toBe('unknown_key');
  });

  it('does not trust a kid-less token just because it names no key: the signature must still verify', async () => {
    expect(await codeOf(await idp.mint({}, { unpublishedKey: true, kid: null }))).toBe(
      'invalid_signature',
    );
  });

  it('rejects a token without sub', async () => {
    expect(await codeOf(await idp.mint({}, { sub: null }))).toBe('missing_claim');
  });

  it('rejects an empty sub', async () => {
    expect(await codeOf(await idp.mint({}, { sub: '' }))).toBe('missing_claim');
  });

  it('rejects a token without exp (never expires)', async () => {
    expect(await codeOf(await idp.mint({}, { exp: null }))).toBe('missing_claim');
  });

  it.each(['', 'abc', 'a.b', 'a.b.c', 'not a jwt at all', '....'])(
    'rejects malformed input %j',
    async (t) => {
      expect(['malformed', 'invalid_algorithm', 'invalid_signature']).toContain(await codeOf(t));
    },
  );

  it('rejects absurdly large tokens without parsing them', async () => {
    expect(await codeOf('a'.repeat(20_000))).toBe('malformed');
  });

  it('rejects non-string input', async () => {
    expect(await codeOf(undefined as unknown as string)).toBe('malformed');
  });

  it('never leaks the token in the error message', async () => {
    const token = await idp.mint({}, { exp: -300 });
    await expect(verifier.verify(token)).rejects.not.toThrow(token);
  });
});

describe('createJwtVerifier: discovery and key handling', () => {
  it('refuses a discovery document whose issuer differs from the configured one', async () => {
    const other = await createMiniIssuer();
    other.setDiscovery({ issuer: 'http://attacker.example' });
    const v = createJwtVerifier({ issuer: other.issuer, audience: 'plan-api' });
    expect(await codeOf(await other.mint(), v)).toBe('provider_unavailable');
    await other.close();
  });

  it('refuses a discovery document without jwks_uri', async () => {
    const other = await createMiniIssuer();
    other.setDiscovery({ jwks_uri: null });
    const v = createJwtVerifier({ issuer: other.issuer, audience: 'plan-api' });
    expect(await codeOf(await other.mint(), v)).toBe('provider_unavailable');
    await other.close();
  });

  it('fails closed (provider_unavailable) when the issuer is unreachable, then recovers', async () => {
    const other = await createMiniIssuer();
    const token = await other.mint();
    other.failWith(500);
    const v = createJwtVerifier({ issuer: other.issuer, audience: 'plan-api' });
    expect(await codeOf(token, v)).toBe('provider_unavailable');
    other.failWith(undefined);
    await expect(v.verify(token)).resolves.toBeDefined();
    await other.close();
  });

  it('fails closed when nothing listens at the issuer', async () => {
    const v = createJwtVerifier({
      issuer: 'http://127.0.0.1:9/realms/none',
      audience: 'plan-api',
      httpTimeoutMs: 1000,
    });
    expect(await codeOf('a.b.c', v)).toBe('provider_unavailable');
  });

  it('caches the JWKS between verifications', async () => {
    const other = await createMiniIssuer();
    const v = createJwtVerifier({ issuer: other.issuer, audience: 'plan-api' });
    await v.verify(await other.mint());
    await v.verify(await other.mint());
    await v.verify(await other.mint());
    expect(other.jwksRequests()).toBe(1);
    await other.close();
  });

  it('picks up a rotated key (refetches the JWKS when the kid is unknown)', async () => {
    const other = await createMiniIssuer();
    const v = createJwtVerifier({ issuer: other.issuer, audience: 'plan-api', jwksCooldownMs: 0 });
    await v.verify(await other.mint());
    await other.rotateKey();
    await expect(v.verify(await other.mint())).resolves.toBeDefined();
    await other.close();
  });

  it('compares the issuer literally: a trailing slash the provider does not advertise is refused', async () => {
    const v = createJwtVerifier({ issuer: `${idp.issuer}/`, audience: 'plan-api' });
    expect(await codeOf(await idp.mint(), v)).toBe('provider_unavailable');
  });

  it('refuses to be built without issuer or audience', () => {
    expect(() => createJwtVerifier({ issuer: '', audience: 'plan-api' })).toThrow();
    expect(() => createJwtVerifier({ issuer: 'http://x', audience: '' })).toThrow();
    expect(() => createJwtVerifier({ issuer: 'http://x', audience: [] })).toThrow();
  });
});
