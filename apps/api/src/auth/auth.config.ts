import { issuerTransportAllowedInProduction } from '@plan/auth';

/** Injection token for {@link AuthConfig}. */
export const AUTH_CONFIG = Symbol.for('plan:auth-config');

export interface AuthConfig {
  /** Exact `iss` of access tokens; discovery runs against it. */
  issuer: string;
  /** Required `aud` of access tokens (the API's client id in Keycloak). */
  audience: string;
  /** Allowed clock skew for exp/nbf. */
  clockToleranceSeconds: number;
}

export class AuthConfigError extends Error {
  override readonly name = 'AuthConfigError';
}

/**
 * Reads the identity configuration. The API refuses to start without it: a
 * missing issuer or audience must never degrade into "accept any token".
 */
export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const issuer = env.OIDC_ISSUER?.trim();
  const audience = env.OIDC_AUDIENCE?.trim();
  if (!issuer) throw new AuthConfigError('OIDC_ISSUER is required');
  if (!audience) throw new AuthConfigError('OIDC_AUDIENCE is required');

  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    throw new AuthConfigError('OIDC_ISSUER must be an absolute URL');
  }
  if (env.NODE_ENV === 'production' && !issuerTransportAllowedInProduction(url)) {
    throw new AuthConfigError(
      'OIDC_ISSUER must use https in production (http is only allowed on localhost)',
    );
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new AuthConfigError('OIDC_ISSUER must be an http(s) URL');
  }

  const skew =
    env.OIDC_CLOCK_TOLERANCE_SECONDS === undefined ? 5 : Number(env.OIDC_CLOCK_TOLERANCE_SECONDS);
  if (!Number.isFinite(skew) || skew < 0 || skew > 60) {
    throw new AuthConfigError('OIDC_CLOCK_TOLERANCE_SECONDS must be between 0 and 60');
  }
  return { issuer, audience, clockToleranceSeconds: skew };
}
