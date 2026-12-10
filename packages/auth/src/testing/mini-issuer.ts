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

/**
 * Minimal local OIDC provider used only by this package's own tests (the shared
 * kit lives in @plan/testing). Serves discovery + JWKS over HTTP and mints tokens.
 */
export interface MiniIssuer {
  issuer: string;
  audience: string;
  kid: string;
  /** Number of times the JWKS endpoint was requested. */
  jwksRequests: () => number;
  /** Replaces the served key set (simulates rotation). Returns the new kid. */
  rotateKey: () => Promise<string>;
  /** Overrides fields of the discovery document (null deletes the field). */
  setDiscovery: (patch: Record<string, unknown>) => void;
  /** Makes the discovery and JWKS endpoints fail with this status (undefined = healthy). */
  failWith: (status: number | undefined) => void;
  /** Installs the handler behind POST /token (form params in, JSON body out). */
  onToken: (handler: TokenHandler) => void;
  /** Form posts received by /token, oldest first. */
  tokenRequests: () => { params: URLSearchParams; authorization: string | undefined }[];
  mint: (claims?: JWTPayload, opts?: MintOptions) => Promise<string>;
  close: () => Promise<void>;
}

export type TokenHandler = (
  params: URLSearchParams,
  authorization: string | undefined,
) => { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>;

export interface MintOptions {
  alg?: 'RS256' | 'ES256';
  iss?: string;
  aud?: string | string[];
  /** Seconds relative to now. Use `null` to omit the claim. */
  exp?: number | null;
  nbf?: number;
  sub?: string | null;
  kid?: string | null;
  /** Sign with a key that is not published. */
  unpublishedKey?: boolean;
}

interface KeyMaterial {
  kid: string;
  privateKey: CryptoKey;
  jwk: JWK;
}

let counter = 0;
async function makeKey(alg: 'RS256' | 'ES256'): Promise<KeyMaterial> {
  const { publicKey, privateKey } = await generateKeyPair(alg, { extractable: true });
  const kid = `mini-${alg}-${++counter}`;
  return { kid, privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg, use: 'sig' } };
}

const b64 = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url');

export async function createMiniIssuer(audience = 'plan-api'): Promise<MiniIssuer> {
  let rs = await makeKey('RS256');
  const es = await makeKey('ES256');
  const rogue = await makeKey('RS256');
  let jwksCount = 0;
  let failStatus: number | undefined;
  let discoveryPatch: Record<string, unknown> = {};
  let issuer = '';
  let tokenHandler: TokenHandler = () => ({ status: 400, body: { error: 'invalid_grant' } });
  const tokenLog: { params: URLSearchParams; authorization: string | undefined }[] = [];

  const server: Server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (failStatus !== undefined) return send(failStatus, { error: 'down' });
    if (path === '/token' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const params = new URLSearchParams(raw);
        const authorization = req.headers.authorization;
        tokenLog.push({ params, authorization });
        void Promise.resolve(tokenHandler(params, authorization)).then((r) =>
          send(r.status ?? 200, r.body),
        );
      });
      return;
    }
    if (path === '/.well-known/openid-configuration') {
      const doc: Record<string, unknown> = {
        issuer,
        jwks_uri: `${issuer}/jwks`,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        ...discoveryPatch,
      };
      for (const [k, v] of Object.entries(doc)) if (v === null) delete doc[k];
      return send(200, doc);
    }
    if (path === '/jwks') {
      jwksCount += 1;
      return send(200, { keys: [rs.jwk, es.jwk] });
    }
    return send(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    issuer,
    audience,
    get kid() {
      return rs.kid;
    },
    jwksRequests: () => jwksCount,
    onToken: (handler) => {
      tokenHandler = handler;
    },
    tokenRequests: () => tokenLog,
    rotateKey: async () => {
      rs = await makeKey('RS256');
      return rs.kid;
    },
    setDiscovery: (patch) => {
      discoveryPatch = patch;
    },
    failWith: (status) => {
      failStatus = status;
    },
    async mint(claims = {}, opts = {}) {
      const alg = opts.alg ?? 'RS256';
      const key = opts.unpublishedKey ? rogue : alg === 'ES256' ? es : rs;
      const now = Math.floor(Date.now() / 1000);
      const payload: JWTPayload = { email: 'user@example.test', ...claims };
      if (opts.sub !== null) payload.sub = opts.sub ?? 'subject-1';
      const jwt = new SignJWT(payload)
        .setProtectedHeader({ alg, ...(opts.kid === null ? {} : { kid: opts.kid ?? key.kid }) })
        .setIssuer(opts.iss ?? issuer)
        .setAudience(opts.aud ?? audience)
        .setIssuedAt(now);
      if (opts.exp !== null) jwt.setExpirationTime(now + (opts.exp ?? 300));
      if (opts.nbf !== undefined) jwt.setNotBefore(now + opts.nbf);
      return jwt.sign(key.privateKey);
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** Builds an unsigned (`alg: none`) compact token. */
export function unsignedToken(payload: Record<string, unknown>): string {
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64(payload)}.`;
}

/** Builds an HS256 token signed with an arbitrary secret (algorithm-confusion probe). */
export async function hmacToken(
  payload: JWTPayload,
  secret: string,
  kid?: string,
): Promise<string> {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256', ...(kid ? { kid } : {}) })
    .sign(new TextEncoder().encode(secret));
}
