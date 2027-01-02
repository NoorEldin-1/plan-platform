import 'reflect-metadata';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { withSystem } from '@plan/database';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { TOOL_REGISTRY } from '../agent-tools/registry.js';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';
import { McpTokensService } from './mcp-tokens.service.js';

// M5: MCP protocol suite through the official SDK client and raw JSON-RPC: initialize (capabilities, instructions),
// tools/list in one page, resources list+read, prompts list+get, error shapes, the 401 challenge with RFC 9728
// metadata, and the authorization server's discovery document.

let h: OrgAccessHarness;
let base: string;
const ORIGIN = (process.env.APP_URL?.trim() || 'http://localhost:3000').replace(/\/+$/, '');

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  base = (await h.app.getUrl()).replace('[::1]', '127.0.0.1');
  await withSystem(
    (tx) =>
      tx.tenantFeatureFlag.create({
        data: { organizationId: h.fx.orgA.id, key: 'mcp.server', enabled: true },
      }),
    { db: h.systemDb, context: { orgId: h.fx.orgA.id } },
  );
  h.app.get(FeatureFlagsService).invalidate();
});
afterAll(async () => {
  if (h)
    await withSystem((tx) => tx.tenantFeatureFlag.deleteMany({}), {
      db: h.systemDb,
      context: { orgId: h.fx.orgA.id },
    });
  await h?.close();
});

const url = (): string => `${base}/api/v1/mcp/${h.fx.orgA.id}`;
const ownerToken = (): Promise<string> =>
  h.issuer.mint({ sub: h.fx.orgA.users.owner.sub, email: h.fx.orgA.users.owner.email });

async function rpc(
  token: string | undefined,
  method: string,
  params: Record<string, unknown> = {},
): Promise<Response> {
  return fetch(url(), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }),
  });
}

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: 'plan-protocol', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url()), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

type ToolText = { isError?: boolean; content: { type: string; text: string }[] };
async function errorText(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const r = (await client.callTool({ name, arguments: args })) as unknown as ToolText;
  expect(r.isError).toBe(true);
  expect(r.content[0]!.type).toBe('text');
  return r.content[0]!.text;
}

describe('initialize', () => {
  it('answers JSON with the protocol version, server info, capabilities and instructions', async () => {
    const res = await rpc(await ownerToken(), 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'raw', version: '1' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    const body = (await res.json()) as {
      jsonrpc: string;
      id: number;
      result: {
        protocolVersion: string;
        serverInfo: { name: string; version: string };
        capabilities: Record<string, unknown>;
        instructions?: string;
      };
    };
    expect(body).toMatchObject({ jsonrpc: '2.0', id: 7 });
    expect(body.result.protocolVersion).toBe('2025-06-18');
    expect(body.result.serverInfo.name).toBe('plan');
    expect(body.result.capabilities).toMatchObject({ tools: {}, resources: {}, prompts: {} });
    expect(body.result.instructions?.length ?? 0).toBeGreaterThan(100);
  });

  it('the SDK client negotiates and sees the same capabilities and instructions', async () => {
    const client = await connect(await ownerToken());
    expect(client.getServerVersion()?.name).toBe('plan');
    expect(client.getServerCapabilities()).toMatchObject({ tools: {}, resources: {}, prompts: {} });
    expect(client.getInstructions()).toContain('search_help');
    await client.ping();
    await client.close();
  });

  it('an unknown method is a JSON-RPC "method not found" error', async () => {
    const res = await rpc(await ownerToken(), 'nope/nothing');
    const body = (await res.json()) as { error?: { code: number } };
    expect(body.error?.code).toBe(-32601);
  });
});

describe('tools/list', () => {
  it('returns every tool in one page (no pagination), unique names, object input schemas, annotations', async () => {
    const client = await connect(await ownerToken());
    const page = await client.listTools();
    expect(page.nextCursor).toBeUndefined();
    const names = page.tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeGreaterThan(300);
    expect(names).toEqual(
      expect.arrayContaining(['whoami', 'search_help', 'create_task', 'get_project']),
    );
    for (const t of page.tools) {
      expect(t.inputSchema.type, t.name).toBe('object');
      expect(typeof t.description, t.name).toBe('string');
      expect(typeof t.annotations?.readOnlyHint, t.name).toBe('boolean');
      const def = TOOL_REGISTRY.find((d) => d.name === t.name);
      if (def?.approval === 'web') {
        // there is nothing the app could answer with
        expect(t.inputSchema.properties ?? {}, t.name).not.toHaveProperty('confirmation');
        expect(t.description, t.name).toContain('PROTECTED');
      } else if (def?.sensitive)
        expect(t.inputSchema.properties, t.name).toHaveProperty('confirmation');
    }
    await client.close();
  });
});

describe('resources and prompts', () => {
  it('lists the guide resources and reads every one as markdown', async () => {
    const client = await connect(await ownerToken());
    const { resources, nextCursor } = await client.listResources();
    expect(nextCursor).toBeUndefined();
    expect(resources.length).toBeGreaterThan(3);
    for (const r of resources) {
      expect(r.uri.startsWith('plan://guide/'), r.uri).toBe(true);
      const read = await client.readResource({ uri: r.uri });
      const c = read.contents[0] as { uri: string; mimeType?: string; text?: string };
      expect(c.uri).toBe(r.uri);
      expect(c.mimeType).toBe('text/markdown');
      expect(c.text?.length ?? 0, r.uri).toBeGreaterThan(20);
    }
    await expect(client.readResource({ uri: 'plan://guide/does-not-exist' })).rejects.toThrow();
    await client.close();
  });

  it('lists the prompts and gets every one with its required arguments', async () => {
    const client = await connect(await ownerToken());
    const { prompts } = await client.listPrompts();
    expect(prompts.length).toBeGreaterThanOrEqual(5);
    for (const p of prompts) {
      const args = Object.fromEntries((p.arguments ?? []).map((a) => [a.name, 'Example']));
      const got = await client.getPrompt({ name: p.name, arguments: args });
      expect(got.messages.length, p.name).toBeGreaterThan(0);
      expect(got.messages[0]!.role).toBe('user');
      expect((got.messages[0]!.content as { text: string }).text.length).toBeGreaterThan(20);
    }
    await expect(client.getPrompt({ name: 'no_such_prompt', arguments: {} })).rejects.toThrow(
      /Unknown prompt/,
    );
    await client.close();
  });
});

describe('error shapes', () => {
  it('unknown tool, bad arguments and a read-scope token on a write tool are tool errors with a code', async () => {
    const client = await connect(await ownerToken());
    expect(await errorText(client, 'no_such_tool', {})).toMatch(/^NOT_FOUND: /);
    expect(await errorText(client, 'get_project', { id: 'not-a-uuid' })).toMatch(/^VALIDATION: /);
    expect(await errorText(client, 'create_task', {})).toMatch(/^VALIDATION: /);
    await client.close();

    const actor = await h.actor(h.fx.orgA.id, h.fx.orgA.users.owner);
    const pat = await h.app
      .get(McpTokensService)
      .create(actor, { name: 'protocol', scopes: ['read'], expiresInDays: 30 });
    const readOnly = await connect(pat.token);
    expect(
      await errorText(readOnly, 'create_task', {
        projectId: '00000000-0000-4000-8000-000000000000',
        title: 'Nope',
      }),
    ).toMatch(/^FORBIDDEN: /);
    await readOnly.close();
  });
});

describe('authorization discovery', () => {
  it('401 carries the exact RFC 9728 challenge', async () => {
    const res = await rpc(undefined, 'initialize');
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(
      `Bearer resource_metadata="${ORIGIN}/api/v1/mcp/.well-known/oauth-protected-resource/${h.fx.orgA.id}"`,
    );
    const bad = await rpc('not-a-jwt', 'initialize');
    expect(bad.status).toBe(401);
    expect(bad.headers.get('www-authenticate')).toBe(
      `Bearer resource_metadata="${ORIGIN}/api/v1/mcp/.well-known/oauth-protected-resource/${h.fx.orgA.id}", error="invalid_token"`,
    );
  });

  it('serves RFC 9728 metadata for the endpoint and for the MCP root', async () => {
    const org = await fetch(
      `${base}/api/v1/mcp/.well-known/oauth-protected-resource/${h.fx.orgA.id}`,
    );
    expect(org.status).toBe(200);
    expect(await org.json()).toMatchObject({
      resource: `${ORIGIN}/api/v1/mcp/${h.fx.orgA.id}`,
      authorization_servers: [h.issuer.issuer],
      bearer_methods_supported: ['header'],
    });
    const root = await fetch(`${base}/api/v1/mcp/.well-known/oauth-protected-resource`);
    expect(root.status).toBe(200);
    expect(await root.json()).toMatchObject({ resource: `${ORIGIN}/api/v1/mcp` });
    const bogus = await fetch(`${base}/api/v1/mcp/.well-known/oauth-protected-resource/not-an-id`);
    expect(bogus.status).toBe(404);
    // The root path-suffixed form (/.well-known/oauth-protected-resource/api/v1/mcp/<org>) is routed by nginx to the
    // address above; the app itself only serves /api/*, so that hop is covered by the prod-like drill, not here.
  });

  it("the authorization server's OIDC discovery document is reachable and matches the metadata", async () => {
    const meta = (await (
      await fetch(`${base}/api/v1/mcp/.well-known/oauth-protected-resource/${h.fx.orgA.id}`)
    ).json()) as { authorization_servers: string[] };
    const issuer = meta.authorization_servers[0]!;
    const res = await fetch(`${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`);
    expect(res.status).toBe(200);
    const doc = (await res.json()) as Record<string, unknown>;
    expect(doc.issuer).toBe(issuer);
    expect(typeof doc.jwks_uri).toBe('string');
    const jwks = await fetch(doc.jwks_uri as string);
    expect(jwks.status).toBe(200);
    expect(((await jwks.json()) as { keys: unknown[] }).keys.length).toBeGreaterThan(0);
  });
});
