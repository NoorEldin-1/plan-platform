import { isIP } from 'node:net';

/** Rate-limit key of an address: IPv4 as is, IPv6 by its /64 prefix (one client usually holds a whole /64). */
export function rateLimitAddress(address: string): string {
  if (isIP(address) !== 6) return address;
  const lower = address.toLowerCase();
  const [head = '', tail = ''] = lower.split('::');
  const left = head ? head.split(':') : [];
  const right = lower.includes('::') && tail ? tail.split(':') : [];
  const groups = lower.includes('::')
    ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
    : left;
  const prefix = groups
    .slice(0, 4)
    .map((g) => (g.includes('.') ? g : parseInt(g || '0', 16).toString(16)));
  return `${prefix.join(':')}::/64`;
}
