import { createRemoteJWKSet, errors, importJWK, jwtVerify, decodeProtectedHeader } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestIssuer, type TestIssuer } from './issuer.js';

const claims = { sub: 'user-1', email: 'user-1@example.test' };

describe('createTestIssuer', () => {
  let issuer: TestIssuer;
  let jwks: ReturnType<typeof createRemoteJWKSet>;
  const verify = (token: string) =>
    jwtVerify(token, jwks, { issuer: issuer.issuer, audience: 'plan-api', algorithms: ['RS256'] });

  beforeAll(async () => {
    issuer = await createTestIssuer();
    // Same path the API takes: discovery document first, then the advertised JWKS.
    const discovery = (await (
      await fetch(`${issuer.issuer}/.well-known/openid-configuration`)
    ).json()) as {
      issuer: string;
      jwks_uri: string;
    };
    expect(discovery.issuer).toBe(issuer.issuer);
    expect(discovery.jwks_uri).toBe(issuer.jwksUri);
    jwks = createRemoteJWKSet(new URL(discovery.jwks_uri));
  });
  afterAll(async () => {
    await issuer.close();
  });

  it('serves discovery and a public-only RS256 JWKS', async () => {
    const body = (await (await fetch(issuer.jwksUri)).json()) as {
      keys: Record<string, unknown>[];
    };
    expect(body.keys).toHaveLength(1);
    expect(body.keys[0]).toMatchObject({ kty: 'RSA', alg: 'RS256', use: 'sig', kid: issuer.kid });
    expect(body.keys[0]).not.toHaveProperty('d');
  });

  it('mints a token that verifies and carries the claims', async () => {
    const token = await issuer.mint({ ...claims, name: 'User One' });
    const { payload, protectedHeader } = await verify(token);
    expect(payload).toMatchObject({
      ...claims,
      name: 'User One',
      iss: issuer.issuer,
      aud: 'plan-api',
    });
    expect(protectedHeader).toMatchObject({ alg: 'RS256', kid: issuer.kid });
  });

  it('honours option overrides (audience, issuer, expiresIn, kid)', async () => {
    const token = await issuer.mint(claims, {
      audience: 'other',
      issuer: 'http://x.test',
      expiresIn: 60,
      kid: 'k2',
    });
    const { payload } = await jwtVerify(token, await importJWK(issuer.jwks.keys[0]!, 'RS256'), {});
    expect(payload.aud).toBe('other');
    expect(payload.iss).toBe('http://x.test');
    expect((payload.exp as number) - (payload.iat as number)).toBe(60);
    expect(decodeProtectedHeader(token).kid).toBe('k2');
  });

  it('accepts a custom issuer value and audience', async () => {
    const custom = await createTestIssuer({
      issuer: 'http://keycloak.test/realms/plan',
      audience: 'aud-x',
    });
    try {
      const token = await custom.mint(claims);
      const { payload } = await jwtVerify(token, createRemoteJWKSet(new URL(custom.jwksUri)), {
        issuer: 'http://keycloak.test/realms/plan',
        audience: 'aud-x',
      });
      expect(payload.sub).toBe('user-1');
    } finally {
      await custom.close();
    }
  });

  const bad: [string, (i: TestIssuer) => Promise<string>, new (...a: never[]) => Error][] = [
    ['expired', (i) => i.mintExpired(claims), errors.JWTExpired],
    ['wrong audience', (i) => i.mintWrongAudience(claims), errors.JWTClaimValidationFailed],
    ['wrong issuer', (i) => i.mintWrongIssuer(claims), errors.JWTClaimValidationFailed],
    ['bad signature', (i) => i.mintBadSignature(claims), errors.JWSSignatureVerificationFailed],
    ['alg none', (i) => i.mintAlgNone(claims), errors.JOSEAlgNotAllowed],
    ['alg HS256', (i) => i.mint(claims, { alg: 'HS256' }), errors.JOSEAlgNotAllowed],
    ['not yet valid', (i) => i.mintNotYetValid(claims), errors.JWTClaimValidationFailed],
  ];
  it.each(bad)('rejects a %s token', async (_name, make, errorClass) => {
    await expect(verify(await make(issuer))).rejects.toBeInstanceOf(errorClass);
  });

  it('unknown kid has no matching key in the JWKS', async () => {
    const token = await issuer.mint(claims, { kid: 'not-advertised' });
    await expect(verify(token)).rejects.toBeInstanceOf(errors.JWKSNoMatchingKey);
  });

  it('alg none token is structurally unsigned', async () => {
    const token = await issuer.mintAlgNone(claims);
    expect(token.endsWith('.')).toBe(true);
    expect(decodeProtectedHeader(token).alg).toBe('none');
  });
});
