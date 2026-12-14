import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createOidcClient, OidcClientError, type OidcClient } from './oidc-client.js';
import { createMiniIssuer, type MiniIssuer } from './testing/mini-issuer.js';

let idp: MiniIssuer;
let client: OidcClient;
const base = {
  clientId: 'plan-web',
  clientSecret: 's3cret',
  redirectUri: 'http://localhost:3000/auth/callback',
  postLogoutRedirectUri: 'http://localhost:3000/login',
};

beforeAll(async () => {
  idp = await createMiniIssuer();
  idp.setDiscovery({ end_session_endpoint: `${idp.issuer}/logout` });
  client = createOidcClient({ issuer: idp.issuer, ...base });
});
afterAll(async () => {
  await idp.close();
});
beforeEach(() => {
  idp.tokenRequests().length = 0;
});

async function tokenBody(
  over: { nonce?: string; withRefresh?: boolean; idAud?: string; idSub?: string } = {},
) {
  return {
    access_token: await idp.mint({}, { sub: 'user-1' }),
    refresh_token: over.withRefresh === false ? undefined : 'refresh-1',
    id_token: await idp.mint(
      { nonce: over.nonce ?? 'n-1', email: 'a@b.test' },
      { sub: over.idSub ?? 'user-1', aud: over.idAud ?? 'plan-web' },
    ),
    token_type: 'Bearer',
    expires_in: 300,
    refresh_expires_in: 1800,
  };
}

describe('authorization request', () => {
  it('builds an authorization-code + PKCE S256 URL', async () => {
    const req = await client.createAuthorizationRequest();
    const url = new URL(req.url);
    expect(url.origin + url.pathname).toBe(`${idp.issuer}/authorize`);
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('plan-web');
    expect(url.searchParams.get('redirect_uri')).toBe(base.redirectUri);
    expect(url.searchParams.get('scope')).toBe('openid profile email');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe(req.state);
    expect(url.searchParams.get('nonce')).toBe(req.nonce);
    const { createHash } = await import('node:crypto');
    expect(url.searchParams.get('code_challenge')).toBe(
      createHash('sha256').update(req.codeVerifier).digest('base64url'),
    );
    expect(req.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
  });

  it('uses fresh state, nonce and verifier every time', async () => {
    const a = await client.createAuthorizationRequest();
    const b = await client.createAuthorizationRequest();
    expect(new Set([a.state, b.state, a.nonce, b.nonce, a.codeVerifier, b.codeVerifier]).size).toBe(
      6,
    );
  });

  it('passes a login hint through', async () => {
    const req = await client.createAuthorizationRequest({ loginHint: 'ana@example.test' });
    expect(new URL(req.url).searchParams.get('login_hint')).toBe('ana@example.test');
  });

  it('can ask the identity provider to register a second factor (kc_action)', async () => {
    const req = await client.createAuthorizationRequest({ action: 'CONFIGURE_TOTP' });
    expect(new URL(req.url).searchParams.get('kc_action')).toBe('CONFIGURE_TOTP');
    const plain = await client.createAuthorizationRequest();
    expect(new URL(plain.url).searchParams.has('kc_action')).toBe(false);
  });

  it('supports forcing a fresh login prompt', async () => {
    const req = await client.createAuthorizationRequest({ prompt: 'login' });
    expect(new URL(req.url).searchParams.get('prompt')).toBe('login');
  });
});

describe('authorization request (Keycloak endpoints and locale)', () => {
  const kcClient = async () => {
    const kc = await createMiniIssuer();
    kc.setDiscovery({ authorization_endpoint: `${kc.issuer}/protocol/openid-connect/auth` });
    return { kc, client: createOidcClient({ issuer: kc.issuer, ...base }) };
  };

  it('passes the interface language as ui_locales', async () => {
    const req = await client.createAuthorizationRequest({ uiLocales: 'ar' });
    expect(new URL(req.url).searchParams.get('ui_locales')).toBe('ar');
    const plain = await client.createAuthorizationRequest();
    expect(new URL(plain.url).searchParams.has('ui_locales')).toBe(false);
  });

  it('opens the registration form with the same OIDC parameters', async () => {
    const { kc, client: c } = await kcClient();
    try {
      const req = await c.createAuthorizationRequest({ flow: 'registration', uiLocales: 'en' });
      const url = new URL(req.url);
      expect(url.pathname).toBe('/protocol/openid-connect/registrations');
      expect(url.searchParams.get('response_type')).toBe('code');
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      expect(url.searchParams.get('state')).toBe(req.state);
    } finally {
      await kc.close();
    }
  });

  it('leaves a provider that is not Keycloak-shaped on its normal endpoint', async () => {
    const req = await client.createAuthorizationRequest({ flow: 'registration' });
    expect(new URL(req.url).pathname).toBe('/authorize');
  });

  it('builds the forgot-password URL without a sign-in attempt', async () => {
    const { kc, client: c } = await kcClient();
    try {
      const url = new URL((await c.createResetCredentialsUrl({ uiLocales: 'ar' }))!);
      expect(url.pathname).toBe('/login-actions/reset-credentials');
      expect([...url.searchParams.keys()].sort()).toEqual(['client_id', 'kc_locale']);
      expect(url.searchParams.get('client_id')).toBe('plan-web');
      expect(url.searchParams.get('kc_locale')).toBe('ar');
    } finally {
      await kc.close();
    }
  });

  it('has no forgot-password URL when the provider is not Keycloak-shaped', async () => {
    expect(await client.createResetCredentialsUrl()).toBeUndefined();
  });
});

describe('exchangeCode', () => {
  it('posts the code with the PKCE verifier and client credentials, then validates the id token', async () => {
    idp.onToken(async () => ({ body: await tokenBody({ nonce: 'n-1' }) }));
    const tokens = await client.exchangeCode({
      code: 'the-code',
      codeVerifier: 'v'.repeat(50),
      nonce: 'n-1',
    });
    const sent = idp.tokenRequests()[0]!;
    expect(sent.params.get('grant_type')).toBe('authorization_code');
    expect(sent.params.get('code')).toBe('the-code');
    expect(sent.params.get('code_verifier')).toBe('v'.repeat(50));
    expect(sent.params.get('redirect_uri')).toBe(base.redirectUri);
    expect(sent.authorization).toBe(`Basic ${Buffer.from('plan-web:s3cret').toString('base64')}`);
    expect(tokens.accessToken.split('.')).toHaveLength(3);
    expect(tokens.refreshToken).toBe('refresh-1');
    expect(tokens.identity).toMatchObject({ subject: 'user-1', email: 'a@b.test' });
    expect(tokens.accessTokenExpiresAt).toBeGreaterThan(Date.now() / 1000 + 250);
  });

  it('rejects an id token with the wrong nonce (replay)', async () => {
    idp.onToken(async () => ({ body: await tokenBody({ nonce: 'other' }) }));
    await expect(
      client.exchangeCode({ code: 'c', codeVerifier: 'v'.repeat(50), nonce: 'n-1' }),
    ).rejects.toMatchObject({ code: 'invalid_id_token' });
  });

  it('rejects an id token for another client (audience)', async () => {
    idp.onToken(async () => ({ body: await tokenBody({ idAud: 'someone-else' }) }));
    await expect(
      client.exchangeCode({ code: 'c', codeVerifier: 'v'.repeat(50), nonce: 'n-1' }),
    ).rejects.toMatchObject({ code: 'invalid_id_token' });
  });

  it('rejects when access and id tokens belong to different subjects', async () => {
    idp.onToken(async () => ({ body: await tokenBody({ idSub: 'someone-else' }) }));
    await expect(
      client.exchangeCode({ code: 'c', codeVerifier: 'v'.repeat(50), nonce: 'n-1' }),
    ).rejects.toMatchObject({ code: 'invalid_id_token' });
  });

  it('surfaces token endpoint errors without echoing secrets', async () => {
    idp.onToken(() => ({
      status: 401,
      body: { error: 'invalid_client', error_description: 'Invalid client secret s3cret' },
    }));
    const err = await client
      .exchangeCode({ code: 'c', codeVerifier: 'v'.repeat(50), nonce: 'n' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OidcClientError);
    expect((err as OidcClientError).code).toBe('token_request_failed');
    expect(String((err as Error).message)).not.toContain('s3cret');
  });

  it('rejects responses without access token or with a non-bearer type', async () => {
    idp.onToken(() => ({ body: { token_type: 'Bearer', expires_in: 1 } }));
    await expect(
      client.exchangeCode({ code: 'c', codeVerifier: 'v'.repeat(50), nonce: 'n' }),
    ).rejects.toMatchObject({ code: 'invalid_token_response' });
    idp.onToken(async () => ({ body: { ...(await tokenBody()), token_type: 'mac' } }));
    await expect(
      client.exchangeCode({ code: 'c', codeVerifier: 'v'.repeat(50), nonce: 'n-1' }),
    ).rejects.toMatchObject({ code: 'invalid_token_response' });
  });

  it('rejects an empty code', async () => {
    await expect(
      client.exchangeCode({ code: '', codeVerifier: 'v'.repeat(50), nonce: 'n' }),
    ).rejects.toBeInstanceOf(OidcClientError);
  });
});

describe('refresh', () => {
  it('exchanges the refresh token and keeps the old one when the server does not rotate', async () => {
    idp.onToken(async () => ({
      body: {
        access_token: await idp.mint({}, { sub: 'user-1' }),
        token_type: 'Bearer',
        expires_in: 300,
      },
    }));
    const t = await client.refresh('refresh-1');
    const sent = idp.tokenRequests()[0]!;
    expect(sent.params.get('grant_type')).toBe('refresh_token');
    expect(sent.params.get('refresh_token')).toBe('refresh-1');
    expect(t.refreshToken).toBe('refresh-1');
  });

  it('adopts a rotated refresh token', async () => {
    idp.onToken(async () => ({
      body: {
        access_token: await idp.mint({}, { sub: 'user-1' }),
        refresh_token: 'refresh-2',
        token_type: 'Bearer',
        expires_in: 300,
      },
    }));
    expect((await client.refresh('refresh-1')).refreshToken).toBe('refresh-2');
  });

  it('reports a revoked refresh token as invalid_grant', async () => {
    idp.onToken(() => ({ status: 400, body: { error: 'invalid_grant' } }));
    await expect(client.refresh('dead')).rejects.toMatchObject({ code: 'invalid_grant' });
  });

  it('reports a provider outage as unavailable (not as a logout)', async () => {
    idp.onToken(() => ({ status: 503, body: {} }));
    await expect(client.refresh('r')).rejects.toMatchObject({ code: 'provider_unavailable' });
  });
});

describe('end session', () => {
  it('builds the RP-initiated logout URL', async () => {
    const url = new URL(await client.buildEndSessionUrl({ idToken: 'idt' }));
    expect(url.origin + url.pathname).toBe(`${idp.issuer}/logout`);
    expect(url.searchParams.get('id_token_hint')).toBe('idt');
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe(base.postLogoutRedirectUri);
    expect(url.searchParams.get('client_id')).toBe('plan-web');
  });

  it('falls back to the post-logout URL when the provider has no end_session_endpoint', async () => {
    const other = await createMiniIssuer();
    const c = createOidcClient({ issuer: other.issuer, ...base });
    expect(await c.buildEndSessionUrl({})).toBe(base.postLogoutRedirectUri);
    await other.close();
  });
});
