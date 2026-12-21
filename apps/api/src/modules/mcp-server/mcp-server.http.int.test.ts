import 'reflect-metadata';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { withSystem } from '@plan/database';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';

// MCP spike (task M0): stateless Streamable HTTP endpoint per organization, bearer auth with the RFC 9728
// challenge, protected-resource metadata, flag `mcp.server`, and the `whoami` tool through the official SDK client.

let h: OrgAccessHarness;
let base: string;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  base = (await h.app.getUrl()).replace('[::1]', '127.0.0.1');
});
afterAll(async () => {
  await h?.close();
});
afterEach(async () => {
  h.app.get(FeatureFlagsService).invalidate();
  for (const org of [h.fx.orgA, h.fx.orgB]) {
    await withSystem((tx) => tx.tenantFeatureFlag.deleteMany({}), {
      db: h.systemDb,
      context: { orgId: org.id },
    });
  }
});

async function enable(orgId: string): Promise<void> {
  await withSystem(
    (tx) =>
      tx.tenantFeatureFlag.create({
        data: { organizationId: orgId, key: 'mcp.server', enabled: true },
      }),
    { db: h.systemDb, context: { orgId } },
  );
  h.app.get(FeatureFlagsService).invalidate();
}

const ORIGIN = (process.env.APP_URL?.trim() || 'http://localhost:3000').replace(/\/+$/, '');
const url = (orgId: string): string => `${base}/api/v1/mcp/${orgId}`;
const ownerToken = (): Promise<string> =>
  h.issuer.mint({ sub: h.fx.orgA.users.owner.sub, email: h.fx.orgA.users.owner.email });

const initialize = (token?: string, orgId = h.fx.orgA.id): Promise<Response> =>
  fetch(url(orgId), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      },
    }),
  });

describe('authentication challenge and metadata', () => {
  it('answers 401 with the resource_metadata challenge without a token', async () => {
    await enable(h.fx.orgA.id);
    const res = await initialize();
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(
      `Bearer resource_metadata="${ORIGIN}/api/v1/mcp/.well-known/oauth-protected-resource/${h.fx.orgA.id}"`,
    );
  });

  it('answers 401 invalid_token for a token with the wrong audience', async () => {
    const token = await h.issuer.mintWrongAudience({
      sub: h.fx.orgA.users.owner.sub,
      email: h.fx.orgA.users.owner.email,
    });
    const res = await initialize(token);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });

  it('serves protected-resource metadata pointing at the issuer', async () => {
    const res = await fetch(
      `${base}/api/v1/mcp/.well-known/oauth-protected-resource/${h.fx.orgA.id}`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.resource).toBe(`${ORIGIN}/api/v1/mcp/${h.fx.orgA.id}`);
    expect(body.authorization_servers).toEqual([h.issuer.issuer]);
  });

  it('GET and DELETE are 405', async () => {
    for (const method of ['GET', 'DELETE']) {
      const res = await fetch(url(h.fx.orgA.id), { method });
      expect(res.status).toBe(405);
    }
  });
});

describe('access', () => {
  it('is 404 while the flag is off', async () => {
    expect((await initialize(await ownerToken())).status).toBe(404);
  });

  it('is 404 on another organization (no existence oracle)', async () => {
    await enable(h.fx.orgB.id);
    expect((await initialize(await ownerToken(), h.fx.orgB.id)).status).toBe(404);
  });
});

describe('whoami through the SDK client', () => {
  it('lists the tool and returns the user and organization', async () => {
    await enable(h.fx.orgA.id);
    const token = await ownerToken();
    const client = new Client({ name: 'plan-int-test', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url(h.fx.orgA.id)), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual(['whoami']);
    const result = (await client.callTool({ name: 'whoami', arguments: {} })) as unknown as {
      structuredContent: { user: { id: string }; organization: { id: string } };
    };
    expect(result.structuredContent.user.id).toBe(h.fx.orgA.users.owner.id);
    expect(result.structuredContent.organization.id).toBe(h.fx.orgA.id);
    await client.close();
  });
});
