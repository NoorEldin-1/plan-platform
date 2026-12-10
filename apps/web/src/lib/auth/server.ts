import { createOidcClient, type OidcClient } from '@plan/auth';
import type { NextResponse } from 'next/server';
import type { CookieJar, CookieOptions } from './cookies';
import { readAuthEnv, type WebAuthEnv } from './env';
import { createSessionStore, type SessionStore } from './session-store';

export interface AuthRuntime {
  env: WebAuthEnv;
  store: SessionStore;
  oidc: OidcClient;
}

let cached: { key: string; runtime: AuthRuntime } | undefined;

/**
 * Process-wide auth runtime (OIDC discovery cache, derived keys). Throws `AuthEnvError` when the
 * environment is incomplete: sign-in is then unavailable.
 */
export function getAuthRuntime(): AuthRuntime {
  const env = readAuthEnv();
  const key = JSON.stringify(env);
  if (cached?.key === key) return cached.runtime;
  const runtime: AuthRuntime = {
    env,
    store: createSessionStore(env),
    oidc: createOidcClient({
      issuer: env.issuer,
      clientId: env.clientId,
      clientSecret: env.clientSecret,
      redirectUri: env.redirectUri,
      postLogoutRedirectUri: env.postLogoutRedirectUri,
    }),
  };
  cached = { key, runtime };
  return runtime;
}

/** Read-only view over the request cookies (server components cannot write cookies). */
export function readOnlyJar(store: {
  get(name: string): { value: string } | undefined;
}): CookieJar {
  return {
    get: (name) => store.get(name)?.value,
    set: () => {
      throw new Error('Cookies are read-only here');
    },
    delete: () => {
      throw new Error('Cookies are read-only here');
    },
  };
}

/** Reads from the incoming request, writes onto a response (route handlers and the proxy). */
export function responseJar(
  request: { cookies: { get(name: string): { value: string } | undefined } },
  response: NextResponse,
): CookieJar {
  const written = new Map<string, string | undefined>();
  return {
    get: (name) => (written.has(name) ? written.get(name) : request.cookies.get(name)?.value),
    set: (name, value, options: CookieOptions) => {
      written.set(name, value);
      response.cookies.set(name, value, options);
    },
    delete: (name, options) => {
      written.set(name, undefined);
      response.cookies.set(name, '', {
        ...options,
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 0,
        expires: new Date(0),
      });
    },
  };
}

/** Read-only jar over an incoming request. */
export function requestJar(request: {
  cookies: { get(name: string): { value: string } | undefined };
}): CookieJar {
  return readOnlyJar(request.cookies);
}
