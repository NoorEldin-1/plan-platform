import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { Global, Module } from '@nestjs/common';

/** Injection token of the {@link ClientIpResolver}. */
export const CLIENT_IP_RESOLVER = Symbol.for('plan:client-ip-resolver');

/** Header carrying the shared secret that proves a request comes from our own web server. */
export const PROXY_SECRET_HEADER = 'x-internal-proxy-secret';
/** Header carrying the address of the visitor on whose behalf the web server calls the API. */
export const CLIENT_IP_HEADER = 'x-plan-client-ip';

const MIN_SECRET_LENGTH = 32;

interface RequestLike {
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string | undefined } | undefined;
}

const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest();

/** `::ffff:203.0.113.7` (an IPv4 client seen through a dual-stack socket) is the same client as `203.0.113.7`. */
function normalize(address: string): string {
  const lower = address.toLowerCase();
  return lower.startsWith('::ffff:') && isIP(lower.slice(7)) === 4 ? lower.slice(7) : lower;
}

const single = (value: string | string[] | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined; // a repeated header arrives as an array: never trusted

/**
 * Decides which address a request is attributed to (rate limiting, abuse control).
 *
 * The web server calls the API on behalf of every visitor, so the socket address of those calls is always the
 * web server's. It therefore forwards the visitor's address in `x-plan-client-ip`. That header is honoured ONLY
 * when the same request also carries `x-internal-proxy-secret` equal to the configured `INTERNAL_PROXY_SECRET`
 * (compared in constant time). Anyone else, including a browser that sets the header itself, is attributed to
 * the socket address. With no secret configured nothing is ever trusted.
 */
export class ClientIpResolver {
  private readonly secretDigest: Buffer | null;

  constructor(secret?: string) {
    const trimmed = secret?.trim();
    if (trimmed && trimmed.length < MIN_SECRET_LENGTH) {
      throw new Error(`INTERNAL_PROXY_SECRET must be at least ${MIN_SECRET_LENGTH} characters`);
    }
    this.secretDigest = trimmed ? sha256(trimmed) : null;
  }

  /** True when the request proves it comes from our web server. */
  isInternal(req: RequestLike): boolean {
    if (!this.secretDigest) return false;
    const presented = single(req.headers?.[PROXY_SECRET_HEADER]);
    return presented !== undefined && timingSafeEqual(sha256(presented), this.secretDigest);
  }

  /** {@link resolve}, keyed for rate limiting ({@link rateLimitAddress}). */
  rateKey(req: RequestLike): string {
    return rateLimitAddress(this.resolve(req));
  }

  resolve(req: RequestLike): string {
    if (this.isInternal(req)) {
      const forwarded = single(req.headers?.[CLIENT_IP_HEADER])?.trim();
      if (forwarded && isIP(forwarded) !== 0) return normalize(forwarded);
    }
    const socket = req.socket?.remoteAddress;
    return socket ? normalize(socket) : 'unknown';
  }
}

/**
 * The key an address is rate-limited under (review M-1): IPv4 as is, IPv6 by its /64 prefix, because one client
 * (one home or one cloud host) usually holds a whole /64 and could otherwise rotate into fresh buckets.
 */
export function rateLimitAddress(address: string): string {
  if (isIP(address) !== 6) return address;
  const [head = '', tail = ''] = address.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = address.includes('::') && tail ? tail.split(':') : [];
  // An embedded IPv4 tail (`::ffff:1.2.3.4`, `64:ff9b::1.2.3.4`) is two groups; only the first four groups matter.
  const groups = address.includes('::')
    ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
    : left;
  const prefix = groups
    .slice(0, 4)
    .map((g) => (g.includes('.') ? g : parseInt(g || '0', 16).toString(16)));
  return `${prefix.join(':')}::/64`;
}

/** Reads `INTERNAL_PROXY_SECRET` (empty or unset: forwarding disabled). Fails fast on a short secret. */
export function loadClientIpResolver(
  env: Record<string, string | undefined> = process.env,
): ClientIpResolver {
  return new ClientIpResolver(env.INTERNAL_PROXY_SECRET);
}

@Global()
@Module({
  providers: [
    { provide: CLIENT_IP_RESOLVER, useFactory: (): ClientIpResolver => loadClientIpResolver() },
  ],
  exports: [CLIENT_IP_RESOLVER],
})
export class ClientIpModule {}
