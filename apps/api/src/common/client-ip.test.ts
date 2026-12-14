import { describe, expect, it } from 'vitest';
import {
  CLIENT_IP_HEADER,
  ClientIpResolver,
  PROXY_SECRET_HEADER,
  rateLimitAddress,
  loadClientIpResolver,
} from './client-ip.js';

const SECRET = 'internal-proxy-secret-0123456789-abcdef';
const req = (
  headers: Record<string, string | string[] | undefined>,
  remoteAddress: string | undefined = '10.0.0.5',
) => ({ headers, socket: { remoteAddress } });

describe('ClientIpResolver', () => {
  const resolver = new ClientIpResolver(SECRET);

  it('uses the forwarded address only when the request carries the right secret', () => {
    expect(
      resolver.resolve(req({ [PROXY_SECRET_HEADER]: SECRET, [CLIENT_IP_HEADER]: '203.0.113.9' })),
    ).toBe('203.0.113.9');
  });

  it('ignores the forwarded address without any secret (a browser setting the header itself)', () => {
    expect(resolver.resolve(req({ [CLIENT_IP_HEADER]: '203.0.113.9' }))).toBe('10.0.0.5');
  });

  it.each([
    ['a wrong secret', 'not-the-secret'],
    ['a secret that is a prefix of the real one', SECRET.slice(0, -1)],
    ['the real secret with extra characters', `${SECRET}x`],
    ['an empty secret', ''],
    ['the secret in a different case', SECRET.toUpperCase()],
  ])('ignores the forwarded address with %s', (_name, presented) => {
    expect(
      resolver.resolve(
        req({ [PROXY_SECRET_HEADER]: presented, [CLIENT_IP_HEADER]: '203.0.113.9' }),
      ),
    ).toBe('10.0.0.5');
  });

  it('ignores a repeated secret header or a repeated address header (arrays are never trusted)', () => {
    expect(
      resolver.resolve(
        req({ [PROXY_SECRET_HEADER]: [SECRET, SECRET], [CLIENT_IP_HEADER]: '203.0.113.9' }),
      ),
    ).toBe('10.0.0.5');
    expect(
      resolver.resolve(
        req({ [PROXY_SECRET_HEADER]: SECRET, [CLIENT_IP_HEADER]: ['203.0.113.9', '203.0.113.10'] }),
      ),
    ).toBe('10.0.0.5');
  });

  it.each([
    'not-an-ip',
    '203.0.113.9, 198.51.100.1',
    '203.0.113.9:8080',
    '999.1.1.1',
    '',
    "1.2.3.4'; DROP TABLE x;--",
    '1.2.3.4\r\nx-evil: 1',
  ])('falls back to the socket when even a trusted request forwards garbage (%j)', (garbage) => {
    expect(
      resolver.resolve(req({ [PROXY_SECRET_HEADER]: SECRET, [CLIENT_IP_HEADER]: garbage })),
    ).toBe('10.0.0.5');
  });

  it('accepts IPv6 and normalizes IPv4-mapped IPv6 and case', () => {
    const trusted = (ip: string, socket?: string) =>
      resolver.resolve(req({ [PROXY_SECRET_HEADER]: SECRET, [CLIENT_IP_HEADER]: ip }, socket));
    expect(trusted('2001:DB8::1')).toBe('2001:db8::1');
    expect(trusted('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(resolver.resolve(req({}, '::ffff:10.0.0.5'))).toBe('10.0.0.5');
  });

  it('is "unknown" when there is no socket address at all', () => {
    expect(resolver.resolve({ headers: {} })).toBe('unknown');
  });

  it('never trusts anything when no secret is configured, even an empty one matching an empty header', () => {
    for (const r of [
      new ClientIpResolver(),
      new ClientIpResolver(''),
      new ClientIpResolver('   '),
    ]) {
      expect(r.resolve(req({ [PROXY_SECRET_HEADER]: '', [CLIENT_IP_HEADER]: '203.0.113.9' }))).toBe(
        '10.0.0.5',
      );
      expect(
        r.resolve(req({ [PROXY_SECRET_HEADER]: 'anything', [CLIENT_IP_HEADER]: '203.0.113.9' })),
      ).toBe('10.0.0.5');
      expect(r.isInternal(req({ [PROXY_SECRET_HEADER]: '' }))).toBe(false);
    }
  });

  it('rejects a secret that is too short to be one', () => {
    expect(() => new ClientIpResolver('short')).toThrow(/at least 32 characters/);
  });

  it('reads INTERNAL_PROXY_SECRET from the environment (empty or unset disables forwarding)', () => {
    expect(
      loadClientIpResolver({ INTERNAL_PROXY_SECRET: SECRET }).isInternal(
        req({ [PROXY_SECRET_HEADER]: SECRET }),
      ),
    ).toBe(true);
    expect(loadClientIpResolver({}).isInternal(req({ [PROXY_SECRET_HEADER]: SECRET }))).toBe(false);
    expect(() => loadClientIpResolver({ INTERNAL_PROXY_SECRET: 'tiny' })).toThrow();
  });
});

describe('rateLimitAddress (IPv6 bucketed by /64)', () => {
  it('keeps IPv4 and groups every IPv6 address of one /64 together', () => {
    expect(rateLimitAddress('203.0.113.7')).toBe('203.0.113.7');
    expect(rateLimitAddress('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(rateLimitAddress('2001:0DB8:0001:0002:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(rateLimitAddress('2001:db8:1:3::1')).toBe('2001:db8:1:3::/64');
    expect(rateLimitAddress('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(rateLimitAddress('::1')).toBe('0:0:0:0::/64');
    expect(rateLimitAddress('unknown')).toBe('unknown');
  });

  it('rateKey applies it to the resolved address', () => {
    const resolver = new ClientIpResolver();
    expect(resolver.rateKey({ socket: { remoteAddress: '2001:db8:1:2:3:4:5:6' } })).toBe(
      '2001:db8:1:2::/64',
    );
  });
});
