import { describe, expect, it } from 'vitest';
import {
  buildForwardHeaders,
  CLIENT_IP_HEADER,
  clientIpFromForwardedFor,
  PROXY_SECRET_HEADER,
} from './forward';

const SECRET = 'internal-proxy-secret-0123456789-abcdef';
const headers = (xff?: string) => ({
  get: (n: string) => (n === 'x-forwarded-for' ? (xff ?? null) : null),
});

describe('clientIpFromForwardedFor', () => {
  it('takes the entry our own proxy appended, counting from the right', () => {
    expect(clientIpFromForwardedFor('203.0.113.9', 1)).toBe('203.0.113.9');
    expect(clientIpFromForwardedFor('198.51.100.7, 203.0.113.9', 1)).toBe('203.0.113.9');
    expect(clientIpFromForwardedFor('198.51.100.7, 203.0.113.9, 10.0.0.2', 2)).toBe('203.0.113.9');
  });

  it('is not fooled by a client that prepends addresses to the header', () => {
    // The client claims 1.1.1.1, our single proxy appended the real peer.
    expect(clientIpFromForwardedFor('1.1.1.1, 203.0.113.9', 1)).toBe('203.0.113.9');
    expect(clientIpFromForwardedFor('1.1.1.1, 2.2.2.2, 203.0.113.9', 1)).toBe('203.0.113.9');
  });

  it('never reads the header when no proxy is trusted', () => {
    expect(clientIpFromForwardedFor('203.0.113.9', 0)).toBeUndefined();
  });

  it('trusts nothing when the chain is shorter than the proxies we expect', () => {
    expect(clientIpFromForwardedFor('203.0.113.9', 2)).toBeUndefined();
  });

  it.each([undefined, null, '', 'garbage', '999.1.1.1', '203.0.113.9:80', 'a, b'])(
    'returns nothing for an unusable header (%j)',
    (value) => {
      expect(clientIpFromForwardedFor(value, 1)).toBeUndefined();
    },
  );

  it('accepts IPv6', () => {
    expect(clientIpFromForwardedFor('2001:db8::1', 1)).toBe('2001:db8::1');
  });
});

describe('buildForwardHeaders', () => {
  it('sends the secret together with the visitor address', () => {
    expect(
      buildForwardHeaders(
        { internalProxySecret: SECRET, trustedProxyHops: 1 },
        headers('203.0.113.9'),
      ),
    ).toEqual({ [PROXY_SECRET_HEADER]: SECRET, [CLIENT_IP_HEADER]: '203.0.113.9' });
  });

  it('sends nothing without a configured secret', () => {
    expect(
      buildForwardHeaders(
        { internalProxySecret: undefined, trustedProxyHops: 1 },
        headers('203.0.113.9'),
      ),
    ).toEqual({});
  });

  it('never sends the secret without an address it vouches for', () => {
    expect(
      buildForwardHeaders({ internalProxySecret: SECRET, trustedProxyHops: 1 }, headers()),
    ).toEqual({});
    expect(
      buildForwardHeaders(
        { internalProxySecret: SECRET, trustedProxyHops: 0 },
        headers('203.0.113.9'),
      ),
    ).toEqual({});
  });
});
