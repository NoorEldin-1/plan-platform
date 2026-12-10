import { describe, expect, it } from 'vitest';
import { isLoopbackHost, issuerTransportAllowedInProduction } from './issuer-transport.js';

describe('isLoopbackHost', () => {
  it.each(['localhost', 'LOCALHOST', '127.0.0.1', '127.1.2.3', '::1', '[::1]'])(
    '%s is loopback',
    (h) => {
      expect(isLoopbackHost(h)).toBe(true);
    },
  );

  it.each([
    'localhost.evil.com',
    'evil-localhost',
    'id.example.com',
    '10.0.0.1',
    '128.0.0.1',
    '127.0.0.1.evil.com',
    '127.0.0',
    '127.0.0.256',
    '0.0.0.0',
    '::',
    '',
  ])('%s is not loopback', (h) => {
    expect(isLoopbackHost(h)).toBe(false);
  });
});

describe('issuerTransportAllowedInProduction', () => {
  const ok = (u: string) => issuerTransportAllowedInProduction(new URL(u));
  it('accepts https anywhere', () => {
    expect(ok('https://id.example.com/realms/plan')).toBe(true);
  });
  it('accepts http only on loopback', () => {
    expect(ok('http://localhost:8080/realms/plan')).toBe(true);
    expect(ok('http://127.0.0.1:8080/realms/plan')).toBe(true);
    expect(ok('http://[::1]:8080/realms/plan')).toBe(true);
    expect(ok('http://id.example.com/realms/plan')).toBe(false);
    expect(ok('http://localhost.evil.com/realms/plan')).toBe(false);
  });
  it('rejects other schemes', () => {
    expect(ok('ftp://localhost/realms/plan')).toBe(false);
  });
});
