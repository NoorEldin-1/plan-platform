import { createCsrfToken } from '@plan/auth';
import { describe, expect, it } from 'vitest';
import { isSameOriginRequest, passesCsrf } from './csrf';

const APP = 'https://plan.example.com';
const SECRET = 'csrf-test-secret-csrf-test-secret-0123456789';

const req = (method: string, headers: Record<string, string> = {}) => ({
  method,
  headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
});

describe('isSameOriginRequest', () => {
  it('lets safe methods through', () => {
    expect(isSameOriginRequest(req('GET', { origin: 'https://evil.test' }), APP)).toBe(true);
    expect(isSameOriginRequest(req('HEAD'), APP)).toBe(true);
  });

  it('accepts a POST from the app origin', () => {
    expect(isSameOriginRequest(req('POST', { origin: APP }), APP)).toBe(true);
    expect(
      isSameOriginRequest(req('post', { origin: APP, 'sec-fetch-site': 'same-origin' }), APP),
    ).toBe(true);
  });

  it.each([
    ['foreign origin', { origin: 'https://evil.test' }],
    ['sibling subdomain', { origin: 'https://evil.plan.example.com' }],
    ['different scheme', { origin: 'http://plan.example.com' }],
    ['different port', { origin: 'https://plan.example.com:8443' }],
    ['null origin (sandboxed iframe / data URL)', { origin: 'null' }],
    ['garbage origin', { origin: 'not a url' }],
    ['cross-site fetch metadata', { origin: APP, 'sec-fetch-site': 'cross-site' }],
    ['same-site (other subdomain) fetch metadata', { origin: APP, 'sec-fetch-site': 'same-site' }],
    ['no origin and no referer', {}],
    ['foreign referer', { referer: 'https://evil.test/page' }],
  ])('refuses a POST with %s', (_name, headers) => {
    expect(isSameOriginRequest(req('POST', headers), APP)).toBe(false);
  });

  it('falls back to the Referer when Origin is absent', () => {
    expect(isSameOriginRequest(req('POST', { referer: `${APP}/dashboard?x=1` }), APP)).toBe(true);
  });

  it.each(['PUT', 'PATCH', 'DELETE'])('checks %s too', (method) => {
    expect(isSameOriginRequest(req(method, { origin: 'https://evil.test' }), APP)).toBe(false);
  });
});

describe('passesCsrf', () => {
  const token = createCsrfToken(SECRET, 'sid-1');
  const base = { appOrigin: APP, secret: SECRET, sessionId: 'sid-1' };

  it('needs a same-origin request AND a valid token', () => {
    expect(passesCsrf({ ...base, req: req('POST', { origin: APP }), token })).toBe(true);
    expect(passesCsrf({ ...base, req: req('POST', { origin: 'https://evil.test' }), token })).toBe(
      false,
    );
    expect(passesCsrf({ ...base, req: req('POST', { origin: APP }), token: undefined })).toBe(
      false,
    );
    expect(passesCsrf({ ...base, req: req('POST', { origin: APP }), token: 'forged' })).toBe(false);
  });

  it("rejects another session's token", () => {
    expect(
      passesCsrf({ ...base, sessionId: 'sid-2', req: req('POST', { origin: APP }), token }),
    ).toBe(false);
  });

  it('does not demand a token for safe methods', () => {
    expect(passesCsrf({ ...base, req: req('GET'), token: undefined })).toBe(true);
  });
});
