import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { withSystem } from '@plan/database';
import { FeatureFlagsService } from '../../modules/tenant-settings/feature-flags.service.js';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';

// Task 4.8a: response headers on every response class, bearer-only API (cookies never authenticate: CSRF ruling 9),
// and the API rate limits (per address, per user, per organization, AI and export buckets) on the real stack.

const SECRET = 'security-int-proxy-secret-0123456789abcdef';
const ENV: Record<string, string> = {
  RATE_LIMIT_ENABLED: 'true',
  RATE_LIMIT_IP_PER_MINUTE: '20',
  RATE_LIMIT_USER_PER_MINUTE: '5',
  RATE_LIMIT_ORG_PER_MINUTE: '8',
  RATE_LIMIT_AI_PER_MINUTE: '2',
  RATE_LIMIT_EXPORT_PER_MINUTE: '1',
  INTERNAL_PROXY_SECRET: SECRET,
  METRICS_TOKEN: 'security-int-metrics-token-0123456789',
};
const saved: Record<string, string | undefined> = {};

let h: OrgAccessHarness;
beforeAll(async () => {
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

let ipSeq = 10;
/** Each test speaks from its own (forwarded, trusted) client address so the per-address bucket is its own. */
const fromNewAddress = (): Record<string, string> => ({
  'x-internal-proxy-secret': SECRET,
  'x-plan-client-ip': `192.0.2.${++ipSeq}`,
});
const origin = (): string => h.api.baseUrl.replace(/\/api\/v1\/$/, '');

function expectSecurityHeaders(headers: Headers, label: string): void {
  expect(headers.get('x-content-type-options'), label).toBe('nosniff');
  expect(headers.get('x-frame-options'), label).toBe('DENY');
  expect(headers.get('content-security-policy'), label).toContain("default-src 'none'");
  expect(headers.get('content-security-policy'), label).toContain("frame-ancestors 'none'");
  expect(headers.get('referrer-policy'), label).toBe('no-referrer');
  expect(headers.get('permissions-policy'), label).toContain('camera=()');
  expect(headers.get('x-powered-by'), label).toBeNull();
  expect(headers.get('server'), label).toBeNull();
  // Plain HTTP outside production: no HSTS (it is only meaningful, and only sent by default, behind TLS).
  expect(headers.get('strict-transport-security'), label).toBeNull();
}

describe('security headers on every response class', () => {
  it('2xx JSON, probes, 401, 403, 404, 422, 429, metrics and CSV downloads', async () => {
    const addr = fromNewAddress();
    const owner = h.api.as(h.fx.orgA.users.owner, h.fx.orgA.id);
    const cases: [string, Response | { headers: Headers; status: number }, number][] = [
      ['health', await fetch(`${origin()}/health`), 200],
      ['ready', await fetch(`${origin()}/ready`), 200],
      ['metrics without token', await fetch(`${origin()}/metrics`), 401],
      [
        'metrics with token',
        await fetch(`${origin()}/metrics`, {
          headers: { authorization: `Bearer ${ENV.METRICS_TOKEN}` },
        }),
        200,
      ],
      ['200 json', await owner.get('me', { headers: addr }), 200],
      ['401', await h.api.anonymous(h.fx.orgA.id).get('projects', { headers: addr }), 401],
      ['403', await h.api.as(h.fx.orgA.users.employee, h.fx.orgA.id).get('audit-logs'), 403],
      ['404 route', await owner.get('no-such-route'), 404],
      ['422', await owner.post('support-access/requests', {}), 422],
      ['csv', await owner.get('audit-logs/export'), 200],
    ];
    for (const [label, res, status] of cases) {
      expect(res.status, label).toBe(status);
      expectSecurityHeaders(res.headers, label);
    }
    const csv = cases.find(([l]) => l === 'csv')?.[1];
    expect(csv?.headers.get('content-type')).toContain('text/csv');
  });
});

describe('the API authenticates bearer tokens only (CSRF ruling: cookies alone never authenticate)', () => {
  it('a request carrying only cookies, even one holding a valid access token, is 401', async () => {
    const token = await h.issuer.mint({
      sub: h.fx.orgA.users.owner.sub,
      email: h.fx.orgA.users.owner.email,
    });
    for (const cookie of [
      `access_token=${token}`,
      `__Host-plan_session.0=${token}`,
      `Authorization=Bearer ${token}`,
    ]) {
      const res = await fetch(`${h.api.baseUrl}projects`, {
        method: 'POST',
        headers: {
          cookie,
          'x-org-id': h.fx.orgA.id,
          'content-type': 'application/json',
          origin: 'https://evil.example',
        },
        body: JSON.stringify({ title: 'csrf', code: 'CSRF1' }),
      });
      expect(res.status, cookie).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'UNAUTHENTICATED',
      );
    }
    // The same token as a bearer header works (so the 401 above is about the transport, not the token).
    const ok = await fetch(`${h.api.baseUrl}me`, { headers: { authorization: `Bearer ${token}` } });
    expect(ok.status).toBe(200);
  });
});

async function expect429(
  res: { status: number; headers: Headers; body: unknown; text?: string },
  scope: string,
) {
  expect(res.status, res.text).toBe(429);
  const retry = Number(res.headers.get('retry-after'));
  expect(Number.isInteger(retry) && retry >= 1 && retry <= 60).toBe(true);
  expect((res.body as { error: unknown }).error).toMatchObject({
    code: 'RATE_LIMITED',
    message: 'Too many requests',
    details: { scope, retryAfterSeconds: retry },
    correlationId: expect.any(String),
  });
  expectSecurityHeaders(res.headers, `429 ${scope}`);
}

describe('rate limits', () => {
  it('per client address, before authentication; probes and the metrics scrape are never limited', async () => {
    const addr = fromNewAddress();
    const anon = h.api.anonymous(h.fx.orgA.id);
    for (let i = 0; i < 20; i++)
      expect((await anon.get('projects', { headers: addr })).status).toBe(401);
    await expect429(await anon.get('projects', { headers: addr }), 'ip');
    // Signed-in callers from that address are refused too: the address bucket comes first.
    await expect429(
      await h.api.as(h.fx.orgA.users.owner, h.fx.orgA.id).get('me', { headers: addr }),
      'ip',
    );
    for (const path of ['/health', '/ready', '/metrics']) {
      const res = await fetch(`${origin()}${path}`, {
        headers: { ...addr, authorization: `Bearer ${ENV.METRICS_TOKEN}` },
      });
      expect(res.status, path).toBe(200);
    }
    // Another address is unaffected.
    expect((await anon.get('projects', { headers: fromNewAddress() })).status).toBe(401);
    // Without the proxy secret the forwarded address is ignored: it cannot buy a fresh bucket.
    const spoof = { 'x-plan-client-ip': addr['x-plan-client-ip'] as string };
    expect((await anon.get('projects', { headers: spoof })).status).toBe(401);
  });

  it('per user, across organizations', async () => {
    const fresh = await h.freshOrg('RL user');
    const api = h.api.as(fresh.owner.user, fresh.org.id);
    for (let i = 0; i < 5; i++) {
      const res = await api.get('support-access/active', { headers: fromNewAddress() });
      expect(res.status, res.text).toBe(200);
    }
    await expect429(await api.get('support-access/active', { headers: fromNewAddress() }), 'user');
    await expect429(
      await h.api.as(fresh.owner.user, null).get('me', { headers: fromNewAddress() }),
      'user',
    );
    // Another user of the same organization still gets through.
    const other = await fresh.addMember('employee');
    expect(
      (
        await h.api
          .as(other.user, fresh.org.id)
          .get('support-access/active', { headers: fromNewAddress() })
      ).status,
    ).toBe(200);
  });

  it('per organization, all members together', async () => {
    const fresh = await h.freshOrg('RL org');
    const members = [
      fresh.owner,
      await fresh.addMember('employee'),
      await fresh.addMember('employee'),
    ];
    // 4 + 4 requests from two members use up the 8 of the organization...
    for (const m of members.slice(0, 2)) {
      for (let i = 0; i < 4; i++) {
        const res = await h.api
          .as(m.user, fresh.org.id)
          .get('support-access/active', { headers: fromNewAddress() });
        expect(res.status, res.text).toBe(200);
      }
    }
    // ...so a third member, with a fresh personal budget, is refused for the organization.
    await expect429(
      await h.api
        .as(members[2]!.user, fresh.org.id)
        .get('support-access/active', { headers: fromNewAddress() }),
      'organization',
    );
    // The same person in their identity-only routes is not counted against the organization.
    expect(
      (await h.api.as(members[2]!.user, null).get('me', { headers: fromNewAddress() })).status,
    ).toBe(200);
  });

  it('AI endpoints have their own, stricter bucket (separate from the 429 AI_BUDGET_EXCEEDED of the gateway)', async () => {
    const fresh = await h.freshOrg('RL ai');
    const api = h.api.as(fresh.owner.user, fresh.org.id);
    for (let i = 0; i < 2; i++) {
      const res = await api.get('ai/policy', { headers: fromNewAddress() });
      expect(res.status, res.text).toBe(200);
    }
    await expect429(await api.get('ai/usage', { headers: fromNewAddress() }), 'ai');
    // Other routes are not in the AI bucket.
    expect((await api.get('support-access/active', { headers: fromNewAddress() })).status).toBe(
      200,
    );
  });

  it('assist endpoints are limited by the ai bucket', async () => {
    const fresh = await h.freshOrg('RL assist');
    const api = h.api.as(fresh.owner.user, fresh.org.id);
    for (let i = 0; i < 2; i++) {
      const res = await api.post('ai/assist/summary', {}, { headers: fromNewAddress() });
      expect(res.status, res.text).not.toBe(429);
    }
    await expect429(await api.post('ai/assist/summary', {}, { headers: fromNewAddress() }), 'ai');
    // One bucket for every way to ask a model.
    await expect429(
      await api.post('procedure-templates/recommend', {}, { headers: fromNewAddress() }),
      'ai',
    );
  });

  it('an AI tool over MCP uses the same bucket', async () => {
    const fresh = await h.freshOrg('RL mcp ai');
    await withSystem(
      (tx) =>
        tx.tenantFeatureFlag.createMany({
          data: ['mcp.server', 'ai'].map((key) => ({
            organizationId: fresh.org.id,
            key,
            enabled: true,
          })),
        }),
      { db: h.systemDb, context: { orgId: fresh.org.id } },
    );
    h.app.get(FeatureFlagsService).invalidate();
    const ask = async () => {
      const res = await fetch(`${origin()}/api/v1/mcp/${fresh.org.id}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${await h.issuer.mint({ sub: fresh.owner.user.sub, email: fresh.owner.user.email })}`,
          ...fromNewAddress(),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'ai_assist_summary', arguments: { notes: 'We met.' } },
        }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { result: { content: { text: string }[] } };
      return body.result.content[0]!.text;
    };
    for (let i = 0; i < 2; i++) expect(await ask()).not.toMatch(/^RATE_LIMITED/);
    expect(await ask()).toMatch(/^RATE_LIMITED/);
  });

  it('exports have their own, stricter bucket', async () => {
    const fresh = await h.freshOrg('RL export');
    const api = h.api.as(fresh.owner.user, fresh.org.id);
    expect((await api.get('audit-logs/export', { headers: fromNewAddress() })).status).toBe(200);
    await expect429(await api.get('audit-logs/export', { headers: fromNewAddress() }), 'export');
    expect((await api.get('audit-logs', { headers: fromNewAddress() })).status).toBe(200);
  });
});
