import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  exportJWK,
  generateKeyPair,
  SignJWT,
  type CryptoKey,
  type JWK,
  type JWTPayload,
} from 'jose';

export const DEFAULT_AUDIENCE = 'plan-api';

export type MintAlg = 'RS256' | 'none' | 'HS256';

export type MintClaims = JWTPayload & { sub: string; email: string };

export interface MintOptions {
  /** Seconds from now (negative = already expired) or a jose time string like '5m'. Default '5m'. */
  expiresIn?: number | string;
  /** Default: the issuer's audience ('plan-api'). */
  audience?: string | string[];
  /** Default: the issuer's URL. */
  issuer?: string;
  /**
   * Default RS256. 'none' yields an unsigned token; 'HS256' a token HMAC-signed
   * with a random secret. Both must be rejected by a correct verifier.
   */
  alg?: MintAlg;
  /** Header kid. Default: the advertised key's kid. */
  kid?: string;
  /** Sign with a different RSA key than the one in the JWKS (bad signature). */
  signWithOtherKey?: boolean;
  /** Seconds from now for `nbf` (positive = not yet valid). */
  notBefore?: number;
}

export interface TestIssuerOptions {
  /** Value of `iss` and of the discovery `issuer`. Default: http://127.0.0.1:<port>. */
  issuer?: string;
  audience?: string;
  /** Listen port. Default 0 (random). */
  port?: number;
}

export interface TestIssuer {
  issuer: string;
  audience: string;
  jwksUri: string;
  kid: string;
  /** Public JWKS as served. */
  jwks: { keys: JWK[] };
  mint(claims: MintClaims, options?: MintOptions): Promise<string>;
  /** Valid signature and claims but already expired. */
  mintExpired(claims: MintClaims): Promise<string>;
  mintWrongAudience(claims: MintClaims): Promise<string>;
  mintWrongIssuer(claims: MintClaims): Promise<string>;
  /** Valid structure, signed by a key that is not in the JWKS. */
  mintBadSignature(claims: MintClaims): Promise<string>;
  /** Unsigned (`alg: none`) token. */
  mintAlgNone(claims: MintClaims): Promise<string>;
  mintNotYetValid(claims: MintClaims): Promise<string>;
  close(): Promise<void>;
}

const b64url = (input: string | Buffer): string => Buffer.from(input).toString('base64url');

/**
 * Local OIDC provider for tests: serves /.well-known/openid-configuration and a
 * JWKS (RS256) over HTTP and mints tokens. Verifies with
 * `createRemoteJWKSet(new URL(jwksUri))` or via discovery from `issuer`
 * with OIDC_AUDIENCE = 'plan-api'.
 */
export async function createTestIssuer(options: TestIssuerOptions = {}): Promise<TestIssuer> {
  const audience = options.audience ?? DEFAULT_AUDIENCE;
  const kid = `test-key-${randomBytes(4).toString('hex')}`;
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const other = await generateKeyPair('RS256');
  const publicJwk: JWK = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' };
  const jwks = { keys: [publicJwk] };

  let issuer = options.issuer ?? '';
  let jwksUri = '';

  const server: Server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (path === '/.well-known/openid-configuration') {
      send(200, {
        issuer,
        jwks_uri: jwksUri,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
      });
    } else if (path === '/jwks' || path === '/.well-known/jwks.json') {
      send(200, jwks);
    } else {
      send(404, { error: 'not_found' });
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  issuer = options.issuer ?? origin;
  jwksUri = `${origin}/jwks`;

  async function mint(given: MintClaims, opts: MintOptions = {}): Promise<string> {
    // Like the real provider: every token names its session. `sid: undefined` leaves it out.
    const claims = { sid: `session-${given.sub}`, ...given };
    const alg = opts.alg ?? 'RS256';
    const iss = opts.issuer ?? issuer;
    const aud = opts.audience ?? audience;
    const headerKid = opts.kid ?? kid;
    const now = Math.floor(Date.now() / 1000);
    const expiresIn = opts.expiresIn ?? '5m';
    const exp = typeof expiresIn === 'number' ? now + expiresIn : undefined;

    if (alg === 'none' || alg === 'HS256') {
      const payload: JWTPayload = {
        iat: now,
        iss,
        aud,
        exp: exp ?? now + 300,
        ...(opts.notBefore !== undefined ? { nbf: now + opts.notBefore } : {}),
        ...claims,
      };
      const signingInput = `${b64url(JSON.stringify({ alg, typ: 'JWT', kid: headerKid }))}.${b64url(JSON.stringify(payload))}`;
      if (alg === 'none') return `${signingInput}.`;
      return `${signingInput}.${createHmac('sha256', randomBytes(32)).update(signingInput).digest('base64url')}`;
    }

    const key: CryptoKey = opts.signWithOtherKey ? other.privateKey : privateKey;
    const jwt = new SignJWT({ ...claims })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: headerKid })
      .setIssuedAt(now)
      .setIssuer(iss)
      .setAudience(aud)
      .setExpirationTime(exp ?? (expiresIn as string));
    if (opts.notBefore !== undefined) jwt.setNotBefore(now + opts.notBefore);
    return jwt.sign(key);
  }

  return {
    issuer,
    audience,
    jwksUri,
    kid,
    jwks,
    mint,
    mintExpired: (c) => mint(c, { expiresIn: -3600 }),
    mintWrongAudience: (c) => mint(c, { audience: 'some-other-api' }),
    mintWrongIssuer: (c) => mint(c, { issuer: 'http://evil.test' }),
    mintBadSignature: (c) => mint(c, { signWithOtherKey: true }),
    mintAlgNone: (c) => mint(c, { alg: 'none' }),
    mintNotYetValid: (c) => mint(c, { notBefore: 3600, expiresIn: 7200 }),
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
