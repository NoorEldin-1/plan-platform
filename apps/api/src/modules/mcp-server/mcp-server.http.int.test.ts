import 'reflect-metadata';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { withSystem } from '@plan/database';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';
import { McpTokensService } from './mcp-tokens.service.js';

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
    const names = tools.tools.map((t) => t.name);
    expect(names).toContain('whoami');
    expect(names).toContain('delete_task');
    expect(names).toContain('create_environment_credential');
    expect(names).not.toContain('reveal_environment_credential');
    const result = await textOf(client, 'whoami', {});
    expect(result.user.id).toBe(h.fx.orgA.users.owner.id);
    expect(result.organization.id).toBe(h.fx.orgA.id);
    await client.close();
  });
});

type ToolText = { isError?: boolean; content: { type: string; text: string }[] };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function textOf(client: Client, name: string, args: Record<string, unknown>): Promise<any> {
  const r = (await client.callTool({ name, arguments: args })) as unknown as ToolText;
  const text = r.content[0]!.text;
  return r.isError ? { error: text } : JSON.parse(text);
}

async function connect(token: string, orgId = h.fx.orgA.id): Promise<Client> {
  const client = new Client({ name: 'plan-int-test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url(orgId)), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

async function ownerPat(scopes: ('read' | 'write')[]): Promise<{ token: string; id: string }> {
  const actor = await h.actor(h.fx.orgA.id, h.fx.orgA.users.owner);
  const created = await h.app
    .get(McpTokensService)
    .create(actor, { name: 'int test', scopes, expiresInDays: 30 });
  return { token: created.token, id: created.item.id };
}

describe('personal access tokens', () => {
  it('a read-only token lists no write tool and cannot call one', async () => {
    await enable(h.fx.orgA.id);
    const pat = await ownerPat(['read']);
    expect(pat.token.startsWith('plan_pat_')).toBe(true);
    const client = await connect(pat.token);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('whoami');
    expect(names).not.toContain('delete_task');
    expect((await textOf(client, 'whoami', {})).user.id).toBe(h.fx.orgA.users.owner.id);
    const denied = await textOf(client, 'delete_task', {
      id: '00000000-0000-4000-8000-000000000000',
      expectedVersion: 1,
    });
    expect(denied.error).toMatch(/^FORBIDDEN/);
    await client.close();
  });

  it('is rejected on another organization and after revocation', async () => {
    await enable(h.fx.orgA.id);
    await enable(h.fx.orgB.id);
    const pat = await ownerPat(['read', 'write']);
    expect((await initialize(pat.token, h.fx.orgB.id)).status).toBe(401);
    expect((await initialize(pat.token)).status).toBe(200);
    const actor = await h.actor(h.fx.orgA.id, h.fx.orgA.users.owner);
    await h.app.get(McpTokensService).revoke(actor, pat.id);
    const res = await initialize(pat.token);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });

  it("the REST routes list, create and revoke only the caller's tokens", async () => {
    await enable(h.fx.orgA.id);
    const token = await ownerToken();
    const headers = {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-org-id': h.fx.orgA.id,
    };
    const created = await fetch(`${base}/api/v1/mcp-tokens`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'rest', scopes: ['read'], expiresInDays: 90 }),
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { token: string; item: { id: string } };
    expect(body.token.startsWith('plan_pat_')).toBe(true);
    const list = (await (await fetch(`${base}/api/v1/mcp-tokens`, { headers })).json()) as {
      items: { id: string }[];
    };
    expect(list.items.map((i) => i.id)).toContain(body.item.id);
    expect(JSON.stringify(list)).not.toContain(body.token);
    const revoked = await fetch(`${base}/api/v1/mcp-tokens/${body.item.id}/revoke`, {
      method: 'POST',
      headers,
    });
    expect(revoked.status).toBe(200);
  });
});

describe('GET /me/mcp-activity', () => {
  const headersOf = async (u: { sub: string; email: string }) => ({
    authorization: `Bearer ${await h.issuer.mint({ sub: u.sub, email: u.email })}`,
    'x-org-id': h.fx.orgA.id,
  });
  const audit = (
    actorUserId: string,
    channel: string,
    operation: string,
    clientName: string | null,
  ) =>
    withSystem(
      (tx) =>
        tx.auditLog.create({
          data: {
            organizationId: h.fx.orgA.id,
            actorUserId,
            operation,
            resourceType: 'task',
            channel,
            clientName,
          },
        }),
      { db: h.systemDb, context: { orgId: h.fx.orgA.id } },
    );

  it("lists only the caller's own MCP rows, and is 404 while the flag is off", async () => {
    const owner = h.fx.orgA.users.owner;
    const other = h.fx.orgA.users.employee;
    const mine = await audit(owner.id, 'mcp', 'task.update', 'Claude Code');
    const notMcp = await audit(owner.id, 'ui', 'task.update', null);
    const theirs = await audit(other.id, 'mcp', 'task.create', 'Claude Desktop');

    const off = await fetch(`${base}/api/v1/me/mcp-activity`, { headers: await headersOf(owner) });
    expect(off.status).toBe(404);

    await enable(h.fx.orgA.id);
    const res = await fetch(`${base}/api/v1/me/mcp-activity`, { headers: await headersOf(owner) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: { id: string; operation: string; clientName: string | null }[];
    };
    const ids = body.items.map((i) => i.id);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(notMcp.id);
    expect(ids).not.toContain(theirs.id);
    expect(body.items.find((i) => i.id === mine.id)?.clientName).toBe('Claude Code');
    expect(body.items.length).toBeLessThanOrEqual(20);

    const theirRes = await fetch(`${base}/api/v1/me/mcp-activity`, {
      headers: await headersOf(other),
    });
    expect(theirRes.status).toBe(200);
    const theirIds = ((await theirRes.json()) as { items: { id: string }[] }).items.map(
      (i) => i.id,
    );
    expect(theirIds).toContain(theirs.id);
    expect(theirIds).not.toContain(mine.id);
  });
});

describe('sensitive tools need a confirmation', () => {
  it('returns confirmation_required first, accepts the confirmation once', async () => {
    await enable(h.fx.orgA.id);
    const client = await connect(await ownerToken());
    const args = {
      id: '00000000-0000-4000-8000-000000000000',
      name: 'Team one',
      expectedUpdatedAt: '2026-12-01T00:00:00.000Z',
    };
    const first = await textOf(client, 'update_team', args);
    expect(first.status).toBe('confirmation_required');
    expect(typeof first.confirmation).toBe('string');
    const other = await textOf(client, 'update_team', {
      ...args,
      name: 'Team two',
      confirmation: first.confirmation,
    });
    expect(other.error).toMatch(/^CONFIRMATION_INVALID/);
    const second = await textOf(client, 'update_team', {
      ...args,
      confirmation: first.confirmation,
    });
    expect(second.error).toMatch(/^NOT_FOUND/);
    const replay = await textOf(client, 'update_team', {
      ...args,
      confirmation: first.confirmation,
    });
    expect(replay.error).toMatch(/^CONFIRMATION_INVALID/);
    await client.close();
  });
});

describe('batches (PC-08)', () => {
  const batch = async (user: 'project_manager' | 'team_lead', calls: number): Promise<Response> => {
    const { sub, email } = h.fx.orgA.users[user];
    return fetch(url(h.fx.orgA.id), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${await h.issuer.mint({ sub, email })}`,
      },
      body: JSON.stringify(
        Array.from({ length: calls }, (_, id) => ({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name: 'whoami', arguments: {} },
        })),
      ),
    });
  };

  it('batched tools/call messages each count against the limit', async () => {
    await enable(h.fx.orgA.id);
    const res = await batch('project_manager', 61);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('refuses more than 20 calls in one request, and they still count', async () => {
    await enable(h.fx.orgA.id);
    for (let i = 0; i < 2; i++) expect((await batch('team_lead', 21)).status).toBe(400);
    expect((await batch('team_lead', 21)).status).toBe(429);
  });
});
