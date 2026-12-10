import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload } from 'jose';
import { createDiscovery, OidcDiscoveryError } from './discovery.js';

/** Signature algorithms we accept. Symmetric algorithms and `none` are never acceptable for bearer tokens. */
export const ALLOWED_ALGORITHMS = ['RS256', 'ES256'] as const;

/** Tokens larger than this are rejected before any parsing (cheap DoS guard). Keycloak tokens are ~1-2 KB. */
const MAX_TOKEN_LENGTH = 16 * 1024;

export type TokenErrorCode =
  | 'malformed'
  | 'expired'
  | 'not_yet_valid'
  | 'invalid_signature'
  | 'invalid_algorithm'
  | 'invalid_issuer'
  | 'invalid_audience'
  | 'missing_claim'
  | 'unknown_key'
  /** The identity provider could not be reached or answered nonsense. Fail closed; callers map this to 503. */
  | 'provider_unavailable';

export class TokenVerificationError extends Error {
  override readonly name = 'TokenVerificationError';
  constructor(
    readonly code: TokenErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/** The authenticated identity extracted from a verified access token. */
export interface VerifiedIdentity {
  issuer: string;
  subject: string;
  /** As claimed by the IdP; only trust it for account linking when `emailVerified` is true. */
  email?: string;
  emailVerified: boolean;
  name?: string;
  claims: JWTPayload;
}

export interface JwtVerifierOptions {
  /** Exact `iss` value. Discovery runs at `<issuer>/.well-known/openid-configuration`. */
  issuer: string;
  /** Required `aud` value(s); the token must contain at least one. */
  audience: string | readonly string[];
  /** Allowed clock skew for exp/nbf. Default 5 seconds. */
  clockToleranceSeconds?: number;
  /** Discovery cache lifetime. Default 10 minutes. */
  discoveryTtlMs?: number;
  /** HTTP timeout for discovery and JWKS requests. Default 5 seconds. */
  httpTimeoutMs?: number;
  /** Minimum time between JWKS refetches triggered by unknown key ids. Default 30 seconds. */
  jwksCooldownMs?: number;
}

export interface JwtVerifier {
  /** Verifies a compact JWS access token. Throws `TokenVerificationError`; never returns an unverified identity. */
  verify(token: string): Promise<VerifiedIdentity>;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function stringClaim(value: unknown): string | undefined {
  return nonEmptyString(value) ? value : undefined;
}

function displayName(claims: JWTPayload): string | undefined {
  const name = stringClaim(claims.name);
  if (name) return name;
  const parts = [stringClaim(claims.given_name), stringClaim(claims.family_name)].filter(Boolean);
  if (parts.length > 0) return parts.join(' ');
  return stringClaim(claims.preferred_username);
}

function classify(error: unknown): TokenVerificationError {
  if (error instanceof TokenVerificationError) return error;
  if (error instanceof OidcDiscoveryError) {
    return new TokenVerificationError(
      'provider_unavailable',
      'Identity provider discovery failed',
      { cause: error },
    );
  }
  if (error instanceof errors.JWTExpired)
    return new TokenVerificationError('expired', 'Token has expired', { cause: error });
  if (error instanceof errors.JWTClaimValidationFailed) {
    switch (error.claim) {
      case 'nbf':
        return new TokenVerificationError('not_yet_valid', 'Token is not valid yet', {
          cause: error,
        });
      case 'iss':
        return new TokenVerificationError('invalid_issuer', 'Token issuer is not accepted', {
          cause: error,
        });
      case 'aud':
        return new TokenVerificationError('invalid_audience', 'Token audience is not accepted', {
          cause: error,
        });
      default:
        return new TokenVerificationError(
          'missing_claim',
          `Token claim "${error.claim}" is invalid`,
          { cause: error },
        );
    }
  }
  if (error instanceof errors.JOSEAlgNotAllowed) {
    return new TokenVerificationError('invalid_algorithm', 'Token algorithm is not allowed', {
      cause: error,
    });
  }
  if (error instanceof errors.JWSSignatureVerificationFailed) {
    return new TokenVerificationError('invalid_signature', 'Token signature is invalid', {
      cause: error,
    });
  }
  if (error instanceof errors.JWKSNoMatchingKey) {
    return new TokenVerificationError('unknown_key', 'No signing key matches the token', {
      cause: error,
    });
  }
  if (error instanceof errors.JWKSMultipleMatchingKeys) {
    return new TokenVerificationError('invalid_signature', 'Ambiguous signing key for the token', {
      cause: error,
    });
  }
  if (error instanceof errors.JWKSTimeout) {
    return new TokenVerificationError(
      'provider_unavailable',
      'Identity provider key set request timed out',
      { cause: error },
    );
  }
  if (error instanceof errors.JWKSInvalid) {
    return new TokenVerificationError(
      'provider_unavailable',
      'Identity provider key set is invalid',
      { cause: error },
    );
  }
  if (error instanceof errors.JWSInvalid || error instanceof errors.JWTInvalid) {
    return new TokenVerificationError('malformed', 'Token is malformed', { cause: error });
  }
  if (error instanceof errors.JOSEError) {
    // Remaining JOSE errors are either transport failures while fetching the JWKS
    // (generic "Expected 200 OK ...") or structural problems; keep them distinct.
    return error.code === 'ERR_JOSE_GENERIC'
      ? new TokenVerificationError(
          'provider_unavailable',
          'Identity provider key set request failed',
          { cause: error },
        )
      : new TokenVerificationError('malformed', 'Token could not be verified', { cause: error });
  }
  // fetch() network failures surface as TypeError / AbortError / DOMException.
  return new TokenVerificationError('provider_unavailable', 'Identity provider request failed', {
    cause: error,
  });
}

/**
 * Creates a verifier for access tokens issued by one OIDC provider. Everything is
 * derived from discovery (`jwks_uri`), keys are cached and refetched on rotation.
 *
 * Checks, in order: size, signature (RS256/ES256 only), `iss` (exact), `aud`
 * (contains one of the configured values), `exp` (required) and `nbf` (with small
 * skew), `sub` (required, non-empty).
 */
export function createJwtVerifier(options: JwtVerifierOptions): JwtVerifier {
  const { issuer } = options;
  const audience =
    typeof options.audience === 'string' ? [options.audience] : [...options.audience];
  if (!nonEmptyString(issuer)) throw new Error('createJwtVerifier: issuer is required');
  if (audience.length === 0 || !audience.every(nonEmptyString)) {
    throw new Error('createJwtVerifier: at least one non-empty audience is required');
  }
  const timeoutMs = options.httpTimeoutMs ?? 5_000;
  const discovery = createDiscovery({
    issuer,
    ...(options.discoveryTtlMs !== undefined ? { ttlMs: options.discoveryTtlMs } : {}),
    timeoutMs,
  });

  let jwks: { uri: string; resolve: ReturnType<typeof createRemoteJWKSet> } | undefined;
  async function keySet(): Promise<ReturnType<typeof createRemoteJWKSet>> {
    const { jwks_uri } = await discovery.get();
    if (jwks?.uri !== jwks_uri) {
      jwks = {
        uri: jwks_uri,
        resolve: createRemoteJWKSet(new URL(jwks_uri), {
          timeoutDuration: timeoutMs,
          cooldownDuration: options.jwksCooldownMs ?? 30_000,
        }),
      };
    }
    return jwks.resolve;
  }

  return {
    async verify(token) {
      if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
        throw new TokenVerificationError('malformed', 'Token is missing or malformed');
      }
      try {
        const resolveKey = await keySet();
        const { payload } = await jwtVerify(token, resolveKey, {
          issuer,
          audience,
          algorithms: [...ALLOWED_ALGORITHMS],
          clockTolerance: options.clockToleranceSeconds ?? 5,
          requiredClaims: ['exp', 'sub'],
        });
        if (!nonEmptyString(payload.sub))
          throw new TokenVerificationError('missing_claim', 'Token has no subject');
        const email = stringClaim(payload.email);
        const name = displayName(payload);
        return {
          issuer,
          subject: payload.sub,
          ...(email ? { email } : {}),
          emailVerified: payload.email_verified === true,
          ...(name ? { name } : {}),
          claims: payload,
        };
      } catch (error) {
        throw classify(error);
      }
    },
  };
}
