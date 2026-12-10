export const packageName = '@plan/auth' as const;

export {
  ALLOWED_ALGORITHMS,
  createJwtVerifier,
  TokenVerificationError,
  type JwtVerifier,
  type JwtVerifierOptions,
  type TokenErrorCode,
  type VerifiedIdentity,
} from './verifier.js';
export {
  createDiscovery,
  discoveryUrl,
  OidcDiscoveryError,
  type Discovery,
  type DiscoveryOptions,
  type OidcProviderMetadata,
} from './discovery.js';
export {
  createOidcClient,
  OidcClientError,
  type AuthorizationRequest,
  type OidcClient,
  type OidcClientErrorCode,
  type OidcClientOptions,
  type TokenSet,
} from './oidc-client.js';
export {
  createCsrfToken,
  createSessionCodec,
  verifyCsrfToken,
  type SessionCodec,
  type SessionCodecOptions,
} from './session.js';
export { isLoopbackHost, issuerTransportAllowedInProduction } from './issuer-transport.js';
