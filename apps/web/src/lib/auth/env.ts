import { issuerTransportAllowedInProduction } from '@plan/auth';
import { requireSecret } from '@plan/types';

/** Server-side identity configuration of the web app (read from the environment, never shipped to the browser). */

export class AuthEnvError extends Error {
  override readonly name = 'AuthEnvError';
}

export interface WebAuthEnv {
  /** Public origin of this web app, e.g. https://plan.example.com (no path). */
  appOrigin: string;
  /** Base URL of the API including the version prefix, e.g. http://localhost:4000/api/v1 */
  apiBaseUrl: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  postLogoutRedirectUri: string;
  sessionSecret: string;
  /** Absolute lifetime of a web session, regardless of token refreshes. */
  sessionTtlSeconds: number;
  /** Cookies carry `Secure` (and the `__Host-` prefix) in production or whenever the app is served over https. */
  secureCookies: boolean;
  /**
   * Shared secret with the API (`INTERNAL_PROXY_SECRET`). With it, the visitor's address is forwarded on every
   * API call so the API can rate-limit per visitor instead of per web server. Unset: nothing is forwarded.
   */
  internalProxySecret: string | undefined;
  /** Reverse proxies in front of this server (`TRUSTED_PROXY_HOPS`), whose `x-forwarded-for` entries are trusted. */
  trustedProxyHops: number;
}

const DEFAULT_TTL_SECONDS = 8 * 60 * 60;

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new AuthEnvError(`${name} is not configured`);
  return value;
}

function httpUrl(name: string, value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AuthEnvError(`${name} must be an absolute URL`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new AuthEnvError(`${name} must be an http(s) URL`);
  return url;
}

/**
 * Reads and validates the configuration. Throws `AuthEnvError` when anything needed for sign-in is
 * missing: callers must treat that as "sign-in unavailable", never as "no authentication needed".
 */
export function readAuthEnv(env: NodeJS.ProcessEnv = process.env): WebAuthEnv {
  const production = env.NODE_ENV === 'production';
  const appUrl = httpUrl(
    'APP_URL',
    env.APP_URL?.trim() || (production ? required(env, 'APP_URL') : 'http://localhost:3000'),
  );
  const apiUrl = httpUrl(
    'API_URL',
    env.API_URL?.trim() || (production ? required(env, 'API_URL') : 'http://localhost:4000'),
  );
  const issuerRaw = required(env, 'OIDC_ISSUER');
  const issuer = httpUrl('OIDC_ISSUER', issuerRaw);
  // https in production; http only for an issuer on this very machine (see issuer-transport in @plan/auth).
  if (production && !issuerTransportAllowedInProduction(issuer))
    throw new AuthEnvError(
      'OIDC_ISSUER must use https in production (http is only allowed on localhost)',
    );

  const sessionSecret = required(env, 'SESSION_SECRET');
  if (sessionSecret.length < 32)
    throw new AuthEnvError('SESSION_SECRET must be at least 32 characters');
  if (production && /dev-only|change-me/i.test(sessionSecret)) {
    throw new AuthEnvError('SESSION_SECRET still has its development value');
  }

  const ttl =
    env.SESSION_TTL_SECONDS === undefined ? DEFAULT_TTL_SECONDS : Number(env.SESSION_TTL_SECONDS);
  if (!Number.isInteger(ttl) || ttl < 60 || ttl > 30 * 24 * 3600) {
    throw new AuthEnvError('SESSION_TTL_SECONDS must be between 60 and 2592000');
  }

  const proxySecret = env.INTERNAL_PROXY_SECRET?.trim() || undefined;
  if (proxySecret && proxySecret.length < 32)
    throw new AuthEnvError('INTERNAL_PROXY_SECRET must be at least 32 characters');
  if (proxySecret && production && /dev-only|change-me/i.test(proxySecret))
    throw new AuthEnvError('INTERNAL_PROXY_SECRET still has its development value');
  const hopsRaw = env.TRUSTED_PROXY_HOPS?.trim();
  const trustedProxyHops = hopsRaw ? Number(hopsRaw) : 0;
  if (!Number.isInteger(trustedProxyHops) || trustedProxyHops < 0 || trustedProxyHops > 5)
    throw new AuthEnvError('TRUSTED_PROXY_HOPS must be an integer between 0 and 5');

  const appOrigin = appUrl.origin;
  const basePath = (env.API_BASE_PATH?.trim() || '/api/v1').replace(/\/+$/, '');
  if (!/^\/[A-Za-z0-9._~/-]*$/.test(basePath))
    throw new AuthEnvError('API_BASE_PATH must be an absolute URL path such as /api/v1');
  const apiBase = `${apiUrl.origin}${basePath}`;
  return {
    appOrigin,
    apiBaseUrl: apiBase,
    // Compared literally against the `iss` claim: keep exactly what was configured.
    issuer: issuerRaw,
    clientId: required(env, 'OIDC_CLIENT_ID'),
    // Full strength for a real identity provider; the one on this very machine (http) has its development secret.
    clientSecret: requireSecret('OIDC_CLIENT_SECRET', env.OIDC_CLIENT_SECRET, {
      production: production && issuer.protocol === 'https:',
      error: AuthEnvError,
    }),
    redirectUri: env.OIDC_REDIRECT_URI?.trim() || `${appOrigin}/auth/callback`,
    postLogoutRedirectUri: env.OIDC_POST_LOGOUT_REDIRECT_URI?.trim() || `${appOrigin}/login`,
    sessionSecret,
    sessionTtlSeconds: ttl,
    secureCookies: production || appUrl.protocol === 'https:',
    internalProxySecret: proxySecret,
    trustedProxyHops,
  };
}

/** Same as {@link readAuthEnv} but returns `undefined` instead of throwing (used to decide between real and mock identity in dev). */
export function tryReadAuthEnv(env: NodeJS.ProcessEnv = process.env): WebAuthEnv | undefined {
  try {
    return readAuthEnv(env);
  } catch (error) {
    if (error instanceof AuthEnvError) return undefined;
    throw error;
  }
}
