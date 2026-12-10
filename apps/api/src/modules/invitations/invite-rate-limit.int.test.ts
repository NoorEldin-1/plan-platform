import 'reflect-metadata';
import { afterAll, afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { createTestApp, type TestApp } from '../../testing/app.js';
import '../../testing/provided.js';

const infra = inject('infra');
const SECRET = 'internal-proxy-secret-0123456789-abcdef';
const LIMIT = 3;
const auth = { issuer: 'http://127.0.0.1:1', audience: 'plan-api', clockToleranceSeconds: 5 };

let api: TestApp;

const preview = (headers: Record<string, string> = {}): Promise<Response> =>
  api.request(`/api/v1/invites/${'t'.repeat(43)}`, { headers });

/** Sends `n` requests and returns their status codes. */
const burst = async (n: number, headers: Record<string, string> = {}): Promise<number[]> => {
  const statuses: number[] = [];
  for (let i = 0; i < n; i += 1) statuses.push((await preview(headers)).status);
  return statuses;
};
const trusted = (ip: string): Record<string, string> => ({
  'x-internal-proxy-secret': SECRET,
  'x-plan-client-ip': ip,
});

// Every test gets its own app instance: the limiter keeps its counters in the process.
const boot = async (secret: string | undefined): Promise<void> => {
  process.env.INVITE_RATE_LIMIT_PER_MINUTE = String(LIMIT);
  if (secret === undefined) delete process.env.INTERNAL_PROXY_SECRET;
  else process.env.INTERNAL_PROXY_SECRET = secret;
  api = await createTestApp(infra, auth);
};
afterAll(() => {
  delete process.env.INTERNAL_PROXY_SECRET;
  delete process.env.INVITE_RATE_LIMIT_PER_MINUTE;
});

describe('invitation token endpoints: rate limiting per real client', () => {
  describe('with INTERNAL_PROXY_SECRET configured', () => {
    beforeEach(() => boot(SECRET));
    afterEach(async () => api?.close());

    it('limits the web server (one socket address) per forwarded visitor, not as one shared bucket', async () => {
      // Visitor A exhausts their own allowance...
      expect(await burst(LIMIT, trusted('203.0.113.10'))).toEqual([404, 404, 404]);
      const blocked = await preview(trusted('203.0.113.10'));
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe(
        'RATE_LIMITED',
      );
      // ...and visitor B, arriving through the very same socket, is not affected.
      expect(await burst(LIMIT, trusted('203.0.113.11'))).toEqual([404, 404, 404]);
      expect((await preview(trusted('203.0.113.11'))).status).toBe(429);
    });

    it('treats IPv6 and IPv4-mapped forms of the same visitor as one client', async () => {
      expect(await burst(LIMIT, trusted('::ffff:203.0.113.20'))).toEqual([404, 404, 404]);
      expect((await preview(trusted('203.0.113.20'))).status).toBe(429);
    });

    it('spoofing attempts: rotating the forwarded address WITHOUT the secret never escapes the socket bucket', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < LIMIT + 3; i += 1)
        statuses.push((await preview({ 'x-plan-client-ip': `198.51.100.${i + 1}` })).status);
      expect(statuses).toEqual([404, 404, 404, 429, 429, 429]);
    });

    it('spoofing attempts: a wrong secret is as good as none', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < LIMIT + 2; i += 1)
        statuses.push(
          (
            await preview({
              'x-internal-proxy-secret': `${SECRET}-wrong`,
              'x-plan-client-ip': `192.0.2.${i + 1}`,
            })
          ).status,
        );
      expect(statuses).toEqual([404, 404, 404, 429, 429]);
    });

    it('spoofing attempts: garbage in the address header, even with the secret, falls back to the socket bucket', async () => {
      const statuses: number[] = [];
      for (const bad of ['unknown', '1.2.3.4, 5.6.7.8', '', 'x'.repeat(300)]) {
        statuses.push((await preview(trusted(bad))).status);
      }
      expect(statuses).toEqual([404, 404, 404, 429]);
    });

    it('a trusted request without an address header is limited by its socket address', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < LIMIT + 1; i += 1)
        statuses.push((await preview({ 'x-internal-proxy-secret': SECRET })).status);
      expect(statuses).toEqual([404, 404, 404, 429]);
    });
  });

  describe('without INTERNAL_PROXY_SECRET (forwarding disabled)', () => {
    beforeEach(() => boot(undefined));
    afterEach(async () => api?.close());

    it('ignores every forwarded address, whatever secret is presented', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < LIMIT + 2; i += 1) {
        statuses.push(
          (await preview({ 'x-internal-proxy-secret': '', 'x-plan-client-ip': `192.0.2.${i + 1}` }))
            .status,
        );
      }
      expect(statuses).toEqual([404, 404, 404, 429, 429]);
    });
  });
});

describe('the API refuses to start with a secret that is too short to protect anything', () => {
  it('fails at boot', async () => {
    process.env.INTERNAL_PROXY_SECRET = 'short';
    await expect(createTestApp(infra, auth)).rejects.toThrow(/INTERNAL_PROXY_SECRET/);
  });
});
