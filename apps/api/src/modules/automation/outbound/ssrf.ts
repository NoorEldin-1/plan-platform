import { isIP } from 'node:net';

/**
 * SSRF guard for outbound automation requests. A destination must resolve ONLY to public unicast addresses: loopback,
 * private, carrier-grade NAT, link-local (incl. the cloud metadata address 169.254.169.254), multicast, reserved,
 * documentation and unique-local ranges are refused, and IPv4 embedded in IPv6 (mapped, NAT64) is checked as IPv4.
 * The vetted address is then the one connected to (no second lookup, so DNS rebinding cannot swap it).
 */

const V4_BLOCKED: readonly [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

const BLOCKED_HOSTNAMES = [
  /^localhost$/i,
  /\.localhost$/i,
  /^metadata\.google\.internal$/i,
  /\.internal$/i,
];

function v4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
}

function inV4(ip: string, base: string, bits: number): boolean {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (v4ToInt(ip) & mask) === (v4ToInt(base) & mask);
}

function isBlockedV4(ip: string): boolean {
  return V4_BLOCKED.some(([base, bits]) => inV4(ip, base, bits));
}

/** Expands an IPv6 literal into 8 16-bit groups (handles `::` and a trailing dotted IPv4). */
function v6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  const lastColon = s.lastIndexOf(':');
  const last = s.slice(lastColon + 1);
  if (last.includes('.')) {
    if (isIP(last) !== 4) return null;
    const n = v4ToInt(last);
    s = `${s.slice(0, lastColon + 1)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const parts = s.split('::');
  if (parts.length > 2) return null;
  const parse = (part: string): number[] =>
    part === ''
      ? []
      : part.split(':').map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  const h = parse(parts[0] ?? '');
  const r = parts.length === 2 ? parse(parts[1] ?? '') : [];
  const fill = 8 - h.length - r.length;
  if (parts.length === 1 && fill !== 0) return null;
  if (fill < 0) return null;
  const groups = [...h, ...Array<number>(parts.length === 2 ? fill : 0).fill(0), ...r];
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff)
    ? groups
    : null;
}

function isBlockedV6(ip: string): boolean {
  const g = v6Groups(ip);
  if (!g) return true;
  const [a = 0, b = 0] = g;
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  const embedded = (hi: number, lo: number): string =>
    [hi >>> 8, hi & 0xff, lo >>> 8, lo & 0xff].join('.');
  // ::ffff:a.b.c.d (mapped) and ::a.b.c.d (compatible)
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0))
    return isBlockedV4(embedded(g[6]!, g[7]!));
  // 64:ff9b::/96 NAT64
  if (a === 0x64 && b === 0xff9b && g.slice(2, 6).every((x) => x === 0))
    return isBlockedV4(embedded(g[6]!, g[7]!));
  if (a === 0x64 && b === 0xff9b && g[2] === 1) return true; // 64:ff9b:1::/48 local-use NAT64 (RFC 8215)
  if ((a & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local (incl. fd00:ec2::254)
  if ((a & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((a & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  if ((a & 0xff00) === 0xff00) return true; // multicast
  if (a === 0x2001 && b === 0x0db8) return true; // documentation
  if (a === 0x2001 && b < 0x200) return true; // 2001::/23 special purpose (Teredo, ORCHID, ...)
  if (a === 0x2002) return true; // 6to4 (embeds arbitrary IPv4)
  return false;
}

/** True for any address an automation must never connect to. Non-IP input is blocked. */
export function isBlockedAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return isBlockedV4(ip);
  if (kind === 6) return isBlockedV6(ip);
  return true;
}

export function isBlockedHostname(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return BLOCKED_HOSTNAMES.some((re) => re.test(h));
}

export class DestinationBlockedError extends Error {
  override readonly name = 'DestinationBlockedError';
}

export type Lookup = (hostname: string) => Promise<{ address: string; family: number }[]>;

/**
 * Resolves `hostname` and returns ONE vetted address. Every resolved address must be public (a name that resolves to
 * a public and a private address is refused as a whole). `allowPrivate` exists only for local test doubles and is
 * refused in production by the configuration loader.
 */
export async function resolveSafeAddress(
  hostname: string,
  lookup: Lookup,
  allowPrivate = false,
): Promise<{ address: string; family: 4 | 6 }> {
  const bare = hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate && isBlockedHostname(bare)) throw new DestinationBlockedError('blocked host');
  const literal = isIP(bare);
  const addresses = literal
    ? [{ address: bare, family: literal }]
    : await lookup(bare).catch(() => {
        throw new DestinationBlockedError('destination does not resolve');
      });
  if (addresses.length === 0) throw new DestinationBlockedError('destination does not resolve');
  if (!allowPrivate && addresses.some((a) => isBlockedAddress(a.address)))
    throw new DestinationBlockedError('destination resolves to a non-public address');
  const first = addresses[0]!;
  return { address: first.address, family: first.family === 6 ? 6 : 4 };
}
