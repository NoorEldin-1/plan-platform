import { randomUUID } from 'node:crypto';
import { createCsrfToken, createSessionCodec, type SessionCodec, type TokenSet } from '@plan/auth';
import {
  deleteChunked,
  getChunked,
  setChunked,
  type CookieJar,
  type CookieOptions,
} from './cookies';
import type { WebAuthEnv } from './env';

/** What the encrypted session cookie holds. Short keys keep the cookie small. */
export interface SessionData {
  v: 1;
  /** Session id: bound into the CSRF token. */
  sid: string;
  /** Identity (from the verified id token). */
  iss: string;
  sub: string;
  /** Access token (sent to the API as Bearer) and its expiry, unix seconds. */
  at: string;
  atExp: number;
  /** Refresh token and its expiry (when the IdP reports one). */
  rt?: string;
  rtExp?: number;
  /** id token, kept only as the `id_token_hint` for RP-initiated logout. */
  idt?: string;
  /** Absolute expiry of this web session, unix seconds. Refreshing tokens never extends it. */
  exp: number;
}

export interface FlowData {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
}

const FLOW_MAX_AGE_SECONDS = 10 * 60;

export interface SessionStore {
  readSession(jar: CookieJar): Promise<SessionData | null>;
  writeSession(jar: CookieJar, data: SessionData): Promise<void>;
  clearSession(jar: CookieJar): void;
  newSession(tokens: TokenSet, nowSeconds?: number): SessionData;
  /** Applies a refreshed token set, keeping sid and the absolute expiry. */
  withTokens(data: SessionData, tokens: TokenSet): SessionData;
  csrfToken(data: SessionData): string;
  writeFlow(jar: CookieJar, flow: FlowData): Promise<void>;
  readFlow(jar: CookieJar): Promise<FlowData | null>;
  clearFlow(jar: CookieJar): void;
}

export function cookieNames(secure: boolean): { session: string; flow: string } {
  // __Host- (Secure, Path=/, no Domain) pins the cookie to this exact host; __Secure- for the /auth-scoped one.
  return secure
    ? { session: '__Host-plan-session', flow: '__Secure-plan-oidc' }
    : { session: 'plan-session', flow: 'plan-oidc' };
}

export function createSessionStore(env: WebAuthEnv): SessionStore {
  const names = cookieNames(env.secureCookies);
  const session: SessionCodec = createSessionCodec({
    secret: env.sessionSecret,
    purpose: 'web-session',
  });
  const flow: SessionCodec = createSessionCodec({
    secret: env.sessionSecret,
    purpose: 'oidc-flow',
  });
  const base = (path: string): CookieOptions => ({
    httpOnly: true,
    secure: env.secureCookies,
    sameSite: 'lax',
    path,
  });
  const nowSeconds = (): number => Math.floor(Date.now() / 1000);

  return {
    async readSession(jar) {
      const sealed = getChunked(jar, names.session);
      if (sealed === undefined) return null;
      const data = await session.unseal<SessionData>(sealed);
      if (!data || data.v !== 1 || typeof data.at !== 'string' || typeof data.sid !== 'string')
        return null;
      if (typeof data.exp !== 'number' || data.exp <= nowSeconds()) return null;
      return data;
    },

    async writeSession(jar, data) {
      const maxAge = data.exp - nowSeconds();
      if (maxAge <= 0) {
        deleteChunked(jar, names.session, { path: '/', secure: env.secureCookies });
        return;
      }
      const sealed = await session.seal(data, { maxAgeSeconds: maxAge });
      setChunked(jar, names.session, sealed, { ...base('/'), maxAge });
    },

    clearSession(jar) {
      deleteChunked(jar, names.session, { path: '/', secure: env.secureCookies });
    },

    newSession(tokens, now = nowSeconds()) {
      return {
        v: 1,
        sid: randomUUID(),
        iss: tokens.identity.issuer,
        sub: tokens.identity.subject,
        at: tokens.accessToken,
        atExp: tokens.accessTokenExpiresAt,
        ...(tokens.refreshToken ? { rt: tokens.refreshToken } : {}),
        ...(tokens.refreshTokenExpiresAt ? { rtExp: tokens.refreshTokenExpiresAt } : {}),
        ...(tokens.idToken ? { idt: tokens.idToken } : {}),
        exp: now + env.sessionTtlSeconds,
      };
    },

    withTokens(data, tokens) {
      const next: SessionData = {
        ...data,
        at: tokens.accessToken,
        atExp: tokens.accessTokenExpiresAt,
      };
      if (tokens.refreshToken) next.rt = tokens.refreshToken;
      if (tokens.refreshTokenExpiresAt) next.rtExp = tokens.refreshTokenExpiresAt;
      if (tokens.idToken) next.idt = tokens.idToken;
      return next;
    },

    csrfToken: (data) => createCsrfToken(env.sessionSecret, data.sid),

    async writeFlow(jar, data) {
      const sealed = await flow.seal(data, { maxAgeSeconds: FLOW_MAX_AGE_SECONDS });
      jar.set(names.flow, sealed, { ...base('/auth'), maxAge: FLOW_MAX_AGE_SECONDS });
    },

    async readFlow(jar) {
      const data = await flow.unseal<FlowData>(jar.get(names.flow));
      if (
        !data ||
        !data.state ||
        !data.nonce ||
        !data.codeVerifier ||
        typeof data.returnTo !== 'string'
      )
        return null;
      return data;
    },

    clearFlow(jar) {
      jar.delete(names.flow, { path: '/auth', secure: env.secureCookies });
    },
  };
}
