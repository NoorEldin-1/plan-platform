import { randomInt } from 'node:crypto';
import { expect, type APIRequestContext } from '@playwright/test';
import { test } from '../fixtures';

/**
 * The invitation link endpoints are rate limited per REAL visitor. The web server calls the API on behalf of every
 * visitor, so without the forwarded address they would all share one bucket (the web server's). The stack sets
 * INTERNAL_PROXY_SECRET on both sides and TRUSTED_PROXY_HOPS=1, i.e. the web server behaves as if it sat behind one
 * reverse proxy: the visitor address is the last `x-forwarded-for` entry, which the test plays the proxy for.
 *
 * Runs in the `auth` project (real API, real web production build). Each test uses addresses from the TEST-NET-3
 * documentation range that nothing else uses, so the buckets are its own.
 */
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const LIMIT = Number(process.env.INVITE_RATE_LIMIT_PER_MINUTE ?? 30);
const NOT_VALID = 'This invitation link is not valid';
const COULD_NOT_LOAD = 'We could not load this invitation';
/** A well-formed token nobody holds: the API answers 404, but the request still counts against the limiter. */
const token = () => 'q'.repeat(43);

const visitorIp = (): string => `203.0.113.${randomInt(1, 255)}`;

async function page(request: APIRequestContext, headers: Record<string, string>): Promise<string> {
  const res = await request.get(`${BASE}/invites/${token()}`, { headers });
  expect(res.status()).toBe(200); // the page itself always renders; the state is in its content
  return res.text();
}

test.describe('invitation links: one bucket per visitor', () => {
  test('a visitor who used up their allowance is limited, another visitor behind the same web server is not', async ({
    request,
  }) => {
    const a = visitorIp();
    let b = visitorIp();
    while (b === a) b = visitorIp();

    for (let i = 0; i < LIMIT; i += 1) {
      expect(
        await page(request, { 'x-forwarded-for': a }),
        `request ${i + 1} of visitor A`,
      ).toContain(NOT_VALID);
    }
    // Visitor A is over the limit: the API answers 429 and the page says it could not load the invitation.
    expect(await page(request, { 'x-forwarded-for': a })).toContain(COULD_NOT_LOAD);
    // Visitor B arrives through the same web server and API and is untouched.
    expect(await page(request, { 'x-forwarded-for': b })).toContain(NOT_VALID);
    // A is still limited.
    expect(await page(request, { 'x-forwarded-for': a })).toContain(COULD_NOT_LOAD);
  });

  test('a visitor cannot choose their bucket: forged forwarding headers and extra proxy hops are ignored', async ({
    request,
  }) => {
    const a = visitorIp();
    for (let i = 0; i < LIMIT; i += 1) await page(request, { 'x-forwarded-for': a });
    expect(await page(request, { 'x-forwarded-for': a })).toContain(COULD_NOT_LOAD);

    // Presenting the internal headers to the web server changes nothing: it builds its own and ignores these.
    expect(
      await page(request, {
        'x-forwarded-for': a,
        'x-plan-client-ip': '198.51.100.77',
        'x-internal-proxy-secret': 'e2e-internal-proxy-secret-0123456789-abcdef',
      }),
    ).toContain(COULD_NOT_LOAD);
    // Prepending addresses to x-forwarded-for does not help: only the entry our own proxy appended counts.
    expect(
      await page(request, { 'x-forwarded-for': `198.51.100.78, 198.51.100.79, ${a}` }),
    ).toContain(COULD_NOT_LOAD);
  });
});
