/** OpenID Connect discovery (RFC 8414 / OIDC Discovery 1.0) with caching and issuer pinning. */

export interface OidcProviderMetadata {
  issuer: string;
  jwks_uri: string;
  authorization_endpoint?: string;
  token_endpoint?: string;
  end_session_endpoint?: string;
  userinfo_endpoint?: string;
  [key: string]: unknown;
}

export class OidcDiscoveryError extends Error {
  override readonly name = 'OidcDiscoveryError';
}

export interface DiscoveryOptions {
  /** Exact issuer identifier; the document must advertise the very same value. */
  issuer: string;
  /** How long a successful document is reused. Default 10 minutes. */
  ttlMs?: number;
  /** Per-request timeout. Default 5 seconds. */
  timeoutMs?: number;
}

export interface Discovery {
  get(): Promise<OidcProviderMetadata>;
}

const DEFAULT_TTL_MS = 10 * 60_000;
const DEFAULT_TIMEOUT_MS = 5_000;

export function discoveryUrl(issuer: string): string {
  return `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Fetches `<issuer>/.well-known/openid-configuration`. The document's `issuer`
 * must equal the configured one exactly (mix-up / spoofed-discovery protection).
 * Failures are never cached, so a provider outage heals itself.
 */
export function createDiscovery(options: DiscoveryOptions): Discovery {
  const { issuer } = options;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let cached: { doc: OidcProviderMetadata; expires: number } | undefined;
  let inflight: Promise<OidcProviderMetadata> | undefined;

  async function load(): Promise<OidcProviderMetadata> {
    let res: Response;
    try {
      res = await fetch(discoveryUrl(issuer), {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch (cause) {
      throw new OidcDiscoveryError('OIDC discovery request failed', { cause });
    }
    if (!res.ok) throw new OidcDiscoveryError(`OIDC discovery returned HTTP ${res.status}`);
    let doc: unknown;
    try {
      doc = await res.json();
    } catch (cause) {
      throw new OidcDiscoveryError('OIDC discovery returned invalid JSON', { cause });
    }
    if (typeof doc !== 'object' || doc === null)
      throw new OidcDiscoveryError('OIDC discovery document is not an object');
    const meta = doc as Record<string, unknown>;
    if (meta.issuer !== issuer)
      throw new OidcDiscoveryError('OIDC discovery issuer does not match the configured issuer');
    if (!isHttpUrl(meta.jwks_uri))
      throw new OidcDiscoveryError('OIDC discovery document has no valid jwks_uri');
    for (const key of [
      'authorization_endpoint',
      'token_endpoint',
      'end_session_endpoint',
      'userinfo_endpoint',
    ]) {
      if (meta[key] !== undefined && !isHttpUrl(meta[key])) {
        throw new OidcDiscoveryError(`OIDC discovery ${key} is not a valid URL`);
      }
    }
    return meta as OidcProviderMetadata;
  }

  return {
    async get() {
      if (cached && cached.expires > Date.now()) return cached.doc;
      inflight ??= load()
        .then((doc) => {
          cached = { doc, expires: Date.now() + ttlMs };
          return doc;
        })
        .finally(() => {
          inflight = undefined;
        });
      return inflight;
    },
  };
}
