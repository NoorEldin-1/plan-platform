import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient, ORG_HEADER, type ApiClient } from './api-client.js';
import { createTestIssuer, type TestIssuer } from './issuer.js';
import type { UserHandle } from './factories.js';

const user = {
  id: 'u1',
  sub: 'sub-1',
  email: 'u1@example.test',
  displayName: 'U One',
  issuer: 'x',
} as UserHandle;

describe('createApiClient', () => {
  let issuer: TestIssuer;
  let server: Server;
  let api: ApiClient;

  beforeAll(async () => {
    issuer = await createTestIssuer();
    // Echo server: reflects what it received.
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        res.writeHead(req.url?.startsWith('/missing') ? 404 : 200, {
          'content-type': 'application/json',
        });
        res.end(
          JSON.stringify({
            method: req.method,
            url: req.url,
            authorization: req.headers.authorization ?? null,
            org: req.headers[ORG_HEADER.toLowerCase()] ?? null,
            body: Buffer.concat(chunks).toString() || null,
            contentType: req.headers['content-type'] ?? null,
          }),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    api = createApiClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, { issuer });
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await issuer.close();
  });

  type Echo = {
    method: string;
    url: string;
    authorization: string | null;
    org: string | null;
    body: string | null;
    contentType: string | null;
  };

  it('sends a verifiable bearer token for the user and the X-Org-Id header', async () => {
    const res = await api
      .as(user, 'org-123')
      .get<Echo>('/things', { query: { limit: 5, skip: undefined } });
    expect(res.status).toBe(200);
    expect(res.body.url).toBe('/things?limit=5');
    expect(res.body.org).toBe('org-123');
    const token = res.body.authorization?.replace(/^Bearer /, '') ?? '';
    const { payload } = await jwtVerify(token, createRemoteJWKSet(new URL(issuer.jwksUri)), {
      issuer: issuer.issuer,
      audience: 'plan-api',
    });
    expect(payload).toMatchObject({ sub: 'sub-1', email: 'u1@example.test' });
  });

  it('serialises json bodies and omits the org header when null', async () => {
    const res = await api.as(user, null).post<Echo>('/things', { a: 1 });
    expect(res.body.method).toBe('POST');
    expect(JSON.parse(res.body.body as string)).toEqual({ a: 1 });
    expect(res.body.contentType).toBe('application/json');
    expect(res.body.org).toBeNull();
  });

  it('supports explicit tokens and anonymous calls', async () => {
    const bad = await issuer.mintExpired({ sub: 's', email: 'e@x.test' });
    expect((await api.withToken(bad, 'o').get<Echo>('/x')).body.authorization).toBe(
      `Bearer ${bad}`,
    );
    expect((await api.anonymous().get<Echo>('/x')).body.authorization).toBeNull();
  });

  it('exposes non-2xx responses without throwing', async () => {
    const res = await api.as(user, 'o').get('/missing');
    expect(res.ok).toBe(false);
    expect(res.status).toBe(404);
  });

  it('as() without an issuer fails loudly', async () => {
    await expect(createApiClient('http://127.0.0.1:1').as(user, 'o').get('/x')).rejects.toThrow(
      /issuer/,
    );
  });
});
