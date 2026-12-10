import { isIP } from 'node:net';

/** Header proving to the API that a request comes from this web server (value: INTERNAL_PROXY_SECRET). */
export const PROXY_SECRET_HEADER = 'x-internal-proxy-secret';
/** Header carrying the visitor's address to the API (honoured there only together with the secret). */
export const CLIENT_IP_HEADER = 'x-plan-client-ip';

export interface ForwardEnv {
  /** Shared secret with the API; empty disables forwarding. */
  internalProxySecret: string | undefined;
  /** How many reverse proxies we run behind (each appends the address it saw to `x-forwarded-for`). 0 = none. */
  trustedProxyHops: number;
}

/**
 * The visitor's address according to `x-forwarded-for`, trusting only what OUR proxies wrote.
 *
 * Every proxy appends the address of the peer it received the request from, so the left side of the header is
 * whatever the client claimed and only the last `hops` entries are ours: with N trusted proxies the address
 * the outermost one saw is the Nth entry from the right. Fewer entries than `hops` means the request did not
 * come through the proxies we expect, so nothing is trusted. With `hops` = 0 the header is never read (a web
 * server exposed directly cannot tell a real header from a forged one).
 */
export function clientIpFromForwardedFor(
  forwardedFor: string | null | undefined,
  hops: number,
): string | undefined {
  if (!forwardedFor || !Number.isInteger(hops) || hops < 1) return undefined;
  const entries = forwardedFor.split(',').map((entry) => entry.trim());
  const picked = entries[entries.length - hops];
  return picked && isIP(picked) !== 0 ? picked : undefined;
}

/**
 * Headers added to every server-to-API call so the API can attribute the request to the real visitor (rate
 * limiting). Empty unless a secret is configured AND a trustworthy address is known: the secret is never sent
 * without the address it vouches for.
 */
export function buildForwardHeaders(
  env: ForwardEnv,
  incoming: { get(name: string): string | null },
): Record<string, string> {
  if (!env.internalProxySecret) return {};
  const ip = clientIpFromForwardedFor(incoming.get('x-forwarded-for'), env.trustedProxyHops);
  return ip ? { [PROXY_SECRET_HEADER]: env.internalProxySecret, [CLIENT_IP_HEADER]: ip } : {};
}
