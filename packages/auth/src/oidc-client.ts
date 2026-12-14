import { createHash, randomBytes } from 'node:crypto';
import { createDiscovery, OidcDiscoveryError, type Discovery } from './discovery.js';
import {
  createJwtVerifier,
  TokenVerificationError,
  type JwtVerifier,
  type VerifiedIdentity,
} from './verifier.js';

export type OidcClientErrorCode =
  | 'invalid_request'
  | 'token_request_failed'
  | 'invalid_grant'
  | 'invalid_token_response'
  | 'invalid_id_token'
  | 'provider_unavailable';

export class OidcClientError extends Error {
  override readonly name = 'OidcClientError';
  constructor(
    readonly code: OidcClientErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

export interface OidcClientOptions {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** Where the IdP sends the browser after RP-initiated logout (must be registered in the client). */
  postLogoutRedirectUri?: string;
  scopes?: readonly string[];
  /** Per-request timeout for token endpoint calls. Default 10 seconds. */
  httpTimeoutMs?: number;
}

export interface AuthorizationRequest {
  url: string;
  state: string;
  nonce: string;
  codeVerifier: string;
}

export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  /** Unix seconds. */
  accessTokenExpiresAt: number;
  /** Unix seconds, when the IdP reports it. */
  refreshTokenExpiresAt?: number;
  /** Identity from the id token (code exchange) or the access token (refresh). */
  identity: VerifiedIdentity;
}

export interface OidcClient {
  readonly discovery: Discovery;
  createAuthorizationRequest(options?: {
    prompt?: 'login' | 'none' | 'consent';
    /** Pre-fills the username at the IdP (OIDC `login_hint`). */
    loginHint?: string;
    /**
     * Keycloak application-initiated action (`kc_action`): asks the signed-in user to complete an account action,
     * here registering a second factor (`CONFIGURE_TOTP` or `webauthn-register`), task 4.8a MFA step-up.
     */
    action?: 'CONFIGURE_TOTP' | 'webauthn-register';
    /** Preferred interface languages (OIDC `ui_locales`, e.g. `ar`): the IdP's login pages follow it. */
    uiLocales?: string;
    /**
     * `registration`: open the identity provider's sign-up form instead of the sign-in form (Keycloak's
     * `/protocol/openid-connect/registrations` endpoint, same parameters). The flow finishes like a sign-in.
     */
    flow?: 'registration';
  }): Promise<AuthorizationRequest>;
  /**
   * Keycloak's "forgot password" flow without a sign-in attempt first (`/login-actions/reset-credentials`), or
   * `undefined` when the provider is not Keycloak-shaped (callers then send the visitor to the normal sign-in page).
   */
  createResetCredentialsUrl(options?: { uiLocales?: string }): Promise<string | undefined>;
  exchangeCode(input: { code: string; codeVerifier: string; nonce: string }): Promise<TokenSet>;
  refresh(refreshToken: string): Promise<TokenSet>;
  buildEndSessionUrl(input: { idToken?: string }): Promise<string>;
}

const KEYCLOAK_AUTH_PATH = /\/protocol\/openid-connect\/auth$/;

const random = (bytes: number): string => randomBytes(bytes).toString('base64url');

interface RawTokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  id_token?: unknown;
  token_type?: unknown;
  expires_in?: unknown;
  refresh_expires_in?: unknown;
}

/**
 * Relying-party helper for the authorization code flow with PKCE (S256) and a
 * confidential client. Pure protocol logic: cookies and redirects belong to the caller.
 */
export function createOidcClient(options: OidcClientOptions): OidcClient {
  const { issuer, clientId, clientSecret, redirectUri } = options;
  for (const [name, value] of Object.entries({ issuer, clientId, clientSecret, redirectUri })) {
    if (!value) throw new Error(`createOidcClient: ${name} is required`);
  }
  const scopes = options.scopes ?? ['openid', 'profile', 'email'];
  const timeoutMs = options.httpTimeoutMs ?? 10_000;
  const discovery = createDiscovery({ issuer });
  const idTokenVerifier: JwtVerifier = createJwtVerifier({ issuer, audience: clientId });

  async function metadata() {
    try {
      return await discovery.get();
    } catch (cause) {
      if (cause instanceof OidcDiscoveryError) {
        throw new OidcClientError('provider_unavailable', 'Identity provider discovery failed', {
          cause,
        });
      }
      throw cause;
    }
  }

  async function tokenRequest(form: Record<string, string>): Promise<RawTokenResponse> {
    const { token_endpoint } = await metadata();
    if (!token_endpoint)
      throw new OidcClientError('provider_unavailable', 'Identity provider has no token endpoint');
    let res: Response;
    try {
      res = await fetch(token_endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
          authorization: `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`,
        },
        body: new URLSearchParams(form),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch (cause) {
      throw new OidcClientError('provider_unavailable', 'Token endpoint request failed', { cause });
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }
    if (!res.ok) {
      if (res.status >= 500)
        throw new OidcClientError(
          'provider_unavailable',
          `Token endpoint returned HTTP ${res.status}`,
        );
      const err =
        typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
      // Never include response text or the request: they may carry codes/secrets.
      throw new OidcClientError(
        err === 'invalid_grant' ? 'invalid_grant' : 'token_request_failed',
        `Token endpoint rejected the request (${typeof err === 'string' ? err : `HTTP ${res.status}`})`,
      );
    }
    if (typeof body !== 'object' || body === null) {
      throw new OidcClientError(
        'invalid_token_response',
        'Token endpoint returned an invalid body',
      );
    }
    return body as RawTokenResponse;
  }

  async function toTokenSet(
    raw: RawTokenResponse,
    identity: (accessToken: string) => Promise<VerifiedIdentity>,
    fallbackRefresh?: string,
  ): Promise<TokenSet> {
    if (typeof raw.access_token !== 'string' || raw.access_token.length === 0) {
      throw new OidcClientError('invalid_token_response', 'Token response has no access_token');
    }
    if (typeof raw.token_type !== 'string' || raw.token_type.toLowerCase() !== 'bearer') {
      throw new OidcClientError('invalid_token_response', 'Token response type is not Bearer');
    }
    const expiresIn =
      typeof raw.expires_in === 'number' && raw.expires_in > 0 ? raw.expires_in : 60;
    const now = Math.floor(Date.now() / 1000);
    const refreshToken =
      typeof raw.refresh_token === 'string' && raw.refresh_token
        ? raw.refresh_token
        : fallbackRefresh;
    const refreshExpiresIn =
      typeof raw.refresh_expires_in === 'number' && raw.refresh_expires_in > 0
        ? raw.refresh_expires_in
        : undefined;
    return {
      accessToken: raw.access_token,
      ...(refreshToken ? { refreshToken } : {}),
      ...(typeof raw.id_token === 'string' && raw.id_token ? { idToken: raw.id_token } : {}),
      accessTokenExpiresAt: now + expiresIn,
      ...(refreshExpiresIn ? { refreshTokenExpiresAt: now + refreshExpiresIn } : {}),
      identity: await identity(raw.access_token),
    };
  }

  /** Reads the (unverified) subject claim of a token the IdP just handed us over TLS-or-loopback. */
  function unverifiedSubject(token: string): string | undefined {
    try {
      const payload = JSON.parse(
        Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
      ) as { sub?: unknown };
      return typeof payload.sub === 'string' ? payload.sub : undefined;
    } catch {
      return undefined;
    }
  }

  return {
    discovery,

    async createAuthorizationRequest(opts = {}) {
      const { authorization_endpoint } = await metadata();
      if (!authorization_endpoint)
        throw new OidcClientError(
          'provider_unavailable',
          'Identity provider has no authorization endpoint',
        );
      const state = random(24);
      const nonce = random(24);
      const codeVerifier = random(48); // 64 chars, within RFC 7636's 43-128
      const url = new URL(authorization_endpoint);
      if (opts.flow === 'registration' && KEYCLOAK_AUTH_PATH.test(url.pathname)) {
        url.pathname = url.pathname.replace(
          KEYCLOAK_AUTH_PATH,
          '/protocol/openid-connect/registrations',
        );
      }
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('client_id', clientId);
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('scope', scopes.join(' '));
      url.searchParams.set('state', state);
      url.searchParams.set('nonce', nonce);
      url.searchParams.set(
        'code_challenge',
        createHash('sha256').update(codeVerifier).digest('base64url'),
      );
      url.searchParams.set('code_challenge_method', 'S256');
      if (opts.prompt) url.searchParams.set('prompt', opts.prompt);
      if (opts.loginHint) url.searchParams.set('login_hint', opts.loginHint);
      if (opts.action) url.searchParams.set('kc_action', opts.action);
      if (opts.uiLocales) url.searchParams.set('ui_locales', opts.uiLocales);
      return { url: url.toString(), state, nonce, codeVerifier };
    },

    async createResetCredentialsUrl(opts = {}) {
      const { authorization_endpoint } = await metadata();
      if (!authorization_endpoint) return undefined;
      const url = new URL(authorization_endpoint);
      if (!KEYCLOAK_AUTH_PATH.test(url.pathname)) return undefined;
      url.pathname = url.pathname.replace(KEYCLOAK_AUTH_PATH, '/login-actions/reset-credentials');
      url.search = '';
      url.searchParams.set('client_id', clientId);
      if (opts.uiLocales) url.searchParams.set('kc_locale', opts.uiLocales);
      return url.toString();
    },

    async exchangeCode({ code, codeVerifier, nonce }) {
      if (!code || !codeVerifier || !nonce)
        throw new OidcClientError('invalid_request', 'code, codeVerifier and nonce are required');
      const raw = await tokenRequest({
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
      });
      if (typeof raw.id_token !== 'string' || raw.id_token.length === 0) {
        throw new OidcClientError('invalid_token_response', 'Token response has no id_token');
      }
      const idToken = raw.id_token;
      return toTokenSet(raw, async (accessToken) => {
        let identity: VerifiedIdentity;
        try {
          identity = await idTokenVerifier.verify(idToken);
        } catch (cause) {
          if (cause instanceof TokenVerificationError && cause.code === 'provider_unavailable') {
            throw new OidcClientError('provider_unavailable', 'Could not verify the id token', {
              cause,
            });
          }
          throw new OidcClientError('invalid_id_token', 'The id token was rejected', { cause });
        }
        if (identity.claims.nonce !== nonce)
          throw new OidcClientError('invalid_id_token', 'The id token nonce does not match');
        if (unverifiedSubject(accessToken) !== identity.subject) {
          throw new OidcClientError(
            'invalid_id_token',
            'The access token and id token belong to different subjects',
          );
        }
        return identity;
      });
    },

    async refresh(refreshToken) {
      if (!refreshToken) throw new OidcClientError('invalid_request', 'refreshToken is required');
      const raw = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
      return toTokenSet(
        raw,
        async (accessToken) => {
          const sub = unverifiedSubject(accessToken);
          if (!sub)
            throw new OidcClientError(
              'invalid_token_response',
              'Refreshed access token has no subject',
            );
          return { issuer, subject: sub, emailVerified: false, claims: {} };
        },
        refreshToken,
      );
    },

    async buildEndSessionUrl({ idToken }) {
      const fallback = options.postLogoutRedirectUri ?? '/';
      const { end_session_endpoint } = await metadata();
      if (!end_session_endpoint) return fallback;
      const url = new URL(end_session_endpoint);
      if (idToken) url.searchParams.set('id_token_hint', idToken);
      url.searchParams.set('client_id', clientId);
      if (options.postLogoutRedirectUri)
        url.searchParams.set('post_logout_redirect_uri', options.postLogoutRedirectUri);
      return url.toString();
    },
  };
}
